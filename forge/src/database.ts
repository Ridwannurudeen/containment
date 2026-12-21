import { APP_ERROR_CODE, appError, markDeliberate, responseText, transportFailure } from "./app-error.ts";
import api, { assumeTrustedRoute, getAppContext } from "@forge/api";
import { readAppContext, sdkCall } from "./read-auth.ts";
import { errorCodes, ForgeSQLAPIError, sql } from "@forge/sql";
import { createHash, randomUUID } from "node:crypto";
import type { LookBackReport, Measurement, Model } from "../../shared/engine.ts";
import type { CaseCursor, CaseDocument, CasePage, CaseReview } from "./case-import.ts";
import type { ContainmentRecord } from "./containment.ts";
import { releaseSweepKey, verifiedSinceKey } from "./onset-key.ts";
import type { JiraTransport } from "./jira.ts";
import {
  type AcceptedCheck,
  type LabRecord,
  type SiteSettings,
  parseCheck,
  parseMeasurement,
  parseRecord,
  parseSettings,
} from "./records.ts";

export type SqlValue = string | number | null;

export interface SqlMigration {
  name: string;
  statement: string;
  impliedApplied?: readonly string[];
}

export interface SqlAdapter {
  /**
   * Runs the not-yet-applied `migrations` in order, asking `proceed` before
   * reserving each statement. `withinDeadline` rechecks after reservation.
   * Returns the number that remain unapplied.
   */
  migrate(
    migrations: readonly SqlMigration[],
    proceed: () => boolean,
    withinDeadline?: () => boolean,
    onRetryAfter?: (seconds: number) => void,
  ): Promise<number>;
  execute(
    statement: string,
    parameters: SqlValue[],
  ): Promise<{ rows: unknown }>;
}

export interface MappedRecord {
  record: LabRecord;
  issueId?: string;
  issueKey?: string;
  ready: boolean;
}

export interface EvidencePostClaim {
  hash: string;
  owner: string;
  commentId?: string;
}

export interface EvidenceRendererInput {
  hash: string;
  receipt: string;
  headline: string;
  evidence: string;
}

export interface EvidenceSource {
  hash: string;
  receipt: string;
}

/** A revert guard still to settle: one per work item and Jira change ("" when the event has no change id). */
export interface ReleaseGuard {
  issueId: string;
  changeId: string;
  from: string;
}

/** A confirmed or flagged release entry noted by the scheduled sweep. */
export interface ReleaseSweepDecision {
  /** Epoch milliseconds of the release status entry this decision covers. */
  enteredAt: number;
  /** Epoch milliseconds when the sweep recorded the decision. */
  decidedAt: number;
}

export interface ReleaseSweepState {
  cursor: string;
  confirmed: Record<string, ReleaseSweepDecision>;
  flagged: Record<string, ReleaseSweepDecision>;
}

export function emptyReleaseSweepState(): ReleaseSweepState {
  return { cursor: "", confirmed: {}, flagged: {} };
}

/** A stored correction row's revision identity and pre-write stamp, for the sweep. */
export interface CorrectionRevisionRow {
  recordedAt: string;
  beforeRevision: string;
  afterRevision: string;
}

// Non-numeric containment keys cannot collide with Jira lot issue IDs.
const RELEASE_GUARD_PREFIX = "release-guard:";
const FRESH_SPACE_CLAIM = "space-create:v1";
const RECONCILE_STAMP = "reconcile-stamp:v1";

function legacyReleaseGuardKey(issueId: string, changeId: string): string {
  return (
    RELEASE_GUARD_PREFIX +
    createHash("sha256").update(JSON.stringify([issueId, changeId])).digest("hex")
  );
}

function validPrivacyAccount(account: string | undefined): account is string {
  return (
    !!account &&
    account !== "unknown" &&
    account !== "asfound-fixture-technician" &&
    account !== "asfound-erased-holder" &&
    /^[A-Za-z0-9:-]{1,128}$/.test(account)
  );
}

function containmentAccounts({ hold, additionalHolds, onset, corrections, pendingCorrections }: ContainmentRecord): (string | undefined)[] {
  return [hold?.by, hold?.signer, ...(additionalHolds ?? []).flatMap((cause) => [cause.by, cause.signer]),
    onset?.proposal?.by, onset?.applied?.proposedBy, onset?.applied?.approvedBy,
    onset?.reversal?.proposedBy, onset?.reversal?.approvedBy,
    ...[...(corrections ?? []), ...(pendingCorrections ?? []).map((job) => job.record)]
      .flatMap((correction) =>
        correction.staleApprovals.flatMap((approval) => [approval.heldBy, approval.approvedBy]))];
}

function eraseContainmentActor(state: ContainmentRecord, accountId: string): void {
  const { onset } = state;
  for (const hold of [state.hold, ...(state.additionalHolds ?? [])]) {
    if (!hold || (hold.by !== accountId && hold.signer !== accountId)) continue;
    hold.by = "asfound-erased-holder";
    hold.ready = false;
    delete hold.signer;
    delete hold.signedAt;
    delete hold.reviewedLot;
    delete state.releaseCheck;
    delete state.workflowProtection;
  }
  for (const correction of [
    ...(state.corrections ?? []),
    ...(state.pendingCorrections ?? []).map((job) => job.record),
  ])
    for (const approval of correction.staleApprovals) {
      if (approval.heldBy === accountId) approval.heldBy = "asfound-erased-holder";
      if (approval.approvedBy === accountId) approval.approvedBy = "asfound-erased-holder";
    }
  if (onset?.proposal?.by === accountId) delete onset.proposal;
  const applied = onset?.applied;
  if (onset && applied && (applied.proposedBy === accountId || applied.approvedBy === accountId)) {
    // Keep the approved technical date. The new attribution changes the Lab
    // revision, so erasure cannot reactivate approval of pre-onset evidence.
    if (applied.proposedBy === accountId) {
      applied.proposedBy = "asfound-erased-holder";
      delete applied.rationale;
    }
    if (applied.approvedBy === accountId) applied.approvedBy = "asfound-erased-holder";
    if (onset.approval?.phase === "hold") delete onset.proposal;
    delete onset.approval;
  }
  const reversal = onset?.reversal;
  if (reversal?.proposedBy === accountId) {
    reversal.proposedBy = "asfound-erased-holder";
    delete reversal.rationale;
  }
  if (reversal?.approvedBy === accountId) reversal.approvedBy = "asfound-erased-holder";
}

export interface EvidenceConfirmer {
  hash: string;
  accountId: string;
}

export interface PrivacyAccount {
  accountId: string;
  updatedAt: string;
  nextReportAt: number;
  action?: "updated" | "closed";
  eraseCursor?: string;
}

export interface PrivacyProgress {
  attemptedAt?: number;
  propertiesDone?: boolean;
  offset?: number;
  previousId?: string;
  done?: boolean;
}

export interface LotCustomerConflict {
  projectId: string;
  lotId: string;
  jiraCustomer: string;
  sqlCustomer: string;
  observedAt: string;
}

const CORE_MIGRATIONS: readonly SqlMigration[] = [
  {
    name: "asfound_001_settings",
    statement: `CREATE TABLE IF NOT EXISTS asfound_settings (
      site_id VARCHAR(128) PRIMARY KEY,
      settings_json LONGTEXT NOT NULL,
      resetting BOOLEAN NOT NULL DEFAULT FALSE,
      sample_id VARCHAR(64) NULL,
      sample_creating BOOLEAN NOT NULL DEFAULT FALSE,
      sample_operation VARCHAR(36) NULL
    )`,
    impliedApplied: [
      "asfound_019_sample_choice",
      "asfound_020_sample_creating",
      "asfound_021_sample_operation",
    ],
  },
  {
    name: "asfound_002_records",
    statement: `CREATE TABLE IF NOT EXISTS asfound_records (
      site_id VARCHAR(128) NOT NULL,
      record_kind VARCHAR(16) NOT NULL,
      record_id VARCHAR(128) NOT NULL,
      record_json LONGTEXT NOT NULL,
      issue_id VARCHAR(128),
      issue_key VARCHAR(128),
      ready BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (site_id, record_kind, record_id),
      UNIQUE KEY asfound_records_issue (site_id, issue_id)
    )`,
  },
  {
    name: "asfound_003_measurements",
    statement: `CREATE TABLE IF NOT EXISTS asfound_measurements (
      site_id VARCHAR(128) NOT NULL,
      lot_issue_id VARCHAR(128) NOT NULL,
      row_id VARCHAR(128) NOT NULL,
      row_json LONGTEXT NOT NULL,
      PRIMARY KEY (site_id, lot_issue_id, row_id)
    )`,
  },
  {
    name: "asfound_004_checks",
    statement: `CREATE TABLE IF NOT EXISTS asfound_checks (
      site_id VARCHAR(128) NOT NULL,
      row_id VARCHAR(128) NOT NULL,
      row_json LONGTEXT NOT NULL,
      PRIMARY KEY (site_id, row_id)
    )`,
  },
  {
    name: "asfound_005_runs",
    statement: `CREATE TABLE IF NOT EXISTS asfound_runs (
      site_id VARCHAR(128) NOT NULL,
      issue_id VARCHAR(128) NOT NULL,
      run_hash CHAR(64) NOT NULL,
      report_json LONGTEXT NOT NULL,
      comment_id VARCHAR(128),
      posting_state VARCHAR(16) NULL,
      PRIMARY KEY (site_id, issue_id, run_hash)
    )`,
    impliedApplied: ["asfound_015_run_posting_state"],
  },
  {
    name: "asfound_006_results",
    statement: `CREATE TABLE IF NOT EXISTS asfound_results (
      site_id VARCHAR(128) NOT NULL,
      issue_id VARCHAR(128) NOT NULL,
      run_hash CHAR(64) NOT NULL,
      row_id VARCHAR(128) NOT NULL,
      result_json LONGTEXT NOT NULL,
      PRIMARY KEY (site_id, issue_id, run_hash, row_id)
    )`,
  },
  {
    name: "asfound_007_leases",
    statement: `CREATE TABLE IF NOT EXISTS asfound_leases (
      site_id VARCHAR(128) NOT NULL,
      lease_name VARCHAR(128) NOT NULL,
      owner VARCHAR(128) NOT NULL,
      expires_at BIGINT NOT NULL,
      PRIMARY KEY (site_id, lease_name)
    )`,
  },
  {
    name: "asfound_008_schema",
    statement: `CREATE TABLE IF NOT EXISTS asfound_schema (
      version INTEGER PRIMARY KEY
    )`,
  },
  {
    name: "asfound_009_containment",
    statement: `CREATE TABLE IF NOT EXISTS asfound_containment (
      site_id VARCHAR(128) NOT NULL,
      lot_issue_id VARCHAR(128) NOT NULL,
      state_json LONGTEXT NOT NULL,
      PRIMARY KEY (site_id, lot_issue_id)
    )`,
  },
  {
    name: "asfound_010_notebook_sync",
    statement: `CREATE TABLE IF NOT EXISTS asfound_notebook_sync (
      site_id VARCHAR(128) NOT NULL,
      project_id VARCHAR(128) NOT NULL,
      revision CHAR(64),
      anchor_issue_id VARCHAR(128),
      generation VARCHAR(128) NOT NULL,
      pending BOOLEAN NOT NULL DEFAULT TRUE,
      PRIMARY KEY (site_id, project_id)
    )`,
  },
  {
    name: "asfound_011_evidence_posts",
    statement: `CREATE TABLE IF NOT EXISTS asfound_evidence_posts (
      site_id VARCHAR(128) NOT NULL,
      issue_id VARCHAR(128) NOT NULL,
      run_hash CHAR(64) NOT NULL,
      owner VARCHAR(128) NOT NULL,
      comment_id VARCHAR(128),
      PRIMARY KEY (site_id, issue_id, run_hash)
    )`,
  },
  {
    name: "asfound_012_evidence_sources",
    statement: `CREATE TABLE IF NOT EXISTS asfound_evidence_sources (
      site_id VARCHAR(128) NOT NULL,
      issue_id VARCHAR(128) NOT NULL,
      run_hash CHAR(64) NOT NULL,
      receipt CHAR(64) NOT NULL,
      PRIMARY KEY (site_id, issue_id, run_hash, receipt)
    )`,
  },
  {
    name: "asfound_014_evidence_inputs",
    statement: `CREATE TABLE IF NOT EXISTS asfound_evidence_inputs (
      site_id VARCHAR(128) NOT NULL,
      issue_id VARCHAR(128) NOT NULL,
      run_hash CHAR(64) NOT NULL,
      receipt CHAR(64) NOT NULL,
      headline LONGTEXT NOT NULL,
      evidence LONGTEXT NOT NULL,
      PRIMARY KEY (site_id, issue_id, run_hash, receipt)
    )`,
  },
  {
    name: "asfound_015_run_posting_state",
    statement: `ALTER TABLE asfound_runs ADD COLUMN IF NOT EXISTS posting_state VARCHAR(16) NULL`,
  },
  {
    name: "asfound_016_evidence_confirmers",
    statement: `CREATE TABLE IF NOT EXISTS asfound_evidence_confirmers (
      site_id VARCHAR(128) NOT NULL,
      issue_id VARCHAR(128) NOT NULL,
      run_hash CHAR(64) NOT NULL,
      account_id VARCHAR(128) NOT NULL,
      PRIMARY KEY (site_id, issue_id, run_hash, account_id)
    )`,
  },
  {
    name: "asfound_017_release_guards",
    statement: `CREATE TABLE IF NOT EXISTS asfound_release_guards (
      site_id VARCHAR(128) NOT NULL,
      issue_id VARCHAR(128) NOT NULL,
      change_id VARCHAR(128) NOT NULL,
      from_status VARCHAR(128) NOT NULL,
      PRIMARY KEY (site_id, issue_id, change_id)
    )`,
  },
  {
    name: "asfound_018_sample_events",
    statement: `CREATE TABLE IF NOT EXISTS asfound_sample_events (
      site_id VARCHAR(128) NOT NULL,
      standard_issue_id VARCHAR(128) NOT NULL,
      setup_json LONGTEXT NOT NULL,
      PRIMARY KEY (site_id, standard_issue_id)
    )`,
  },
  {
    name: "asfound_019_sample_choice",
    statement: `ALTER TABLE asfound_settings ADD COLUMN IF NOT EXISTS sample_id VARCHAR(64) NULL`,
  },
  {
    name: "asfound_020_sample_creating",
    statement: `ALTER TABLE asfound_settings ADD COLUMN IF NOT EXISTS sample_creating BOOLEAN NOT NULL DEFAULT FALSE`,
  },
  {
    name: "asfound_021_sample_operation",
    statement: `ALTER TABLE asfound_settings ADD COLUMN IF NOT EXISTS sample_operation VARCHAR(36) NULL`,
  },
  {
    name: "asfound_023_privacy_accounts",
    statement: `CREATE TABLE IF NOT EXISTS asfound_privacy_accounts (
      site_id VARCHAR(128) NOT NULL,
      account_id VARCHAR(128) NOT NULL,
      updated_at VARCHAR(32) NOT NULL,
      next_report_at BIGINT NOT NULL DEFAULT 0,
      action VARCHAR(16),
      erase_cursor VARCHAR(128),
      PRIMARY KEY (site_id, account_id)
    )`,
  },
  {
    name: "asfound_024_property_cleanup",
    statement: `CREATE TABLE IF NOT EXISTS asfound_property_cleanup (
      site_id VARCHAR(128) NOT NULL,
      issue_id VARCHAR(128) NOT NULL,
      PRIMARY KEY (site_id, issue_id)
    )`,
  },
  {
    name: "asfound_025_privacy_reset_targets",
    statement: `CREATE TABLE IF NOT EXISTS asfound_privacy_reset_targets (
      site_id VARCHAR(128) NOT NULL,
      issue_id VARCHAR(128) NOT NULL,
      project_id VARCHAR(128) NOT NULL,
      PRIMARY KEY (site_id, issue_id)
    )`,
  },
  {
    name: "asfound_026_privacy_progress",
    statement: `CREATE TABLE IF NOT EXISTS asfound_privacy_progress (
      site_id VARCHAR(128) NOT NULL,
      operation VARCHAR(16) NOT NULL,
      subject_id VARCHAR(128) NOT NULL,
      issue_id VARCHAR(128) NOT NULL,
      progress_json LONGTEXT NOT NULL,
      PRIMARY KEY (site_id, operation, subject_id, issue_id)
    )`,
  },
  {
    name: "asfound_027_lot_customer_conflicts",
    statement: `CREATE TABLE IF NOT EXISTS asfound_lot_customer_conflicts (
      site_id VARCHAR(128) NOT NULL,
      issue_id VARCHAR(128) NOT NULL,
      project_id VARCHAR(128) NOT NULL,
      lot_id VARCHAR(128) NOT NULL,
      jira_customer VARCHAR(255) NOT NULL,
      sql_customer VARCHAR(255) NOT NULL,
      observed_at VARCHAR(32) NOT NULL,
      PRIMARY KEY (site_id, issue_id)
    )`,
  },
];

const MIGRATIONS: readonly SqlMigration[] = [
  ...CORE_MIGRATIONS,
  {
    name: "asfound_022_imported_cases",
    statement: `CREATE TABLE IF NOT EXISTS asfound_imported_cases (
      site_id VARCHAR(128) NOT NULL,
      project_id VARCHAR(128) NOT NULL,
      case_key CHAR(64) NOT NULL,
      case_id VARCHAR(128) NOT NULL,
      title VARCHAR(200) NOT NULL,
      policy VARCHAR(16) NOT NULL,
      source_digest CHAR(64) NOT NULL,
      revision CHAR(36) NOT NULL,
      case_json LONGTEXT NOT NULL,
      PRIMARY KEY (site_id, project_id, case_key)
    )`,
  },
  {
    name: "asfound_028_case_review_bindings",
    statement: `CREATE TABLE IF NOT EXISTS asfound_case_review_bindings (
      site_id VARCHAR(128) NOT NULL,
      binding_key VARCHAR(144) NOT NULL,
      project_id VARCHAR(128) NOT NULL,
      case_id VARCHAR(128) NOT NULL,
      claim_label VARCHAR(128) NOT NULL,
      issue_id VARCHAR(128),
      verified BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (site_id, binding_key),
      UNIQUE KEY asfound_case_review_issue (site_id, issue_id),
      UNIQUE KEY asfound_case_review_pending (site_id, verified, binding_key)
    )`,
  },
];

// Version 5 records completion of the core migrations and backfills.
const CORE_SCHEMA_VERSION = 5;
const SCHEMA_VERSION = 6;
type SchemaFeature = "core" | "cases" | "privacy";

const CASE_PAGE_SIZE = 50;
const CASE_REVIEW_READY = "migration:ready:v2";
const CASE_REVIEW_CURSOR = "migration:cursor:v2";

type ReviewBindingRow = {
  binding_key: string;
  project_id: string;
  case_id: string;
  claim_label: string;
  issue_id: string | null;
  verified: boolean | number;
};
const SQL_WRITE_CHUNK = 100;
const RUNS_LIMIT = 200;

/** One schema step starts at most this many DDL statements (Forge allows 25 a minute). */
const SCHEMA_STEP_STATEMENTS = 8;
/** One schema step starts no statement after this, well inside the 25 s UI invocation limit. */
const SCHEMA_STEP_MS = 10_000;
const DDL_WINDOW_SECONDS = 60;
// A fresh install needs all 23 in one window. The 2 left cover ledger CREATE attempts at a minute boundary.
const MIGRATION_DDL_BUDGET = 23;
const DDL_ATTEMPT = "asfound-ddl-attempt";

/** The schema is still being prepared; retrying continues where it stopped. */
export class StoragePendingError extends Error {
  constructor(
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    markDeliberate(this);
  }
}

// Folded ALTER migrations are recorded through their parent CREATE TABLE and never run on a fresh install.
const IMPLIED_MIGRATIONS = new Set(
  MIGRATIONS.flatMap(({ impliedApplied }) => impliedApplied ?? []),
);

/** Count the migrations that run as their own step, excluding folded ALTER aliases. */
function runnableMigrations(migrations: readonly SqlMigration[]): number {
  return migrations.filter(({ name }) => !IMPLIED_MIGRATIONS.has(name)).length;
}

function storagePending(
  remaining: number,
  total = runnableMigrations(MIGRATIONS),
  retryAfterSeconds?: number,
): StoragePendingError {
  const base =
    remaining > 0
      ? `Preparing lab storage for first use: ${Math.max(0, total - remaining)} of ${total} steps are ready. Retry continues setup.`
      : "Finishing lab storage setup. Retry continues setup.";
  return new StoragePendingError(
    retryAfterSeconds !== undefined
      ? `${base} Forge SQL DDL cooldown active (${retryAfterSeconds} s).`
      : base,
    retryAfterSeconds,
  );
}

function missingTable(error: unknown): boolean {
  const debug =
    error instanceof ForgeSQLAPIError ? error.context?.debug : undefined;
  return (
    error instanceof ForgeSQLAPIError &&
    error.code === errorCodes.SQL_EXECUTION_ERROR &&
    typeof debug === "object" &&
    debug !== null &&
    "code" in debug &&
    debug.code === "ER_NO_SUCH_TABLE" &&
    "errno" in debug &&
    debug.errno === 1146
  );
}

/** Use Jira's 201 (created) response to elect one cold worker across Forge runtimes. */
export async function claimMigrationLedger(
  request: JiraTransport,
  installationId: string,
  slot: number,
): Promise<boolean> {
  const namespace = createHash("sha256")
    .update(installationId)
    .digest("hex")
    .slice(0, 24);
  const prefix = `asfound-sql-ledger-${namespace}-`;
  const key = `${prefix}${slot}`;
  const requestProperty = async (path: string, method: "GET" | "PUT" | "DELETE") => {
    try {
      return await request(path, {
        method,
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        ...(method === "PUT" ? { body: "true" } : {}),
      });
    } catch (error: unknown) {
      throw transportFailure(error);
    }
  };
  const listing = await requestProperty("/rest/forge/1/app/properties", "GET");
  if (!listing.ok)
    throw appError(APP_ERROR_CODE,
      `Jira could not read storage preparation claims (${listing.status}). Retry setup.`,
    );
  const body: unknown = JSON.parse(await responseText(listing));
  if (
    !body ||
    typeof body !== "object" ||
    !("keys" in body) ||
    !Array.isArray(body.keys)
  )
    throw appError(APP_ERROR_CODE, "Jira returned invalid storage preparation claims.");
  const keys = body.keys.flatMap((entry: unknown) =>
    entry &&
    typeof entry === "object" &&
    "key" in entry &&
    typeof entry.key === "string"
      ? [entry.key]
      : [],
  );
  if (keys.includes(key)) return false;

  // Clean old claims before reserving another, including after a failed CREATE.
  const expired = keys.filter((entry) => {
    if (!entry.startsWith(prefix)) return false;
    const suffix = entry.slice(prefix.length);
    return /^\d+$/.test(suffix) && Number(suffix) < slot - 1;
  });
  await Promise.all(
    expired.slice(0, 3).map(async (entry) => {
      const deleted = await requestProperty(
        `/rest/forge/1/app/properties/${entry}`,
        "DELETE",
      );
      if (!deleted.ok && deleted.status !== 404)
        throw appError(APP_ERROR_CODE,
          `Jira could not clear an expired storage preparation claim (${deleted.status}). Retry setup.`,
        );
    }),
  );

  const claim = await requestProperty(
    `/rest/forge/1/app/properties/${key}`,
    "PUT",
  );
  if (claim.status === 201) return true;
  if (claim.status === 200) return false;
  throw appError(APP_ERROR_CODE,
    `Jira could not reserve storage preparation (${claim.status}). Retry setup.`,
  );
}

/**
 * Forge SQL with a resumable runner over the platform's `__migrations` table:
 * applied names are listed through the DML endpoint, so a warm schema costs no
 * DDL, and each invocation applies only what `proceed` allows.
 */
export function forgeSqlAdapter(
  rawClient: Pick<typeof sql, "prepare" | "executeDDL"> = sql,
  claimLedger = (slot: number) =>
    claimMigrationLedger(
      (url, options) => sdkCall(() => api.asApp().requestJira(assumeTrustedRoute(url), options)),
      readAppContext(getAppContext).installationAri.installationId,
      slot,
    ),
): SqlAdapter {
  const executeGuarded = <T,>(run: () => T | Promise<T>): Promise<T> => {
    let result: T | Promise<T>;
    try {
      result = run();
    } catch (error: unknown) {
      return Promise.reject(transportFailure(error));
    }
    return Promise.resolve(result).catch((error: unknown) => {
      throw transportFailure(error);
    });
  };
  const wrapStatement = (statement: object): object =>
    new Proxy(statement, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver);
        if (typeof value !== "function") return value;
        if (property === "bindParams")
          return (...args: unknown[]) => {
            let bound: object;
            try {
              bound = (value as (...args: unknown[]) => object).apply(target, args);
            } catch (error: unknown) {
              throw transportFailure(error);
            }
            return wrapStatement(bound);
          };
        if (property === "execute")
          return () => executeGuarded(() => value.apply(target, []) as Promise<unknown>);
        return value.bind(target);
      },
    });
  const client = new Proxy(rawClient, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (property === "prepare")
        return (...args: unknown[]) => {
          let statement: object;
          try {
            statement = (value as (...args: unknown[]) => object).apply(target, args);
          } catch (error: unknown) {
            throw transportFailure(error);
          }
          return wrapStatement(statement);
        };
      if (property === "executeDDL")
        return (...args: unknown[]) =>
          executeGuarded(() => (value as (...args: unknown[]) => Promise<unknown>).apply(target, args));
      if (typeof value === "function") return value.bind(target);
      return value;
    },
  });
  const pendingMigrations = async (migrations: readonly SqlMigration[]) => {
    const { rows } = await client
      .prepare<{ name: string }>("SELECT name FROM __migrations")
      .execute();
    const applied = new Set(rows.map((row) => row.name));
    return migrations.filter(({ name }) => !applied.has(name));
  };
  const bootstrapSlot = async () => {
    const { rows } = await client
      .prepare<{ server_time: number | string }>(
        "SELECT UNIX_TIMESTAMP() AS server_time",
      )
      .execute();
    const seconds = Number(rows[0]?.server_time);
    if (!Number.isSafeInteger(seconds) || seconds <= 0)
      throw appError(APP_ERROR_CODE, "SQL did not return a clock for storage preparation.");
    return Math.floor(seconds / DDL_WINDOW_SECONDS);
  };
  return {
    async migrate(migrations, proceed, withinDeadline = () => true, onRetryAfter) {
      let pending: readonly SqlMigration[];
      try {
        pending = await pendingMigrations(migrations);
      } catch (error: unknown) {
        if (!missingTable(error)) throw error;
        if (!proceed()) return migrations.length;
        const slot = await bootstrapSlot();
        if (!(await claimLedger(slot))) return migrations.length;
        try {
          pending = await pendingMigrations(migrations);
        } catch (probeError: unknown) {
          if (!missingTable(probeError)) throw probeError;
          if ((await bootstrapSlot()) !== slot || !withinDeadline())
            return migrations.length;
          await client.executeDDL(
            "CREATE TABLE IF NOT EXISTS __migrations (id BIGINT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(255) NOT NULL, migratedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)",
          );
          pending = migrations;
        }
      }
      if (!pending.length) return 0;

      // Migration ids are generated positive. Reserve -1 to serialize cold
      // workers sharing a ledger, with server-clock takeover after a timeout.
      const owner = `asfound-migration-lease:${randomUUID()}`;
      await client
        .prepare("INSERT IGNORE INTO __migrations (id, name) VALUES (-1, ?)")
        .bindParams(owner)
        .execute();
      await client
        .prepare(
          `UPDATE __migrations SET name = ?, migratedAt = CURRENT_TIMESTAMP
           WHERE id = -1 AND UNIX_TIMESTAMP(migratedAt) <= UNIX_TIMESTAMP() - 60`,
        )
        .bindParams(owner)
        .execute();
      try {
        // Expired attempts are safe to remove even if another worker owns the lease.
        const expiry = DDL_WINDOW_SECONDS + SCHEMA_STEP_MS / 1000 + 1;
        await client
          .prepare(
            `DELETE FROM __migrations WHERE name = ?
             AND UNIX_TIMESTAMP(migratedAt) <= UNIX_TIMESTAMP() - ?`,
          )
          .bindParams(DDL_ATTEMPT, expiry)
          .execute();
        const { rows: ledger } = await client
          .prepare<{
            id: number | string;
            name: string;
            migrated_ts?: number | string | null;
            server_time?: number | string | null;
          }>(
            "SELECT id, name, UNIX_TIMESTAMP(migratedAt) AS migrated_ts, UNIX_TIMESTAMP() AS server_time FROM __migrations",
          )
          .execute();
        const applied = new Set(ledger.map(({ name }) => name));
        pending = migrations.filter(({ name }) => !applied.has(name));
        if (!ledger.some(({ id, name }) => String(id) === "-1" && name === owner))
          return pending.length;
        const spent = ledger.filter(({ name }) => name === DDL_ATTEMPT).length;
        let available = Math.max(0, MIGRATION_DDL_BUDGET - spent);
        if (available <= 0 && pending.length > 0) {
          const attemptTimes = ledger
            .filter(({ name }) => name === DDL_ATTEMPT)
            .map(({ migrated_ts }) => Number(migrated_ts))
            .filter((ts) => Number.isFinite(ts))
            .sort((a, b) => a - b);
          const serverTime = Number(ledger[0]?.server_time);
          const targetTs = attemptTimes[spent - MIGRATION_DDL_BUDGET];
          onRetryAfter?.(
            Number.isFinite(targetTs) && Number.isFinite(serverTime)
              ? Math.max(1, Math.ceil(targetTs + expiry - serverTime))
              : expiry,
          );
          return pending.length;
        }
        const newlyApplied = new Set<string>();
        for (const migration of pending) {
          if (newlyApplied.has(migration.name)) continue;
          if (available <= 0 || !proceed()) break;
          available--;
          // Keep the reservation even if the DDL or its checkpoint fails.
          await client
            .prepare("INSERT INTO __migrations (name) VALUES (?)")
            .bindParams(DDL_ATTEMPT)
            .execute();
          if (!withinDeadline()) break;
          let tableCreated = false;
          if (migration.impliedApplied?.length) {
            const match = /^\s*CREATE TABLE IF NOT EXISTS (\w+)/i.exec(
              migration.statement,
            );
            if (match) {
              try {
                await client
                  .prepare(`SELECT 1 FROM ${match[1]} LIMIT 0`)
                  .execute();
              } catch (probeError: unknown) {
                if (!missingTable(probeError)) throw probeError;
                tableCreated = true;
              }
            }
          }
          await client.executeDDL(migration.statement);
          const recorded = [
            migration.name,
            ...(tableCreated ? (migration.impliedApplied ?? []) : []),
          ].filter((name) => !applied.has(name) && !newlyApplied.has(name));
          for (const name of recorded) {
            await client
              .prepare("INSERT INTO __migrations (name) VALUES (?)")
              .bindParams(name)
              .execute();
            newlyApplied.add(name);
          }
        }
        return pending.filter(({ name }) => !newlyApplied.has(name)).length;
      } finally {
        await client
          .prepare("DELETE FROM __migrations WHERE id = -1 AND name = ?")
          .bindParams(owner)
          .execute();
      }
    },
    async execute(statement, parameters) {
      const result = await client
        .prepare<unknown>(statement)
        .bindParams(...parameters)
        .execute();
      return { rows: result.rows };
    },
  };
}

interface RecordRow {
  record_json: string;
  issue_id: string | null;
  issue_key: string | null;
  ready: number | boolean;
}

export class Database {
  private readonly schemas: Partial<
    Record<SchemaFeature, { invocationId?: string; ready: Promise<void> }>
  > = {};
  private readOnlyView = false;
  private releaseIntakeView = false;

  constructor(
    private readonly adapter: SqlAdapter = forgeSqlAdapter(),
    private readonly now: () => number = Date.now,
    private readonly options: {
      deferSchema?: boolean;
      invocationId?: () => string;
      /** Scheduled jobs only: trust the schema version row without reading the migration names. */
      fastSchema?: boolean;
      codeVersion?: () => string;
    } = {},
  ) {}

  readOnly(): Database {
    const view = new Database(
      {
        async migrate() {
          throw appError(APP_ERROR_CODE, "Database is read-only");
        },
        execute: async (statement, parameters) => {
          if (
            !/^\s*SELECT\b/i.test(statement) ||
            statement.includes(";") ||
            /\bFOR\s+(UPDATE|SHARE)\b|\bLOCK\s+IN\s+SHARE\s+MODE\b/i.test(
              statement,
            )
          )
            throw appError(APP_ERROR_CODE, "Database is read-only");
          return this.adapter.execute(statement, parameters);
        },
      },
      this.now,
      this.options,
    );
    view.readOnlyView = true;
    return view;
  }

  /** Queue release events against stable tables while newer migrations run. */
  releaseGuardIntake(): Pick<
    Database,
    "getSettings" | "listRecords" | "getContainment" | "queueReleaseGuard"
  > {
    const view = new Database(this.adapter, this.now);
    view.releaseIntakeView = true;
    return view;
  }

  async ensureSchema(
    feature: SchemaFeature =
      this.options.deferSchema || this.readOnlyView ? "core" : "cases",
  ): Promise<void> {
    if (this.releaseIntakeView) return;
    const invocationId = this.options.invocationId?.();
    let schema = this.schemas[feature];
    if (!schema || schema.invocationId !== invocationId) {
      schema = {
        invocationId,
        ready:
          this.readOnlyView && feature === "core"
            ? this.requireReadOnlyCoreSchema()
            : this.options.deferSchema || this.readOnlyView
              ? this.requirePreparedSchema(feature)
              : this.initializeSchema(feature),
      };
      this.schemas[feature] = schema;
    }
    try {
      await schema.ready;
    } catch (error: unknown) {
      if (this.schemas[feature] === schema) delete this.schemas[feature];
      throw error;
    }
  }

  private migrationNamesCache:
    | { invocationId?: string; names: Set<string> }
    | undefined;

  private cachedMigrationNames(): Set<string> | undefined {
    const invocationId = this.options.invocationId?.();
    const cached = this.migrationNamesCache;
    return cached && cached.invocationId === invocationId
      ? cached.names
      : undefined;
  }

  private rememberMigrationNames(names: Set<string>): void {
    if (MIGRATIONS.every(({ name }) => names.has(name)))
      this.migrationNamesCache = {
        invocationId: this.options.invocationId?.(),
        names,
      };
  }

  private async readMigrationNames(message: string): Promise<Set<string>> {
    const { rows } = await this.adapter.execute(
      "SELECT name FROM __migrations",
      [],
    );
    if (!Array.isArray(rows)) throw appError(APP_ERROR_CODE, message);
    return new Set((rows as { name: string }[]).map(({ name }) => name));
  }

  private async requirePreparedSchema(feature: SchemaFeature): Promise<void> {
    if (this.options.fastSchema) {
      try {
        if (await this.schemaVersionReady(feature)) return;
      } catch (error: unknown) {
        if (!missingTable(error)) throw error;
      }
    }
    let remaining = MIGRATIONS.length;
    try {
      const cached = this.cachedMigrationNames();
      const namesPending = cached
        ? Promise.resolve(cached)
        : this.readMigrationNames("SQL migration probe did not return rows");
      namesPending.catch(() => {});
      const required = feature === "core"
        ? CORE_MIGRATIONS.filter(({ name }) => !/^asfound_02[3-7]_/.test(name))
        : feature === "privacy" ? CORE_MIGRATIONS : MIGRATIONS;
      const versionPending = this.schemaVersionReady(feature);
      versionPending.catch(() => {});
      let names: Set<string>;
      try {
        names = await namesPending;
      } catch (error: unknown) {
        if (!missingTable(error)) throw error;
        names = new Set();
      }
      remaining = MIGRATIONS.filter(({ name }) => !names.has(name)).length;
      if (
        !required.every(({ name }) => names.has(name)) ||
        !(await versionPending) ||
        (feature === "cases" && !(await this.caseReviewIndexReady()))
      )
        throw storagePending(remaining);
      this.rememberMigrationNames(names);
      return;
    } catch (error: unknown) {
      if (!missingTable(error)) throw error;
    }
    throw storagePending(remaining);
  }

  private async schemaVersionReady(feature: SchemaFeature): Promise<boolean> {
    const { rows } = await this.adapter.execute(
      feature !== "cases"
        ? "SELECT version FROM asfound_schema WHERE version IN (?, ?)"
        : "SELECT version FROM asfound_schema WHERE version = ?",
      feature !== "cases" ? [CORE_SCHEMA_VERSION, SCHEMA_VERSION] : [SCHEMA_VERSION],
    );
    if (!Array.isArray(rows))
      throw appError(APP_ERROR_CODE, "SQL schema probe did not return rows");
    return rows.some(
      (row: unknown) =>
        row !== null &&
        typeof row === "object" &&
        "version" in row &&
        (row.version === SCHEMA_VERSION ||
          (feature !== "cases" && row.version === CORE_SCHEMA_VERSION)),
    );
  }

  private async requireReadOnlyCoreSchema(): Promise<void> {
    if (!(await this.schemaVersionReady("core")))
      throw appError(APP_ERROR_CODE,
        `SQL schema version ${CORE_SCHEMA_VERSION} or ${SCHEMA_VERSION} is unavailable for read-only access`,
      );
  }

  private async initializeSchema(feature: SchemaFeature): Promise<void> {
    const started = this.now();
    try {
      await this.schemaVersionReady(feature);
    } catch (error) {
      if (!missingTable(error)) throw error;
    }
    // Migration 013 is retired: its INSERT/SELECT could claim upgraded runs.
    // New inserts always have a state, so replaying this UPDATE is harmless.
    let statements = 0;
    let retryAfterSeconds: number | undefined;
    const withinDeadline = () => this.now() - started < SCHEMA_STEP_MS;
    const migrations = feature !== "cases" ? CORE_MIGRATIONS : MIGRATIONS;
    const remaining = await this.adapter.migrate(
      migrations,
      () => statements++ < SCHEMA_STEP_STATEMENTS && withinDeadline(),
      withinDeadline,
      (seconds) => {
        retryAfterSeconds = seconds;
      },
    );
    if (remaining > 0 || !withinDeadline())
      throw storagePending(remaining, runnableMigrations(migrations), retryAfterSeconds);
    await this.adapter.execute(
      `UPDATE asfound_runs SET posting_state = CASE
         WHEN comment_id IS NULL THEN 'legacy' ELSE 'posted' END
       WHERE posting_state IS NULL`,
      [],
    );
    await this.adapter.execute(
      `UPDATE asfound_settings SET sample_operation = ?
       WHERE sample_creating = TRUE AND sample_operation IS NULL`,
      [randomUUID()],
    );
    if (feature === "cases" && !(await this.caseReviewIndexReady())) {
      const backfillStarted = this.now();
      await this.backfillCaseReviewBindings(() => this.now() - backfillStarted < SCHEMA_STEP_MS);
    }
    await this.adapter.execute(
      "INSERT IGNORE INTO asfound_schema (version) VALUES (?)",
      [feature !== "cases" ? CORE_SCHEMA_VERSION : SCHEMA_VERSION],
    );
    if (feature === "cases")
      this.rememberMigrationNames(new Set(MIGRATIONS.map(({ name }) => name)));
  }

  private async rows<T>(
    statement: string,
    parameters: SqlValue[],
    feature?: SchemaFeature,
  ): Promise<T[]> {
    await this.ensureSchema(feature);
    return this.readRows<T>(statement, parameters);
  }

  private async readRows<T>(statement: string, parameters: SqlValue[]): Promise<T[]> {
    const result = await this.adapter.execute(statement, parameters);
    if (!Array.isArray(result.rows))
      throw appError(APP_ERROR_CODE, "SQL query did not return rows");
    return result.rows as T[];
  }

  async getSettings(site: string): Promise<SiteSettings | undefined> {
    try {
      return (await this.getSettingsSnapshot(site))?.settings;
    } catch (error: unknown) {
      // An installation without the settings table cannot own a release.
      if (this.releaseIntakeView && missingTable(error)) return undefined;
      throw error;
    }
  }

  async getSettingsSnapshot(site: string) {
    const [row] = await this.rows<{ settings_json: string }>(
      "SELECT settings_json FROM asfound_settings WHERE site_id = ?",
      [site],
    );
    return row === undefined
      ? undefined
      : {
          json: row.settings_json,
          settings: parseSettings(JSON.parse(row.settings_json)),
        };
  }

  async getSampleEvents(
    site: string,
    standardIssueId: string,
  ): Promise<unknown | undefined> {
    const [row] = await this.rows<{ setup_json: string }>(
      "SELECT setup_json FROM asfound_sample_events WHERE site_id = ? AND standard_issue_id = ?",
      [site, standardIssueId],
    );
    return row === undefined ? undefined : JSON.parse(row.setup_json);
  }

  async putSampleEvents(
    site: string,
    standardIssueId: string,
    setup: unknown,
  ): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT INTO asfound_sample_events (site_id, standard_issue_id, setup_json) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE setup_json = VALUES(setup_json)`,
      [site, standardIssueId, JSON.stringify(setup)],
    );
  }

  private async caseReviewIndexReady(): Promise<boolean> {
    const rows = await this.readRows(
      "SELECT binding_key FROM asfound_case_review_bindings WHERE site_id = '' AND binding_key = ?",
      [CASE_REVIEW_READY],
    );
    return rows.length === 1;
  }

  private async writeCaseReviewBinding(
    site: string,
    key: string,
    projectId: string,
    caseId: string,
    claimLabel: string,
    expectedCase?: string,
  ): Promise<void> {
    await this.adapter.execute(
      `INSERT IGNORE INTO asfound_case_review_bindings
       (site_id, binding_key, project_id, case_id, claim_label, issue_id, verified)
       ${expectedCase === undefined ? "VALUES (?, ?, ?, ?, ?, ?, ?)" :
         `SELECT ?, ?, ?, ?, ?, ?, ? FROM asfound_imported_cases
          WHERE site_id = ? AND project_id = ? AND case_key = ? AND case_json = ?`}`,
      [site, key, projectId, caseId, claimLabel, null, 0,
        ...(expectedCase === undefined ? [] :
          [site, projectId, createHash("sha256").update(caseId).digest("hex"), expectedCase])],
    );
    const [row] = await this.readRows<ReviewBindingRow>(
      `SELECT project_id, case_id, claim_label, issue_id FROM asfound_case_review_bindings
       WHERE site_id = ? AND binding_key = ?`,
      [site, key],
    );
    if (!row || row.project_id !== projectId || row.case_id !== caseId || row.claim_label !== claimLabel)
      throw appError(APP_ERROR_CODE, "The Jira review identity could not be verified.");
  }

  private async backfillCaseReviewBindings(withinDeadline: () => boolean): Promise<void> {
    const [checkpoint] = await this.readRows<ReviewBindingRow>(
      `SELECT project_id, case_id, claim_label, issue_id FROM asfound_case_review_bindings
       WHERE site_id = '' AND binding_key = ?`,
      [CASE_REVIEW_CURSOR],
    );
    let cursor = checkpoint ? [checkpoint.claim_label, checkpoint.project_id, checkpoint.case_id] : ["", "", ""];
    let offset = Number(checkpoint?.issue_id ?? 0);
    while (withinDeadline()) {
      const cases = await this.readRows<{
        site_id: string; project_id: string; case_key: string; case_id: string; case_json: string;
      }>(
        `SELECT site_id, project_id, case_key, case_id, case_json FROM asfound_imported_cases
         WHERE (site_id, project_id, case_key) ${offset ? ">=" : ">"} (?, ?, ?)
         ORDER BY site_id, project_id, case_key LIMIT ${CASE_PAGE_SIZE}`,
        cursor,
      );
      for (const row of cases) {
        const stored = JSON.parse(row.case_json) as CaseDocument | {
          document: CaseDocument; reviews: CaseReview[];
        };
        const reviews = "document" in stored ? stored.reviews : [];
        const sameRow = cursor[0] === row.site_id && cursor[1] === row.project_id && cursor[2] === row.case_key;
        let index = sameRow ? offset : 0;
        for (; index < reviews.length && withinDeadline(); index++) {
          const review = reviews[index];
          if (typeof review.label !== "string" ||
              (review.issueId !== undefined && !/^\d+$/.test(review.issueId)))
            throw appError(APP_ERROR_CODE, "A retained Jira review could not be indexed.");
          if (review.jiraCreation === "prepared") continue;
          // Only positive receipt provenance can restore authority. Legacy
          // references are retained for refusal even with no Jira metadata.
          const receipt = review.jiraReceipt === true ? review.issueId : undefined;
          const provisional = review.jiraAdopted === true && receipt ? `legacy:${receipt}` : undefined;
          const key = !receipt && review.issueId ? `legacy:${review.issueId}` : `claim:${review.label}`;
          await this.adapter.execute(
            `INSERT IGNORE INTO asfound_case_review_bindings
             (site_id, binding_key, project_id, case_id, claim_label, issue_id, verified)
             SELECT ?, entries.binding_key, ?, ?, ?, entries.issue_id, entries.verified
             FROM (SELECT ? AS binding_key, ? AS issue_id, ? AS verified
               ${receipt ? "UNION ALL SELECT ?, NULL, 0" : ""}
               ${provisional ? "UNION ALL SELECT ?, NULL, 0" : ""}) AS entries
             LEFT JOIN asfound_case_review_bindings AS ready ON ready.site_id = '' AND ready.binding_key = ?
             WHERE ready.binding_key IS NULL AND EXISTS (
               SELECT 1 FROM asfound_imported_cases
               WHERE site_id = ? AND project_id = ? AND case_key = ? AND case_json = ?
             )`,
            [row.site_id, row.project_id, row.case_id, review.label, key, receipt ?? null, receipt ? 1 : 0,
              ...(receipt ? [`receipt:${receipt}`] : []),
              ...(provisional ? [provisional] : []),
              CASE_REVIEW_READY, row.site_id, row.project_id, row.case_key, row.case_json],
          );
        }
        // A competing preparer may have finished while this worker was paused.
        if (await this.caseReviewIndexReady()) return;
        const unchanged = await this.readRows(
          `SELECT case_key FROM asfound_imported_cases
           WHERE site_id = ? AND project_id = ? AND case_key = ? AND case_json = ?`,
          [row.site_id, row.project_id, row.case_key, row.case_json],
        );
        if (unchanged.length !== 1) throw storagePending(0);
        // Keep the previous cursor if this is a new row and no review was written.
        if (index > 0 || !reviews.length) {
          cursor = [row.site_id, row.project_id, row.case_key];
          offset = index < reviews.length ? index : 0;
        }
        if (!withinDeadline()) break;
      }
      if (cases.length < CASE_PAGE_SIZE && withinDeadline()) {
        await this.writeCaseReviewBinding("", CASE_REVIEW_READY, "", "", "");
        return;
      }
      await this.adapter.execute(
        `INSERT INTO asfound_case_review_bindings
         (site_id, binding_key, project_id, case_id, claim_label, issue_id) VALUES ('', ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE project_id = VALUES(project_id), case_id = VALUES(case_id),
         claim_label = VALUES(claim_label), issue_id = VALUES(issue_id)`,
        [CASE_REVIEW_CURSOR, cursor[1], cursor[2], cursor[0], offset ? String(offset) : null],
      );
    }
    throw storagePending(0);
  }

  async hasCaseReviewHistory(): Promise<boolean> {
    try {
      const migrations = await this.readRows<{ name: string }>("SELECT name FROM __migrations", []);
      if (migrations.some(({ name }) => name === "asfound_022_imported_cases" ||
        name === "asfound_028_case_review_bindings")) return true;
    } catch (error: unknown) {
      if (!missingTable(error)) throw error;
    }
    // A retained cases schema can outlive its migration ledger. Use its
    // version to route the check and read the actual tables only for a
    // transitioning issue that is not native.
    try {
      return await this.schemaVersionReady("cases");
    } catch (error: unknown) {
      if (!missingTable(error)) throw error;
      return false;
    }
  }

  async getCaseReviewTarget(
    site: string,
    issueId: string,
  ): Promise<{ projectId: string; caseId: string; claimLabel: string } | "pending" | "unindexed" | "unavailable" | undefined> {
    try {
      // The independent receipt row detects a missing binding by issue ID even
      // when Jira metadata has changed. Read both in the same SQL snapshot.
      const rows = await this.readRows<ReviewBindingRow>(
        `SELECT binding_key, project_id, case_id, claim_label, issue_id, verified
         FROM asfound_case_review_bindings WHERE site_id = ? AND issue_id = ?
         UNION ALL
         SELECT binding_key, project_id, case_id, claim_label, issue_id, verified
         FROM asfound_case_review_bindings WHERE site_id = ? AND binding_key IN (?, ?)
         UNION ALL
         SELECT binding_key, project_id, case_id, claim_label, issue_id, verified FROM (
           SELECT binding_key, project_id, case_id, claim_label, issue_id, verified
           FROM asfound_case_review_bindings
           WHERE site_id = ? AND verified = FALSE
             AND (binding_key LIKE 'claim:%' OR binding_key LIKE 'legacy:%') LIMIT 1
         ) AS pending
         UNION ALL
         SELECT binding_key, project_id, case_id, claim_label, issue_id, verified
         FROM asfound_case_review_bindings WHERE site_id = '' AND binding_key = ?`,
        [site, issueId, site, `receipt:${issueId}`, `legacy:${issueId}`, site, CASE_REVIEW_READY],
      );
      const exact = rows.find((row) => row.issue_id === issueId);
      const receipt = rows.find((row) => row.binding_key === `receipt:${issueId}`);
      if (exact || receipt) {
        if (exact && receipt && (exact.verified === true || exact.verified === 1) &&
          exact.project_id === receipt.project_id && exact.case_id === receipt.case_id &&
          exact.claim_label === receipt.claim_label) {
          return { projectId: exact.project_id, caseId: exact.case_id, claimLabel: exact.claim_label };
        }
        return "unavailable";
      }
      const legacy = rows.find((row) => row.binding_key === `legacy:${issueId}`);
      if (legacy) {
        const acknowledged = await this.getVerifiedCaseReviewIssue(site, legacy.project_id, legacy.case_id, legacy.claim_label);
        // A later receipt can show that the observed search result was a different item.
        return acknowledged && acknowledged !== issueId ? undefined : "unavailable";
      }
      if (!rows.some(({ binding_key }) => binding_key === CASE_REVIEW_READY)) return "unindexed";
      return rows.some(({ binding_key }) => binding_key.startsWith("claim:") || binding_key.startsWith("legacy:"))
        ? "pending" : undefined;
    } catch (error: unknown) {
      if (!missingTable(error)) throw error;
      try {
        await this.readRows("SELECT case_key FROM asfound_imported_cases LIMIT 1", []);
        return "unindexed";
      } catch (probeError: unknown) {
        if (!missingTable(probeError)) throw probeError;
      }
      return await this.hasCaseReviewHistory() ? "unindexed" : undefined;
    }
  }

  async hasUnresolvedCaseReview(
    site: string,
    issueId: string,
    ref?: { marker: string } | { caseId: string; calibrationId: string; revision: string; reportHash: string },
  ): Promise<boolean> {
    if (!ref) {
      try {
        const rows = await this.readRows<ReviewBindingRow>(
          `SELECT binding_key, project_id, case_id, claim_label FROM asfound_case_review_bindings
           WHERE site_id = ? AND binding_key IN (?, ?)`,
          [site, `receipt:${issueId}`, `legacy:${issueId}`],
        );
        if (rows.some(({ binding_key }) => binding_key === `receipt:${issueId}`)) return true;
        const legacy = rows.find(({ binding_key }) => binding_key === `legacy:${issueId}`);
        if (legacy) {
          const acknowledged = await this.getVerifiedCaseReviewIssue(site, legacy.project_id, legacy.case_id, legacy.claim_label);
          return !acknowledged || acknowledged === issueId;
        }
      } catch {
        // A missing or unreadable index can still have a retained case reference.
      }
    }
    try {
      const field = ref && "marker" in ref ? `"jiraMarker":"${ref.marker}"` : `"issueId":"${issueId}"`;
      const rows = await this.readRows<{ case_json: string }>(
        ref && "caseId" in ref
          ? "SELECT case_json FROM asfound_imported_cases WHERE site_id = ? AND case_id = ?"
          : "SELECT case_json FROM asfound_imported_cases WHERE site_id = ? AND case_json LIKE ?",
        [site, ref && "caseId" in ref ? ref.caseId : `%${field}%`],
      );
      for (const { case_json } of rows) {
        const saved = JSON.parse(case_json) as CaseDocument | { document: CaseDocument; reviews: CaseReview[] };
        if ("document" in saved && saved.reviews.some((review) => {
          if (review.issueId === issueId) return true;
          if (!ref || review.jiraCreation === "prepared") return false;
          if ("marker" in ref) return review.jiraMarker === ref.marker &&
            (review.jiraReceipt !== true || review.jiraAdopted === true);
          return !review.jiraMarker && review.jiraReceipt !== true &&
            review.calibrationId === ref.calibrationId && review.revision === ref.revision &&
            review.reportHash === ref.reportHash;
        })) return true;
      }
    } catch (error: unknown) {
      if (!missingTable(error)) throw error;
    }
    return false;
  }

  async rememberUnverifiedCaseReview(
    site: string, projectId: string, caseId: string, label: string, issueId: string,
  ): Promise<void> {
    await this.writeCaseReviewBinding(site, `legacy:${issueId}`, projectId, caseId, label);
  }

  async writeCaseReviewClaim(
    site: string, projectId: string, caseId: string, label: string, expectedCase?: string,
  ): Promise<void> {
    await this.ensureSchema("cases");
    await this.writeCaseReviewBinding(site, `claim:${label}`, projectId, caseId, label, expectedCase);
  }

  async getVerifiedCaseReviewIssue(
    site: string, projectId: string, caseId: string, label: string,
  ): Promise<string | undefined> {
    const rows = await this.readRows<{ binding_key: string }>(
      `SELECT binding_key FROM asfound_case_review_bindings
       WHERE site_id = ? AND project_id = ? AND case_id = ? AND claim_label = ?
         AND binding_key LIKE 'receipt:%' LIMIT 2`,
      [site, projectId, caseId, label],
    );
    if (rows.length > 1)
      throw appError(APP_ERROR_CODE, "The Jira review identity could not be verified.");
    return rows[0]?.binding_key.slice("receipt:".length);
  }

  async bindCaseReview(site: string, projectId: string, caseId: string, label: string, issueId: string): Promise<void> {
    // Record the acknowledged ID before the binding and case confirmations.
    // Recovery can resume either interrupted confirmation with this receipt.
    await this.writeCaseReviewBinding(site, `receipt:${issueId}`, projectId, caseId, label);
    await this.adapter.execute(
      `UPDATE asfound_case_review_bindings SET issue_id = ?, verified = TRUE
       WHERE site_id = ? AND binding_key = ? AND project_id = ? AND case_id = ?
         AND (issue_id IS NULL OR issue_id = ?)`,
      [issueId, site, `claim:${label}`, projectId, caseId, issueId],
    );
    const target = await this.getCaseReviewTarget(site, issueId);
    if (!target || typeof target === "string" ||
      target.projectId !== projectId || target.caseId !== caseId || target.claimLabel !== label)
      throw appError(APP_ERROR_CODE, "The Jira review identity could not be verified.");
  }

  async clearCaseReviewClaim(site: string, label: string): Promise<void> {
    await this.adapter.execute(
      "DELETE FROM asfound_case_review_bindings WHERE site_id = ? AND binding_key = ? AND verified = FALSE",
      [site, `claim:${label}`],
    );
  }

  async hasNativeLot(site: string, issueId: string): Promise<boolean> {
    try {
      const rows = await this.readRows(
        "SELECT issue_id FROM asfound_records WHERE site_id = ? AND issue_id = ? AND record_kind = 'lot'",
        [site, issueId],
      );
      return rows.length === 1;
    } catch (error: unknown) {
      if (!missingTable(error)) throw error;
      return false;
    }
  }

  async listImportedCases(
    site: string,
    projectId: string,
    cursor?: CaseCursor,
  ): Promise<CasePage> {
    const after = cursor
      ? " AND (case_id > ? OR (case_id = ? AND case_key > ?))"
      : "";
    const rows = await this.rows<{
      case_id: string;
      case_key: string;
      title: string;
    }>(
      `SELECT case_id, case_key, title FROM asfound_imported_cases
       WHERE site_id = ? AND project_id = ?${after}
       ORDER BY case_id, case_key LIMIT ${CASE_PAGE_SIZE + 1}`,
      [
        site,
        projectId,
        ...(cursor ? [cursor.caseId, cursor.caseId, cursor.caseKey] : []),
      ],
      "cases",
    );
    const page = rows.slice(0, CASE_PAGE_SIZE);
    const last = page[CASE_PAGE_SIZE - 1];
    return {
      cases: page.map(({ case_id, title }) => ({
        caseId: case_id,
        title,
        source: "imported",
      })),
      ...(rows.length > CASE_PAGE_SIZE
        ? { nextCursor: { caseId: last.case_id, caseKey: last.case_key } }
        : {}),
    };
  }

  async getImportedCase(site: string, projectId: string, caseId: string) {
    const [row] = await this.rows<{
      case_json: string;
      policy: Model;
      source_digest: string;
      revision: string;
    }>(
      "SELECT case_json, policy, source_digest, revision FROM asfound_imported_cases WHERE site_id = ? AND project_id = ? AND case_key = ?",
      [site, projectId, createHash("sha256").update(caseId).digest("hex")],
      "cases",
    );
    if (row === undefined) return undefined;
    const stored = JSON.parse(row.case_json) as CaseDocument | {
      document: CaseDocument;
      reviews: CaseReview[];
    };
    return {
      json: "document" in stored ? JSON.stringify(stored.document) : row.case_json,
      reviews: "document" in stored ? stored.reviews : [],
      storageJson: row.case_json,
      policy: row.policy,
      sourceDigest: row.source_digest,
      revision: row.revision,
    };
  }

  async insertImportedCase(
    site: string,
    projectId: string,
    document: CaseDocument,
    policy: Model,
    sourceDigest: string,
    revision: string,
    settingsJson: string,
  ): Promise<void> {
    await this.ensureSchema("cases");
    await this.adapter.execute(
      `INSERT INTO asfound_imported_cases (site_id, project_id, case_key, case_id, title, policy, source_digest, revision, case_json)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (
         SELECT 1 FROM asfound_settings WHERE site_id = ? AND settings_json = ?
       )
       ON DUPLICATE KEY UPDATE revision = revision`,
      [
        site,
        projectId,
        createHash("sha256").update(document.caseId).digest("hex"),
        document.caseId,
        document.title,
        policy,
        sourceDigest,
        revision,
        JSON.stringify(document),
        site,
        settingsJson,
      ],
    );
  }

  async updateImportedCase(
    site: string,
    projectId: string,
    document: CaseDocument,
    expected: { revision: string; storageJson: string },
    revision: string,
    settingsJson: string,
    reviews: CaseReview[],
  ): Promise<boolean> {
    await this.ensureSchema("cases");
    const { rows } = await this.adapter.execute(
      `UPDATE asfound_imported_cases SET case_json = ?, revision = ?
       WHERE site_id = ? AND project_id = ? AND case_key = ? AND revision = ? AND case_json = ?
       AND EXISTS (
         SELECT 1 FROM asfound_settings WHERE site_id = ? AND settings_json = ?
       )`,
      [
        JSON.stringify(reviews.length ? { document, reviews } : document),
        revision,
        site,
        projectId,
        createHash("sha256").update(document.caseId).digest("hex"),
        expected.revision,
        expected.storageJson,
        site,
        settingsJson,
      ],
    );
    if (
      !rows ||
      typeof rows !== "object" ||
      !("affectedRows" in rows) ||
      typeof rows.affectedRows !== "number"
    )
      throw appError(APP_ERROR_CODE,
        "SQL did not confirm the case update. Open the saved case to verify the result.",
      );
    return rows.affectedRows === 1;
  }

  async getContainment(
    site: string,
    issueId: string,
  ): Promise<ContainmentRecord | undefined> {
    const [row] = await this.rows<{ state_json: string }>(
      "SELECT state_json FROM asfound_containment WHERE site_id = ? AND lot_issue_id = ?",
      [site, issueId],
    );
    if (!row) return undefined;
    return this.readContainment(row.state_json, issueId, () => this.pendingPrivacyActorIds(site));
  }

  async getContainments(
    site: string,
    issueIds: string[],
  ): Promise<Map<string, ContainmentRecord>> {
    if (!issueIds.length) return new Map();
    let privacyIds: Promise<string[]> | undefined;
    const pendingPrivacyIds = () => privacyIds ??= this.pendingPrivacyActorIds(site);
    if (issueIds.length > 1) pendingPrivacyIds().catch(() => {});
    const rows = await this.rows<{ lot_issue_id: string; state_json: string }>(
      `SELECT lot_issue_id, state_json FROM asfound_containment WHERE site_id = ? AND lot_issue_id IN (${issueIds.map(() => "?").join(", ")})`,
      [site, ...issueIds],
    );
    return new Map(await Promise.all(rows.map(async (row) =>
      [row.lot_issue_id, await this.readContainment(row.state_json, row.lot_issue_id, pendingPrivacyIds)] as const,
    )));
  }

  private async readContainment(
    stateJson: string,
    issueId: string,
    pendingPrivacyIds: () => Promise<string[]>,
  ): Promise<ContainmentRecord> {
    const value = JSON.parse(stateJson) as ContainmentRecord;
    if (
      value.version !== 1 ||
      value.lotIssueId !== issueId ||
      typeof value.lotId !== "string"
    )
      throw appError(APP_ERROR_CODE, "Stored containment identity or version is invalid.");
    if (value.hold || value.additionalHolds?.length || value.onset || value.corrections?.length || value.pendingCorrections?.length) {
      const accounts = containmentAccounts(value);
      for (const accountId of await pendingPrivacyIds())
        if (accounts.includes(accountId)) eraseContainmentActor(value, accountId);
    }
    return value;
  }

  async putContainment(site: string, state: ContainmentRecord): Promise<void> {
    await this.ensureSchema();
    const accounts = containmentAccounts(state);
    if ((state.hold || state.additionalHolds?.length || state.onset || state.corrections?.length || state.pendingCorrections?.length) && (await this.pendingPrivacyActors(site, accounts)).length)
      throw appError(APP_ERROR_CODE, "This actor's privacy request is being processed. Retry after privacy processing finishes.");
    await this.trackPrivacyAccounts(site, accounts);
    await this.adapter.execute(
      `INSERT INTO asfound_containment (site_id, lot_issue_id, state_json) VALUES (?, ?, ?)
      ON DUPLICATE KEY UPDATE state_json = VALUES(state_json)`,
      [site, state.lotIssueId, JSON.stringify(state)],
    );
  }

  async saveSettings(site: string, settings: SiteSettings): Promise<void> {
    const value = parseSettings(settings);
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT INTO asfound_settings (site_id, settings_json) VALUES (?, ?)
       ON DUPLICATE KEY UPDATE settings_json = VALUES(settings_json)`,
      [site, JSON.stringify(value)],
    );
  }

  /** The sample id Create persisted for this site, if any. */
  async getSampleChoice(site: string): Promise<string | undefined> {
    const [row] = await this.rows<{ sample_id: string | null }>(
      "SELECT sample_id FROM asfound_settings WHERE site_id = ?",
      [site],
    );
    return row?.sample_id ?? undefined;
  }

  async setSampleChoice(
    site: string,
    sampleId: string,
    operation: string = randomUUID(),
  ): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "UPDATE asfound_settings SET sample_id = ?, sample_creating = TRUE, sample_operation = ? WHERE site_id = ?",
      [sampleId, operation, site],
    );
  }

  async getSampleOperation(
    site: string,
    includeInactive = false,
  ): Promise<string | undefined> {
    const [row] = await this.rows<{ sample_operation: string | null }>(
      `SELECT sample_operation FROM asfound_settings WHERE site_id = ?${includeInactive ? "" : " AND sample_creating = TRUE"}`,
      [site],
    );
    return row?.sample_operation ?? undefined;
  }

  async isSampleCreating(site: string): Promise<boolean> {
    const [row] = await this.rows<{ sample_creating: boolean | number }>(
      "SELECT sample_creating FROM asfound_settings WHERE site_id = ?",
      [site],
    );
    return Boolean(row?.sample_creating);
  }

  async finishSampleCreation(site: string): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "UPDATE asfound_settings SET sample_creating = FALSE WHERE site_id = ?",
      [site],
    );
  }

  async queueReleaseGuard(site: string, guard: ReleaseGuard): Promise<void> {
    await this.ensureSchema();
    try {
      await this.adapter.execute(
        `INSERT INTO asfound_release_guards (site_id, issue_id, change_id, from_status) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE from_status = VALUES(from_status)`,
        [site, guard.issueId, guard.changeId, guard.from],
      );
    } catch (error: unknown) {
      if (!this.releaseIntakeView || !missingTable(error)) throw error;
      // Older versions could hold a lot before the release guard table existed.
      await this.adapter.execute(
        `INSERT INTO asfound_containment (site_id, lot_issue_id, state_json) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE state_json = VALUES(state_json)`,
        [
          site,
          legacyReleaseGuardKey(guard.issueId, guard.changeId),
          JSON.stringify(guard),
        ],
      );
    }
  }

  /**
   * Pending release guards together with whether the calibration reconcile
   * has any row to inspect, in one statement.
   */
  async reconcileReleaseWork(site: string): Promise<{
    guards: ReleaseGuard[];
    otherWork: boolean;
  }> {
    const rows = await this.rows<{
      kind: number | string;
      issue_id: string | null;
      change_id: string | null;
      from_status: string | null;
    }>(
      `SELECT 0 AS kind, issue_id, change_id, from_status FROM asfound_release_guards WHERE site_id = ?
       UNION ALL
       SELECT 1 AS kind, NULL AS issue_id, NULL AS change_id, state_json AS from_status FROM asfound_containment WHERE site_id = ? AND lot_issue_id LIKE ?
       UNION ALL
       SELECT 2 AS kind, NULL AS issue_id, NULL AS change_id, NULL AS from_status WHERE EXISTS (
         SELECT 1 FROM asfound_records WHERE site_id = ? AND record_kind = 'calibration' AND issue_id IS NOT NULL AND issue_id <> ''
       )`,
      [site, site, `${RELEASE_GUARD_PREFIX}%`, site],
    );
    const guards: ReleaseGuard[] = [];
    let otherWork = false;
    for (const row of rows) {
      const kind = Number(row.kind);
      if (kind === 0)
        guards.push({
          issueId: String(row.issue_id),
          changeId: String(row.change_id),
          from: String(row.from_status),
        });
      else if (kind === 1) {
        const guard = JSON.parse(String(row.from_status)) as ReleaseGuard;
        if (
          !guards.some(
            ({ issueId, changeId }) =>
              issueId === guard.issueId && changeId === guard.changeId,
          )
        )
          guards.push(guard);
      } else if (kind === 2) otherWork = true;
    }
    return {
      guards: guards.sort(
        (a, b) =>
          a.issueId.localeCompare(b.issueId) || a.changeId.localeCompare(b.changeId),
      ),
      otherWork,
    };
  }

  /**
   * One statement reads the SQL inputs the calibration reconcile depends on
   * plus the last converged stamp, and hashes them for change detection. Only
   * the release sweep's own row is left out: the calibration reconcile never
   * reads it, and the sweep rewrites it after most ticks.
   */
  async reconcileProbe(site: string): Promise<{
    fingerprint: string;
    stamp: string | undefined;
    issueIds: string[];
    calibrationIssueIds: string[];
  }> {
    const rows = await this.rows<{
      kind: unknown;
      k1: unknown;
      k2: unknown;
      v1: unknown;
      v2: unknown;
      v3: unknown;
      v4: unknown;
      v5: unknown;
    }>(
      `SELECT 'stamp' AS kind, '' AS k1, '' AS k2, owner AS v1, '' AS v2, '' AS v3, '' AS v4, '' AS v5
         FROM asfound_leases WHERE site_id = ? AND lease_name = ? AND expires_at = 0
       UNION ALL
       SELECT 'settings', '', '', settings_json, CAST(resetting AS CHAR), CAST(sample_creating AS CHAR), sample_operation, sample_id
         FROM asfound_settings WHERE site_id = ?
       UNION ALL
       SELECT 'record', record_kind, record_id, record_json, issue_id, issue_key, CAST(ready AS CHAR), ''
         FROM asfound_records WHERE site_id = ?
       UNION ALL
       SELECT 'measurement', lot_issue_id, row_id, row_json, '', '', '', ''
         FROM asfound_measurements WHERE site_id = ?
       UNION ALL
       SELECT 'check', row_id, '', row_json, '', '', '', ''
         FROM asfound_checks WHERE site_id = ?
       UNION ALL
       SELECT 'containment', lot_issue_id, '', state_json, '', '', '', ''
         FROM asfound_containment WHERE site_id = ? AND lot_issue_id <> ?
       UNION ALL
       SELECT 'run', issue_id, run_hash, '', comment_id, posting_state, '', ''
         FROM asfound_runs WHERE site_id = ?
       UNION ALL
       SELECT 'post', issue_id, run_hash, owner, comment_id, '', '', ''
         FROM asfound_evidence_posts WHERE site_id = ?
       UNION ALL
       SELECT 'source', issue_id, run_hash, receipt, '', '', '', ''
         FROM asfound_evidence_sources WHERE site_id = ?
       UNION ALL
       SELECT 'input', issue_id, run_hash, receipt, headline, evidence, '', ''
         FROM asfound_evidence_inputs WHERE site_id = ?
       UNION ALL
       SELECT 'confirmer', issue_id, run_hash, account_id, '', '', '', ''
         FROM asfound_evidence_confirmers WHERE site_id = ?
       UNION ALL
       SELECT 'conflict', issue_id, '', project_id, lot_id, jira_customer, sql_customer, observed_at
         FROM asfound_lot_customer_conflicts WHERE site_id = ?
       UNION ALL
       SELECT 'privacy', account_id, '', updated_at, CAST(next_report_at AS CHAR), action, erase_cursor, ''
         FROM asfound_privacy_accounts WHERE site_id = ?
       UNION ALL
       SELECT 'guard', issue_id, change_id, from_status, '', '', '', ''
         FROM asfound_release_guards WHERE site_id = ?
       UNION ALL
       SELECT 'sync', project_id, '', revision, anchor_issue_id, generation, CAST(pending AS CHAR), ''
         FROM asfound_notebook_sync WHERE site_id = ?
       UNION ALL
       SELECT 'schema', '', '', CAST(version AS CHAR), '', '', '', ''
         FROM asfound_schema`,
      [
        site, RECONCILE_STAMP,
        site, site, site, site,
        site, releaseSweepKey(),
        site, site, site, site, site, site, site, site, site,
      ],
    );
    const norm = (value: unknown) =>
      value === null || value === undefined ? null : String(value);
    let stamp: string | undefined;
    const parts: string[] = [];
    const issueIds = new Set<string>();
    const calibrationIssueIds = new Set<string>();
    for (const row of rows) {
      const kind = String(row.kind);
      if (kind === "stamp") {
        stamp = norm(row.v1) ?? undefined;
        continue;
      }
      if (kind === "record") {
        const issueId = norm(row.v2);
        if (issueId) {
          issueIds.add(issueId);
          if (norm(row.k1) === "calibration") calibrationIssueIds.add(issueId);
        }
      }
      parts.push(
        JSON.stringify([
          kind,
          norm(row.k1),
          norm(row.k2),
          norm(row.v1),
          norm(row.v2),
          norm(row.v3),
          norm(row.v4),
          norm(row.v5),
        ]),
      );
    }
    parts.push(JSON.stringify(["code", this.options.codeVersion?.() ?? ""]));
    parts.sort();
    return {
      fingerprint: createHash("sha256").update(parts.join("\n")).digest("hex"),
      stamp,
      issueIds: [...issueIds].sort(),
      calibrationIssueIds: [...calibrationIssueIds].sort(),
    };
  }

  /** Saves the converged reconcile stamp, or removes it when null. */
  async saveReconcileStamp(site: string, stamp: string | null): Promise<void> {
    await this.ensureSchema();
    if (stamp === null) {
      await this.adapter.execute(
        "DELETE FROM asfound_leases WHERE site_id = ? AND lease_name = ? AND expires_at = 0",
        [site, RECONCILE_STAMP],
      );
      return;
    }
    await this.adapter.execute(
      `INSERT INTO asfound_leases (site_id, lease_name, owner, expires_at) VALUES (?, ?, ?, 0)
       ON DUPLICATE KEY UPDATE owner = VALUES(owner), expires_at = 0`,
      [site, RECONCILE_STAMP, stamp],
    );
  }

  async listReleaseGuards(site: string): Promise<ReleaseGuard[]> {
    const rows = await this.rows<{
      issue_id: string;
      change_id: string;
      from_status: string;
    }>(
      "SELECT issue_id, change_id, from_status FROM asfound_release_guards WHERE site_id = ? ORDER BY issue_id, change_id",
      [site],
    );
    const guards = rows.map((row) => ({
      issueId: row.issue_id,
      changeId: row.change_id,
      from: row.from_status,
    }));
    const legacy = await this.rows<{ state_json: string }>(
      "SELECT state_json FROM asfound_containment WHERE site_id = ? AND lot_issue_id LIKE ?",
      [site, `${RELEASE_GUARD_PREFIX}%`],
    );
    if (!legacy.length) return guards;
    for (const row of legacy) {
      const guard = JSON.parse(row.state_json) as ReleaseGuard;
      if (
        !guards.some(
          ({ issueId, changeId }) =>
            issueId === guard.issueId && changeId === guard.changeId,
        )
      )
        guards.push(guard);
    }
    return guards.sort(
      (a, b) =>
        a.issueId.localeCompare(b.issueId) || a.changeId.localeCompare(b.changeId),
    );
  }

  async completeReleaseGuard(
    site: string,
    issueId: string,
    changeId: string,
  ): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "DELETE FROM asfound_release_guards WHERE site_id = ? AND issue_id = ? AND change_id = ?",
      [site, issueId, changeId],
    );
    await this.adapter.execute(
      "DELETE FROM asfound_containment WHERE site_id = ? AND lot_issue_id = ?",
      [site, legacyReleaseGuardKey(issueId, changeId)],
    );
  }

  /**
   * Numeric lot ids after `after`, in key order, for the scheduled release
   * sweep: numeric containment keys plus mapped lot record issue ids. Other
   * containment rows use letter-prefixed keys that sort after Jira issue ids;
   * non-numeric keys are never returned.
   */
  async listReleaseSweepIds(
    site: string,
    after: string,
    limit: number,
  ): Promise<string[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw appError(APP_ERROR_CODE, "Release sweep limit must be between 1 and 100.");
    const rows = await this.rows<{ id: string }>(
      `SELECT id FROM (
         SELECT lot_issue_id AS id FROM asfound_containment
         WHERE site_id = ? AND lot_issue_id > ?
         UNION
         SELECT issue_id AS id FROM asfound_records
         WHERE site_id = ? AND record_kind = 'lot' AND issue_id IS NOT NULL AND issue_id > ?
       ) AS sweep_ids
       ORDER BY id LIMIT ${limit}`,
      [site, after, site, after],
    );
    return rows
      .map((row) => row.id)
      .filter((issueId) => /^\d+$/.test(issueId));
  }

  /** Reads the verified-since mark and the sweep state in one SQL statement. */
  async getReleaseSweepRecord(site: string): Promise<{
    verifiedSince?: string;
    state: ReleaseSweepState;
  }> {
    const rows = await this.rows<{ lot_issue_id: string; state_json: string }>(
      "SELECT lot_issue_id, state_json FROM asfound_containment WHERE site_id = ? AND lot_issue_id IN (?, ?)",
      [site, verifiedSinceKey(), releaseSweepKey()],
    );
    let verifiedSince: string | undefined;
    const state = emptyReleaseSweepState();
    for (const row of rows) {
      try {
        const value: unknown = JSON.parse(row.state_json);
        if (!value || typeof value !== "object") continue;
        if (row.lot_issue_id === verifiedSinceKey()) {
          const at = (value as { verifiedSince?: unknown }).verifiedSince;
          if (typeof at === "string" && Number.isFinite(Date.parse(at)))
            verifiedSince = at;
        } else if (row.lot_issue_id === releaseSweepKey()) {
          const stored = (value as { releaseSweep?: unknown }).releaseSweep;
          if (stored && typeof stored === "object") {
            const input = stored as Partial<ReleaseSweepState>;
            if (typeof input.cursor === "string") state.cursor = input.cursor;
            if (input.confirmed && typeof input.confirmed === "object")
              state.confirmed = input.confirmed;
            if (input.flagged && typeof input.flagged === "object")
              state.flagged = input.flagged;
          }
        }
      } catch {
        // A malformed special row is ignored; the sweep starts that part over.
      }
    }
    return {
      ...(verifiedSince === undefined ? {} : { verifiedSince }),
      state,
    };
  }

  /** Writes asfound-verified-since once and returns the stored value. */
  async putVerifiedSinceOnce(site: string, at: string): Promise<string> {
    await this.ensureSchema();
    await this.adapter.execute(
      "INSERT IGNORE INTO asfound_containment (site_id, lot_issue_id, state_json) VALUES (?, ?, ?)",
      [
        site,
        verifiedSinceKey(),
        JSON.stringify({
          version: 1,
          lotId: "verified-since",
          lotIssueId: verifiedSinceKey(),
          verifiedSince: at,
        }),
      ],
    );
    const [row] = await this.rows<{ state_json: string }>(
      "SELECT state_json FROM asfound_containment WHERE site_id = ? AND lot_issue_id = ?",
      [site, verifiedSinceKey()],
    );
    try {
      const value = row
        ? (JSON.parse(row.state_json) as { verifiedSince?: unknown })
        : undefined;
      if (
        typeof value?.verifiedSince === "string" &&
        Number.isFinite(Date.parse(value.verifiedSince))
      )
        return value.verifiedSince;
    } catch {
      // Fall back to the requested stamp if the stored row cannot be parsed.
    }
    return at;
  }

  async putReleaseSweepState(site: string, state: ReleaseSweepState): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT INTO asfound_containment (site_id, lot_issue_id, state_json) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE state_json = VALUES(state_json)`,
      [
        site,
        releaseSweepKey(),
        JSON.stringify({
          version: 1,
          lotId: "release-sweep",
          lotIssueId: releaseSweepKey(),
          releaseSweep: state,
        }),
      ],
    );
  }

  /** Clears a lot's sweep decision when a real status change into a release status arrives. */
  async forgetReleaseSweepDecision(site: string, issueId: string): Promise<void> {
    const record = await this.getReleaseSweepRecord(site);
    let changed = false;
    if (Object.hasOwn(record.state.confirmed, issueId)) {
      delete record.state.confirmed[issueId];
      changed = true;
    }
    if (Object.hasOwn(record.state.flagged, issueId)) {
      delete record.state.flagged[issueId];
      changed = true;
    }
    if (changed) await this.putReleaseSweepState(site, record.state);
  }

  /** The stored correction rows' revision identities and pre-write stamps. */
  async listCorrectionRows(site: string): Promise<CorrectionRevisionRow[]> {
    const rows = await this.rows<{ state_json: string }>(
      "SELECT state_json FROM asfound_containment WHERE site_id = ? AND lot_issue_id LIKE ?",
      [site, "asfound-correction:%"],
    );
    const result: CorrectionRevisionRow[] = [];
    for (const row of rows) {
      try {
        const value = JSON.parse(row.state_json) as {
          corrections?: {
            recordedAt?: unknown;
            before?: { revision?: unknown };
            after?: { revision?: unknown };
          }[];
        };
        for (const entry of value.corrections ?? []) {
          if (
            typeof entry.recordedAt === "string" &&
            typeof entry.before?.revision === "string" &&
            typeof entry.after?.revision === "string"
          )
            result.push({
              recordedAt: entry.recordedAt,
              beforeRevision: entry.before.revision,
              afterRevision: entry.after.revision,
            });
        }
      } catch {
        // Ignore a malformed correction row; the sweep reads other evidence.
      }
    }
    return result;
  }

  async isResetting(site: string): Promise<boolean> {
    const [row] = await this.rows<{ resetting: number | boolean }>(
      "SELECT resetting FROM asfound_settings WHERE site_id = ?",
      [site],
    );
    return row?.resetting === 1 || row?.resetting === true;
  }

  async setResetting(
    site: string,
    resetting: boolean,
    operation?: string,
  ): Promise<void> {
    await this.ensureSchema();
    if (operation)
      await this.adapter.execute(
        "UPDATE asfound_settings SET resetting = ?, sample_operation = ? WHERE site_id = ?",
        [resetting ? 1 : 0, operation, site],
      );
    else
      await this.adapter.execute(
        "UPDATE asfound_settings SET resetting = ? WHERE site_id = ?",
        [resetting ? 1 : 0, site],
      );
  }

  async listRecords(site: string): Promise<MappedRecord[]> {
    const rows = await this.rows<RecordRow>(
      "SELECT record_json, issue_id, issue_key, ready FROM asfound_records WHERE site_id = ? ORDER BY record_kind, record_id",
      [site],
    );
    return rows.map((row) => ({
      record: parseRecord(JSON.parse(row.record_json)),
      ...(row.issue_id === null ? {} : { issueId: row.issue_id }),
      ...(row.issue_key === null ? {} : { issueKey: row.issue_key }),
      ready: row.ready === 1 || row.ready === true,
    }));
  }

  async putRecord(
    site: string,
    record: LabRecord,
    issueId?: string,
    issueKey?: string,
    ready = false,
  ): Promise<void> {
    const value = parseRecord(record);
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT INTO asfound_records (site_id, record_kind, record_id, record_json, issue_id, issue_key, ready)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE record_json = CASE
         WHEN record_kind = VALUES(record_kind) AND record_id = VALUES(record_id)
         THEN VALUES(record_json) ELSE NULL END, issue_id = VALUES(issue_id),
         issue_key = VALUES(issue_key), ready = VALUES(ready)`,
      [
        site,
        value.kind,
        value.data.id,
        JSON.stringify(value),
        issueId ?? null,
        issueKey ?? null,
        ready ? 1 : 0,
      ],
    );
  }

  async deleteRecord(
    site: string,
    kind: LabRecord["kind"],
    id: string,
  ): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "DELETE FROM asfound_records WHERE site_id = ? AND record_kind = ? AND record_id = ?",
      [site, kind, id],
    );
  }

  async listMeasurements(site: string): Promise<Measurement[]> {
    const rows = await this.rows<{ row_json: string }>(
      "SELECT row_json FROM asfound_measurements WHERE site_id = ? ORDER BY lot_issue_id, row_id",
      [site],
    );
    return rows.map((row) => parseMeasurement(JSON.parse(row.row_json)));
  }

  async putMeasurements(
    site: string,
    rows: { lotIssueId: string; row: Measurement }[],
  ): Promise<void> {
    const values = rows.map(({ lotIssueId, row }) => ({
      lotIssueId,
      row: parseMeasurement(row),
    }));
    if (values.length === 0) return;
    await this.ensureSchema();
    for (let offset = 0; offset < values.length; offset += SQL_WRITE_CHUNK) {
      const chunk = values.slice(offset, offset + SQL_WRITE_CHUNK);
      await this.adapter.execute(
        `INSERT INTO asfound_measurements (site_id, lot_issue_id, row_id, row_json)
         VALUES ${chunk.map(() => "(?, ?, ?, ?)").join(", ")}
         ON DUPLICATE KEY UPDATE row_json = VALUES(row_json)`,
        chunk.flatMap(({ lotIssueId, row }) => [
          site,
          lotIssueId,
          row.id,
          JSON.stringify(row),
        ]),
      );
    }
  }

  async listChecks(site: string): Promise<AcceptedCheck[]> {
    const rows = await this.rows<{ row_json: string }>(
      "SELECT row_json FROM asfound_checks WHERE site_id = ? ORDER BY row_id",
      [site],
    );
    return rows.map((row) => parseCheck(JSON.parse(row.row_json)));
  }

  async putChecks(site: string, checks: AcceptedCheck[]): Promise<void> {
    const values = checks.map(parseCheck);
    if (values.length === 0) return;
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT INTO asfound_checks (site_id, row_id, row_json)
       VALUES ${values.map(() => "(?, ?, ?)").join(", ")}
       ON DUPLICATE KEY UPDATE row_json = VALUES(row_json)`,
      values.flatMap((row) => [site, row.id, JSON.stringify(row)]),
    );
  }

  async deleteCheck(site: string, id: string): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "DELETE FROM asfound_checks WHERE site_id = ? AND row_id = ?",
      [site, id],
    );
  }

  async getRun(
    site: string,
    issueId: string,
    hash: string,
  ): Promise<{ report: LookBackReport; commentId?: string } | undefined> {
    const [row] = await this.rows<{
      report_json: string;
      comment_id: string | null;
    }>(
      "SELECT report_json, comment_id FROM asfound_runs WHERE site_id = ? AND issue_id = ? AND run_hash = ?",
      [site, issueId, hash],
    );
    if (row === undefined) return undefined;
    const report = JSON.parse(row.report_json) as LookBackReport;
    if (report.hash !== hash)
      throw appError(APP_ERROR_CODE, "Stored look-back hash does not match the run");
    return {
      report,
      ...(row.comment_id === null ? {} : { commentId: row.comment_id }),
    };
  }

  async listRuns(
    site: string,
    issueId: string,
    currentHash?: string,
  ): Promise<LookBackReport[]> {
    const current = currentHash
      ? await this.getRun(site, issueId, currentHash)
      : undefined;
    const limit = current ? RUNS_LIMIT - 1 : RUNS_LIMIT;
    const rows = await this.rows<{ run_hash: string; report_json: string }>(
      current
        ? `SELECT run_hash, report_json FROM asfound_runs WHERE site_id = ? AND issue_id = ? AND run_hash <> ? ORDER BY run_hash LIMIT ${limit}`
        : `SELECT run_hash, report_json FROM asfound_runs WHERE site_id = ? AND issue_id = ? ORDER BY run_hash LIMIT ${limit}`,
      current ? [site, issueId, currentHash!] : [site, issueId],
    );
    const runs = rows.map((row) => {
      const report = JSON.parse(row.report_json) as LookBackReport;
      if (report.hash !== row.run_hash)
        throw appError(APP_ERROR_CODE, "Stored look-back hash does not match the run");
      return report;
    });
    if (current) runs.unshift(current.report);
    return runs;
  }

  async saveRun(
    site: string,
    issueId: string,
    report: LookBackReport,
    commentId?: string,
  ): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT INTO asfound_runs (site_id, issue_id, run_hash, report_json, comment_id, posting_state) VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE report_json = VALUES(report_json), comment_id = COALESCE(VALUES(comment_id), comment_id)`,
      [
        site,
        issueId,
        report.hash,
        JSON.stringify(report),
        commentId ?? null,
        commentId === undefined ? "unposted" : "posted",
      ],
    );
  }

  async putResults(
    site: string,
    issueId: string,
    report: LookBackReport,
  ): Promise<void> {
    if (report.results.length === 0) return;
    await this.ensureSchema();
    for (
      let offset = 0;
      offset < report.results.length;
      offset += SQL_WRITE_CHUNK
    ) {
      const chunk = report.results.slice(offset, offset + SQL_WRITE_CHUNK);
      await this.adapter.execute(
        `INSERT INTO asfound_results (site_id, issue_id, run_hash, row_id, result_json)
         VALUES ${chunk.map(() => "(?, ?, ?, ?, ?)").join(", ")}
         ON DUPLICATE KEY UPDATE result_json = VALUES(result_json)`,
        chunk.flatMap((row) => [
          site,
          issueId,
          report.hash,
          row.measurementId,
          JSON.stringify(row),
        ]),
      );
    }
  }

  async claimEvidencePost(
    site: string,
    issueId: string,
    hash: string,
    owner: string,
  ): Promise<boolean> {
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT IGNORE INTO asfound_evidence_posts (site_id, issue_id, run_hash, owner)
       SELECT ?, ?, ?, ? WHERE NOT EXISTS (
         SELECT 1 FROM asfound_runs WHERE site_id = ? AND issue_id = ? AND run_hash = ?
         AND posting_state = 'legacy' AND comment_id IS NULL
       )`,
      [site, issueId, hash, owner, site, issueId, hash],
    );
    const [claim] = await this.rows<{
      owner: string;
      comment_id: string | null;
    }>(
      "SELECT owner, comment_id FROM asfound_evidence_posts WHERE site_id = ? AND issue_id = ? AND run_hash = ?",
      [site, issueId, hash],
    );
    return claim?.owner === owner && claim.comment_id === null;
  }

  async listRunComments(
    site: string,
    issueId: string,
  ): Promise<{ hash: string; commentId: string }[]> {
    await this.ensureSchema();
    const rows = await this.rows<{ run_hash: string; comment_id: string }>(
      "SELECT run_hash, comment_id FROM asfound_runs WHERE site_id = ? AND issue_id = ? AND comment_id IS NOT NULL ORDER BY run_hash",
      [site, issueId],
    );
    return rows.map((row) => ({
      hash: row.run_hash,
      commentId: row.comment_id,
    }));
  }

  /** Releases this owner's claim only while it is still unacknowledged. */
  async releaseEvidencePost(
    site: string,
    issueId: string,
    hash: string,
    owner: string,
  ): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "DELETE FROM asfound_evidence_posts WHERE site_id = ? AND issue_id = ? AND run_hash = ? AND owner = ? AND comment_id IS NULL",
      [site, issueId, hash, owner],
    );
  }

  async acknowledgeEvidencePost(
    site: string,
    issueId: string,
    hash: string,
    commentId: string,
  ): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT INTO asfound_evidence_posts (site_id, issue_id, run_hash, owner, comment_id) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE comment_id = VALUES(comment_id)`,
      [site, issueId, hash, "recovered", commentId],
    );
  }

  async listEvidenceClaims(
    site: string,
    issueId: string,
  ): Promise<EvidencePostClaim[]> {
    const rows = await this.rows<{
      run_hash: string;
      owner: string;
      comment_id: string | null;
    }>(
      `SELECT run_hash, owner, comment_id FROM asfound_evidence_posts WHERE site_id = ? AND issue_id = ?
       UNION ALL
       SELECT r.run_hash, 'legacy' AS owner, r.comment_id FROM asfound_runs r
       WHERE r.site_id = ? AND r.issue_id = ? AND r.posting_state = 'legacy' AND r.comment_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM asfound_evidence_posts p
         WHERE p.site_id = r.site_id AND p.issue_id = r.issue_id AND p.run_hash = r.run_hash)
       ORDER BY run_hash`,
      [site, issueId, site, issueId],
    );
    return rows.map((row) => ({
      hash: row.run_hash,
      owner: row.owner,
      ...(row.comment_id === null ? {} : { commentId: row.comment_id }),
    }));
  }

  async addEvidenceSource(
    site: string,
    issueId: string,
    hash: string,
    receipt: string,
  ): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "INSERT IGNORE INTO asfound_evidence_sources (site_id, issue_id, run_hash, receipt) VALUES (?, ?, ?, ?)",
      [site, issueId, hash, receipt],
    );
  }

  async listEvidenceSources(
    site: string,
    issueId: string,
  ): Promise<EvidenceSource[]> {
    const rows = await this.rows<{ run_hash: string; receipt: string }>(
      "SELECT run_hash, receipt FROM asfound_evidence_sources WHERE site_id = ? AND issue_id = ? ORDER BY run_hash, receipt",
      [site, issueId],
    );
    return rows.map((row) => ({ hash: row.run_hash, receipt: row.receipt }));
  }

  async saveEvidenceInput(
    site: string,
    issueId: string,
    input: EvidenceRendererInput,
  ): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "INSERT IGNORE INTO asfound_evidence_inputs (site_id, issue_id, run_hash, receipt, headline, evidence) VALUES (?, ?, ?, ?, ?, ?)",
      [
        site,
        issueId,
        input.hash,
        input.receipt,
        input.headline,
        input.evidence,
      ],
    );
  }

  async listEvidenceInputs(
    site: string,
    issueId: string,
  ): Promise<EvidenceRendererInput[]> {
    const rows = await this.rows<{
      run_hash: string;
      receipt: string;
      headline: string;
      evidence: string;
    }>(
      "SELECT run_hash, receipt, headline, evidence FROM asfound_evidence_inputs WHERE site_id = ? AND issue_id = ? ORDER BY run_hash, receipt",
      [site, issueId],
    );
    return rows.map((row) => ({
      hash: row.run_hash,
      receipt: row.receipt,
      headline: row.headline,
      evidence: row.evidence,
    }));
  }

  async getEvidenceInput(
    site: string,
    issueId: string,
    hash: string,
    receipt: string,
  ): Promise<Pick<EvidenceRendererInput, "headline" | "evidence"> | undefined> {
    const [row] = await this.rows<{ headline: string; evidence: string }>(
      "SELECT headline, evidence FROM asfound_evidence_inputs WHERE site_id = ? AND issue_id = ? AND run_hash = ? AND receipt = ?",
      [site, issueId, hash, receipt],
    );
    return row && { headline: row.headline, evidence: row.evidence };
  }

  async saveEvidenceConfirmers(
    site: string,
    issueId: string,
    hash: string,
    accountIds: string[],
  ): Promise<void> {
    accountIds = accountIds.filter((accountId) => accountId !== "unknown");
    if (accountIds.length === 0) return;
    if (accountIds.some((id) => !id.trim() || id.length > 128))
      throw appError(APP_ERROR_CODE, "Invalid confirmer account id.");
    await this.ensureSchema();
    if (this.options.deferSchema) await this.ensureSchema("privacy");
    const pending = await this.rows<{ account_id: string }>(
      "SELECT account_id FROM asfound_privacy_accounts WHERE site_id = ? AND action IS NOT NULL", [site],
    );
    const erasing = new Set(pending.map(({ account_id }) => account_id));
    accountIds = accountIds.filter((accountId) => !erasing.has(accountId));
    if (!accountIds.length) return;
    await this.trackPrivacyAccounts(site, accountIds);
    await this.adapter.execute(
      `INSERT IGNORE INTO asfound_evidence_confirmers (site_id, issue_id, run_hash, account_id)
       VALUES ${accountIds.map(() => "(?, ?, ?, ?)").join(", ")}`,
      accountIds.flatMap((id) => [site, issueId, hash, id]),
    );
  }

  async listEvidenceConfirmers(
    site: string,
    issueId: string,
  ): Promise<EvidenceConfirmer[]> {
    const rows = await this.rows<{ run_hash: string; account_id: string }>(
      "SELECT run_hash, account_id FROM asfound_evidence_confirmers WHERE site_id = ? AND issue_id = ? ORDER BY run_hash, account_id",
      [site, issueId],
    );
    return rows.map((row) => ({
      hash: row.run_hash,
      accountId: row.account_id,
    }));
  }

  /** Removes Reset's SQL evidence while keeping unresolved Jira privacy targets and hash-only guards. */
  async deleteEvidence(site: string, issueId: string, unresolvedProjectId?: string): Promise<void> {
    await this.ensureSchema("privacy");
    if (unresolvedProjectId) {
      await this.adapter.execute(
        "INSERT IGNORE INTO asfound_privacy_reset_targets (site_id, issue_id, project_id) VALUES (?, ?, ?)",
        [site, issueId, unresolvedProjectId],
      );
    } else {
      await this.adapter.execute(
        "DELETE FROM asfound_privacy_reset_targets WHERE site_id = ? AND issue_id = ?",
        [site, issueId],
      );
      await this.clearLotCustomerConflict(site, issueId);
    }
    await this.adapter.execute(
      "UPDATE asfound_notebook_sync SET anchor_issue_id = NULL WHERE site_id = ? AND anchor_issue_id = ?",
      [site, issueId],
    );
    for (const table of [
      "asfound_evidence_inputs",
      "asfound_evidence_confirmers",
    ]) {
      await this.adapter.execute(
        `DELETE FROM ${table} WHERE site_id = ? AND issue_id = ?`,
        [site, issueId],
      );
    }
  }

  private async trackPrivacyAccounts(
    site: string,
    accounts: (string | undefined)[],
    retrievedAt = new Date(this.now()).toISOString(),
  ): Promise<void> {
    if (this.options.deferSchema) await this.ensureSchema("privacy");
    const valid = [...new Set(accounts)].filter(
      (account): account is string => validPrivacyAccount(account),
    );
    for (let offset = 0; offset < valid.length; offset += 90) {
      const batch = valid.slice(offset, offset + 90);
      await this.adapter.execute(
        `INSERT IGNORE INTO asfound_privacy_accounts (site_id, account_id, updated_at) VALUES ${batch.map(() => "(?, ?, ?)").join(", ")}`,
        batch.flatMap((account) => [site, account, retrievedAt]),
      );
    }
  }

  async pendingPrivacyActorIds(site: string): Promise<string[]> {
    let names = this.cachedMigrationNames();
    if (!names) {
      names = await this.readMigrationNames("SQL migration query did not return rows");
      this.rememberMigrationNames(names);
    }
    if (!names.has("asfound_023_privacy_accounts")) return [];
    const { rows } = await this.adapter.execute(
      "SELECT account_id FROM asfound_privacy_accounts WHERE site_id = ? AND action IS NOT NULL",
      [site],
    );
    if (!Array.isArray(rows)) throw appError(APP_ERROR_CODE, "SQL privacy query did not return rows");
    return (rows as { account_id: string }[]).map(({ account_id }) => account_id);
  }

  private async pendingPrivacyActors(site: string, accounts: (string | undefined)[]): Promise<string[]> {
    return (await this.pendingPrivacyActorIds(site))
      .filter((accountId) => accounts.includes(accountId));
  }

  async registerHistoricalAccounts(site: string, accounts: string[]): Promise<void> {
    await this.trackPrivacyAccounts(site, accounts, "1970-01-01T00:00:00.000Z");
  }

  async privacyProgress(site: string, operation: "cleanup" | "erase", subject: string) {
    const rows = await this.rows<{ issue_id: string; progress_json: string }>(
      "SELECT issue_id, progress_json FROM asfound_privacy_progress WHERE site_id = ? AND operation = ? AND subject_id = ?",
      [site, operation, subject], "privacy",
    );
    return new Map(rows.map(({ issue_id, progress_json }) => [issue_id, JSON.parse(progress_json) as PrivacyProgress]));
  }

  async savePrivacyProgress(site: string, operation: "cleanup" | "erase", subject: string, issueId: string, progress: PrivacyProgress): Promise<void> {
    await this.adapter.execute(
      `INSERT INTO asfound_privacy_progress (site_id, operation, subject_id, issue_id, progress_json)
       VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE progress_json = VALUES(progress_json)`,
      [site, operation, subject, issueId, JSON.stringify(progress)],
    );
  }

  async completePrivacyErasure(site: string, accountId: string): Promise<void> {
    await this.adapter.execute(
      "DELETE FROM asfound_privacy_progress WHERE site_id = ? AND operation = 'erase' AND (subject_id = ? OR (subject_id = '' AND issue_id = ?))",
      [site, accountId, accountId],
    );
    await this.adapter.execute("DELETE FROM asfound_privacy_accounts WHERE site_id = ? AND account_id = ?", [site, accountId]);
  }

  async lotCustomerConflicts(site: string): Promise<Map<string, LotCustomerConflict>> {
    await this.ensureSchema();
    let names = this.cachedMigrationNames();
    if (!names) {
      const migrations = await this.readRows<{ name: string }>(
        "SELECT name FROM __migrations",
        [],
      );
      names = new Set(migrations.map(({ name }) => name));
      this.rememberMigrationNames(names);
    }
    if (!names.has("asfound_027_lot_customer_conflicts")) return new Map();
    const rows = await this.readRows<{
      issue_id: string; project_id: string; lot_id: string;
      jira_customer: string; sql_customer: string; observed_at: string;
    }>(
      "SELECT issue_id, project_id, lot_id, jira_customer, sql_customer, observed_at FROM asfound_lot_customer_conflicts WHERE site_id = ?",
      [site],
    );
    return new Map(rows.map((row) => [row.issue_id, {
      projectId: row.project_id, lotId: row.lot_id, jiraCustomer: row.jira_customer,
      sqlCustomer: row.sql_customer, observedAt: row.observed_at,
    }]));
  }

  async preserveLotCustomerConflict(
    site: string, issueId: string, conflict: Omit<LotCustomerConflict, "observedAt">,
    previous?: LotCustomerConflict,
  ): Promise<void> {
    await this.ensureSchema("privacy");
    const observed = new Date(this.now()).toISOString();
    if (previous) {
      await this.adapter.execute(
        `UPDATE asfound_lot_customer_conflicts SET jira_customer = ?, observed_at = ?
         WHERE site_id = ? AND issue_id = ? AND project_id = ? AND lot_id = ? AND jira_customer = ? AND observed_at = ?`,
        [conflict.jiraCustomer, observed, site, issueId, previous.projectId, previous.lotId, previous.jiraCustomer, previous.observedAt],
      );
    } else {
      await this.adapter.execute(
        `INSERT IGNORE INTO asfound_lot_customer_conflicts
         (site_id, issue_id, project_id, lot_id, jira_customer, sql_customer, observed_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [site, issueId, conflict.projectId, conflict.lotId, conflict.jiraCustomer, conflict.sqlCustomer, observed],
      );
    }
    const saved = (await this.lotCustomerConflicts(site)).get(issueId);
    if (!saved || saved.projectId !== conflict.projectId || saved.lotId !== conflict.lotId ||
      saved.jiraCustomer !== conflict.jiraCustomer || saved.sqlCustomer !== conflict.sqlCustomer)
      throw appError(APP_ERROR_CODE, "Resolve the existing lot customer conflict before reconciling another Jira value.");
  }

  async clearLotCustomerConflict(site: string, issueId: string): Promise<void> {
    await this.adapter.execute("DELETE FROM asfound_lot_customer_conflicts WHERE site_id = ? AND issue_id = ?", [site, issueId]);
  }

  private async listCaseReviews(
    site: string,
  ): Promise<{ issueId: string; projectId: string; label: string }[]> {
    const migrations = await this.rows<{ name: string }>(
      "SELECT name FROM __migrations",
      [],
      "privacy",
    );
    if (!migrations.some(({ name }) => name === "asfound_022_imported_cases"))
      return [];
    try {
      const reviews: { issueId: string; projectId: string; label: string }[] = [];
      let cursor: { projectId: string; caseKey: string } | undefined;
      for (;;) {
        const after = cursor
          ? " AND (project_id > ? OR (project_id = ? AND case_key > ?))"
          : "";
        const rows = await this.rows<{
          project_id: string;
          case_key: string;
          case_json: string;
        }>(
          `SELECT project_id, case_key, case_json FROM asfound_imported_cases
           WHERE site_id = ?${after}
           ORDER BY project_id, case_key LIMIT ${CASE_PAGE_SIZE + 1}`,
          [
            site,
            ...(cursor ? [cursor.projectId, cursor.projectId, cursor.caseKey] : []),
          ],
          "privacy",
        );
        const page = rows.slice(0, CASE_PAGE_SIZE);
        for (const row of page) {
          const stored = JSON.parse(row.case_json) as
            | CaseDocument
            | { document: CaseDocument; reviews?: CaseReview[] };
          if (!("document" in stored) || !Array.isArray(stored.reviews)) continue;
          for (const review of stored.reviews) {
            if (
              typeof review.issueId === "string" &&
              /^\d+$/.test(review.issueId) &&
              typeof review.label === "string"
            )
              reviews.push({
                issueId: review.issueId,
                projectId: row.project_id,
                label: review.label,
              });
          }
        }
        if (rows.length <= CASE_PAGE_SIZE) break;
        const last = page[CASE_PAGE_SIZE - 1];
        cursor = { projectId: last.project_id, caseKey: last.case_key };
      }
      return reviews;
    } catch (error: unknown) {
      if (missingTable(error)) return [];
      throw error;
    }
  }

  async privacyCaseReviewTargets(
    site: string,
  ): Promise<Map<string, { projectId: string; label: string }>> {
    const reviews = await this.listCaseReviews(site);
    return new Map(
      reviews.map(({ issueId, projectId, label }) => [
        issueId,
        { projectId, label },
      ]),
    );
  }

  async privacyIssueIds(
    site: string,
    caseReviews?: ReadonlyMap<string, { projectId: string; label: string }>,
  ): Promise<string[]> {
    const rows = await this.rows<{ issue_id: string | null }>(
      `SELECT issue_id FROM asfound_records WHERE site_id = ?
       UNION SELECT anchor_issue_id AS issue_id FROM asfound_notebook_sync WHERE site_id = ?
       UNION SELECT lot_issue_id AS issue_id FROM asfound_containment WHERE site_id = ?
       UNION SELECT issue_id FROM asfound_evidence_inputs WHERE site_id = ?
       UNION SELECT issue_id FROM asfound_runs WHERE site_id = ?
       UNION SELECT issue_id FROM asfound_privacy_reset_targets WHERE site_id = ?`,
      [site, site, site, site, site, site],
      "privacy",
    );
    const containmentRows = await this.rows<{ state_json: string }>(
      "SELECT state_json FROM asfound_containment WHERE site_id = ? AND lot_issue_id NOT LIKE ?",
      [site, `${RELEASE_GUARD_PREFIX}%`],
      "privacy",
    );
    const ids = new Set<string>();
    const add = (id: unknown) => {
      if (typeof id === "string" && /^\d+$/.test(id)) ids.add(id);
    };
    for (const { issue_id } of rows) add(issue_id);
    for (const { state_json } of containmentRows) {
      const state = JSON.parse(state_json) as ContainmentRecord;
      add(state.notice?.issueId);
      add(state.notice?.supersedes?.issueId);
      for (const withdrawal of state.withdrawals ?? []) add(withdrawal.issueId);
    }
    const reviewIds = caseReviews
      ? [...caseReviews.keys()]
      : (await this.listCaseReviews(site)).map(({ issueId }) => issueId);
    for (const issueId of reviewIds) add(issueId);
    return [...ids].sort();
  }

  async privacyResetTargets(site: string): Promise<Map<string, string>> {
    const rows = await this.rows<{ issue_id: string; project_id: string }>(
      "SELECT issue_id, project_id FROM asfound_privacy_reset_targets WHERE site_id = ?",
      [site],
      "privacy",
    );
    return new Map(rows.map(({ issue_id, project_id }) => [issue_id, project_id]));
  }

  async privacyCleanupCompleted(site: string): Promise<Set<string>> {
    const rows = await this.rows<{ issue_id: string }>(
      "SELECT issue_id FROM asfound_property_cleanup WHERE site_id = ?", [site],
    );
    return new Set(rows.map(({ issue_id }) => issue_id));
  }

  async completePrivacyCleanup(site: string, issueId: string): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute("INSERT IGNORE INTO asfound_property_cleanup (site_id, issue_id) VALUES (?, ?)", [site, issueId]);
    await this.adapter.execute("DELETE FROM asfound_privacy_progress WHERE site_id = ? AND operation = 'cleanup' AND subject_id = '' AND issue_id = ?", [site, issueId]);
  }

  async privacyAccounts(site: string): Promise<PrivacyAccount[]> {
    const states = await this.rows<{ state_json: string }>(
      "SELECT state_json FROM asfound_containment WHERE site_id = ? AND lot_issue_id NOT LIKE ?",
      [site, `${RELEASE_GUARD_PREFIX}%`],
    );
    const accounts = states.flatMap(({ state_json }) =>
      containmentAccounts(JSON.parse(state_json) as ContainmentRecord),
    );
    const confirmers = await this.rows<{ account_id: string }>(
      "SELECT DISTINCT account_id FROM asfound_evidence_confirmers WHERE site_id = ?",
      [site],
    );
    // Older installations did not record retrieval age. An epoch age forces
    // the reporting API to invalidate those copies instead of inventing an age.
    await this.trackPrivacyAccounts(site, [...accounts, ...confirmers.map(({ account_id }) => account_id)], "1970-01-01T00:00:00.000Z");
    const rows = await this.rows<{
      account_id: string;
      updated_at: string;
      next_report_at: number;
      action: "updated" | "closed" | null;
      erase_cursor: string | null;
    }>(
      "SELECT account_id, updated_at, next_report_at, action, erase_cursor FROM asfound_privacy_accounts WHERE site_id = ? ORDER BY next_report_at, account_id",
      [site],
    );
    return rows.map((row) => ({
      accountId: row.account_id,
      updatedAt: row.updated_at,
      nextReportAt: row.next_report_at,
      ...(row.action ? { action: row.action } : {}),
      ...(row.erase_cursor ? { eraseCursor: row.erase_cursor } : {}),
    }));
  }

  /**
   * True when a privacy tick has a report, erasure, cleanup or account
   * tracking candidate to act on. One statement returns the rows to inspect.
   */
  async privacyWorkPending(site: string, now: number): Promise<boolean> {
    // The query returns the small set of rows the tick would inspect; account
    // and issue sets stay in memory and no Jira call is made.
    const rows = await this.rows<{
      kind: string;
      value: string | number | null;
      flag: string | null;
      num: number | string | null;
    }>(
      `SELECT 'account' AS kind, account_id AS value, action AS flag, next_report_at AS num
         FROM asfound_privacy_accounts WHERE site_id = ?
       UNION ALL
       SELECT 'candidate', issue_id, NULL, NULL FROM asfound_records WHERE site_id = ? AND issue_id IS NOT NULL
       UNION ALL
       SELECT 'candidate', anchor_issue_id, NULL, NULL FROM asfound_notebook_sync WHERE site_id = ? AND anchor_issue_id IS NOT NULL
       UNION ALL
       SELECT 'containment', lot_issue_id, state_json, NULL FROM asfound_containment WHERE site_id = ? AND lot_issue_id NOT LIKE ?
       UNION ALL
       SELECT 'candidate', issue_id, NULL, NULL FROM asfound_evidence_inputs WHERE site_id = ?
       UNION ALL
       SELECT 'candidate', issue_id, NULL, NULL FROM asfound_runs WHERE site_id = ?
       UNION ALL
       SELECT 'candidate', issue_id, NULL, NULL FROM asfound_privacy_reset_targets WHERE site_id = ?
       UNION ALL
       SELECT 'completed', issue_id, NULL, NULL FROM asfound_property_cleanup WHERE site_id = ?
       UNION ALL
       SELECT 'confirmer', account_id, NULL, NULL FROM asfound_evidence_confirmers WHERE site_id = ?`,
      [
        site,
        site,
        site,
        site,
        `${RELEASE_GUARD_PREFIX}%`,
        site,
        site,
        site,
        site,
        site,
      ],
      "privacy",
    );
    const accounts = new Set<string>();
    const candidates = new Set<string>();
    const completed = new Set<string>();
    const actors: (string | undefined)[] = [];
    let due = false;
    let pendingErase = false;
    const addCandidate = (value: unknown) => {
      if (typeof value === "string" && /^\d+$/.test(value)) candidates.add(value);
    };
    for (const row of rows) {
      if (row.kind === "account") {
        if (row.value !== null) accounts.add(String(row.value));
        if (row.flag !== null) pendingErase = true;
        else if (Number(row.num) <= now) due = true;
      } else if (row.kind === "candidate") {
        addCandidate(row.value === null ? null : String(row.value));
      } else if (row.kind === "completed") {
        if (row.value !== null) completed.add(String(row.value));
      } else if (row.kind === "confirmer") {
        actors.push(row.value === null ? undefined : String(row.value));
      } else if (row.kind === "containment") {
        addCandidate(row.value);
        let state: ContainmentRecord;
        try {
          state = JSON.parse(String(row.flag)) as ContainmentRecord;
        } catch {
          return true;
        }
        if (!state || typeof state !== "object") return true;
        addCandidate(state.notice?.issueId);
        addCandidate(state.notice?.supersedes?.issueId);
        for (const withdrawal of state.withdrawals ?? []) addCandidate(withdrawal.issueId);
        actors.push(...containmentAccounts(state));
      }
    }
    if (due || pendingErase) return true;
    for (const issueId of candidates) if (!completed.has(issueId)) return true;
    for (const account of actors)
      if (validPrivacyAccount(account) && !accounts.has(account)) return true;
    for (const { issueId } of await this.listCaseReviews(site))
      if (!completed.has(issueId)) return true;
    return false;
  }

  async duePrivacyAccounts(site: string, now: number): Promise<{ accountId: string; updatedAt: string }[]> {
    const rows = await this.rows<{ account_id: string; updated_at: string }>(
      `SELECT account_id, updated_at FROM asfound_privacy_accounts
       WHERE site_id = ? AND action IS NULL AND next_report_at <= ?
       ORDER BY next_report_at, account_id LIMIT 90`,
      [site, now], "privacy",
    );
    return rows.map(({ account_id, updated_at }) => ({ accountId: account_id, updatedAt: updated_at }));
  }

  async recordPrivacyReport(
    site: string,
    accountId: string,
    nextReportAt: number,
    action?: "updated" | "closed",
  ): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "UPDATE asfound_privacy_accounts SET next_report_at = ?, action = ? WHERE site_id = ? AND account_id = ?",
      [nextReportAt, action ?? null, site, accountId],
    );
  }

  async recordPrivacyReports(site: string, accounts: { accountId: string; nextReportAt: number; action?: "updated" | "closed" }[]): Promise<void> {
    if (!accounts.length) return;
    await this.ensureSchema();
    await this.adapter.execute(
      `UPDATE asfound_privacy_accounts SET
       next_report_at = CASE account_id ${accounts.map(() => "WHEN ? THEN ?").join(" ")} ELSE next_report_at END,
       action = CASE account_id ${accounts.map(() => "WHEN ? THEN ?").join(" ")} ELSE action END
       WHERE site_id = ? AND account_id IN (${accounts.map(() => "?").join(", ")})`,
      [...accounts.flatMap(({ accountId, nextReportAt }) => [accountId, nextReportAt]),
       ...accounts.flatMap(({ accountId, action }) => [accountId, action ?? null]), site,
       ...accounts.map(({ accountId }) => accountId)],
    );
  }

  async erasePersonalData(site: string, accountId: string, retainAction = false, proceed = () => true): Promise<boolean> {
    const rows = await this.rows<{ lot_issue_id: string; state_json: string }>(
      "SELECT lot_issue_id, state_json FROM asfound_containment WHERE site_id = ? AND lot_issue_id NOT LIKE ?",
      [site, `${RELEASE_GUARD_PREFIX}%`],
    );
    for (const row of rows) {
      const state = JSON.parse(row.state_json) as ContainmentRecord;
      if (!containmentAccounts(state).includes(accountId)) continue;
      if (!proceed()) return false;
      eraseContainmentActor(state, accountId);
      await this.adapter.execute(
        "UPDATE asfound_containment SET state_json = ? WHERE site_id = ? AND lot_issue_id = ? AND state_json = ?",
        [JSON.stringify(state), site, row.lot_issue_id, row.state_json],
      );
    }
    if (!proceed()) return false;
    await this.adapter.execute(
      "DELETE FROM asfound_evidence_confirmers WHERE site_id = ? AND account_id = ?",
      [site, accountId],
    );
    if (!proceed()) return false;
    const inputs = await this.rows<{ issue_id: string; run_hash: string; receipt: string; headline: string; evidence: string }>(
      "SELECT issue_id, run_hash, receipt, headline, evidence FROM asfound_evidence_inputs WHERE site_id = ?", [site],
    );
    for (const input of inputs) {
      if (!input.headline.includes(accountId) && !input.evidence.includes(accountId)) continue;
      if (!proceed()) return false;
      await this.adapter.execute(
        "DELETE FROM asfound_evidence_inputs WHERE site_id = ? AND issue_id = ? AND run_hash = ? AND receipt = ?",
        [site, input.issue_id, input.run_hash, input.receipt],
      );
    }
    if (!retainAction)
      await this.adapter.execute(
        "DELETE FROM asfound_privacy_accounts WHERE site_id = ? AND account_id = ?",
        [site, accountId],
      );
    return true;
  }

  async leaseSecondsRemaining(site: string, name: string): Promise<number> {
    const [lease] = await this.rows<{ remaining: number }>(
      `SELECT expires_at - UNIX_TIMESTAMP() AS remaining FROM asfound_leases
       WHERE site_id = ? AND lease_name = ? AND expires_at > UNIX_TIMESTAMP()`,
      [site, name],
    );
    return lease?.remaining ?? 0;
  }

  async acquireLease(
    site: string,
    name: string,
    owner: string,
    ttlSeconds = 300,
  ): Promise<boolean> {
    if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0)
      throw appError(APP_ERROR_CODE, "Lease lifetime must be a positive number of seconds");
    await this.ensureSchema();
    await this.adapter.execute(
      "INSERT IGNORE INTO asfound_leases (site_id, lease_name, owner, expires_at) VALUES (?, ?, ?, UNIX_TIMESTAMP() + ?)",
      [site, name, owner, ttlSeconds],
    );
    await this.adapter.execute(
      `UPDATE asfound_leases SET owner = ?, expires_at = UNIX_TIMESTAMP() + ?
       WHERE site_id = ? AND lease_name = ? AND (expires_at <= UNIX_TIMESTAMP() OR owner = ?)`,
      [owner, ttlSeconds, site, name, owner],
    );
    const rows = await this.rows<{ owner: string }>(
      "SELECT owner FROM asfound_leases WHERE site_id = ? AND lease_name = ? AND owner = ? AND expires_at > UNIX_TIMESTAMP()",
      [site, name, owner],
    );
    return rows.length === 1;
  }

  async releaseLease(site: string, name: string, owner: string): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "DELETE FROM asfound_leases WHERE site_id = ? AND lease_name = ? AND owner = ?",
      [site, name, owner],
    );
  }

  // Reserved ledger row, separate from active leases and retained by sample Reset.
  async getFreshSpaceClaim(site: string): Promise<string | undefined> {
    const [row] = await this.rows<{ owner: string }>(
      "SELECT owner FROM asfound_leases WHERE site_id = ? AND lease_name = ? AND expires_at = 0",
      [site, FRESH_SPACE_CLAIM],
    );
    return row?.owner;
  }

  async reserveFreshSpace(site: string, token: string): Promise<boolean> {
    await this.ensureSchema();
    await this.adapter.execute(
      "INSERT IGNORE INTO asfound_leases (site_id, lease_name, owner, expires_at) VALUES (?, ?, ?, 0)",
      [site, FRESH_SPACE_CLAIM, token],
    );
    return (await this.getFreshSpaceClaim(site)) === token;
  }

  async recordFreshSpaceId(site: string, token: string, projectId: string): Promise<void> {
    const receipt = `${token}:${projectId}`;
    await this.ensureSchema();
    await this.adapter.execute(
      "UPDATE asfound_leases SET owner = ? WHERE site_id = ? AND lease_name = ? AND owner = ? AND expires_at = 0",
      [receipt, site, FRESH_SPACE_CLAIM, token],
    );
    if ((await this.getFreshSpaceClaim(site)) !== receipt)
      throw appError(APP_ERROR_CODE, "The software space receipt could not be saved. Retry to recover it.");
  }

  async discardFreshSpaceClaim(site: string, token: string): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "DELETE FROM asfound_leases WHERE site_id = ? AND lease_name = ? AND owner = ? AND expires_at = 0",
      [site, FRESH_SPACE_CLAIM, token],
    );
  }

  async releaseLeaseAndCheckOwner(site: string, name: string, owner: string): Promise<boolean> {
    await this.ensureSchema();
    // Expire the lease without losing its owner. Every later acquirer replaces
    // that owner before doing any work, even if it finishes and deletes the row
    // while this UPDATE's reply is in flight.
    try {
      await this.adapter.execute(
        `UPDATE asfound_leases SET expires_at = 0
         WHERE site_id = ? AND lease_name = ? AND owner = ? AND expires_at > UNIX_TIMESTAMP()`,
        [site, name, owner],
      );
    } catch (error: unknown) {
      // The write may have landed. Owner-scoped cleanup cannot remove a
      // successor's lease.
      await this.releaseLease(site, name, owner);
      throw error;
    }
    const rows = await this.rows<{ owner: string }>(
      `SELECT owner FROM asfound_leases
       WHERE site_id = ? AND lease_name = ? AND owner = ? AND expires_at = 0`,
      [site, name, owner],
    );
    return rows.length === 1;
  }

  async probeStorage(site: string): Promise<void> {
    const owner = randomUUID();
    const name = `self-test:${owner}`;
    await this.ensureSchema();
    try {
      if (!(await this.acquireLease(site, name, owner)))
        throw appError(APP_ERROR_CODE, "SQL diagnostic write could not be read back.");
    } finally {
      await this.releaseLease(site, name, owner);
    }
    const remaining = await this.rows<{ owner: string }>(
      "SELECT owner FROM asfound_leases WHERE site_id = ? AND lease_name = ? AND owner = ?",
      [site, name, owner],
    );
    if (remaining.length !== 0)
      throw appError(APP_ERROR_CODE, "SQL diagnostic cleanup could not be verified.");
  }

  async reset(site: string): Promise<void> {
    await this.ensureSchema();
    // Keep uncertain legacy outcomes after their report rows are removed.
    await this.adapter.execute(
      `INSERT IGNORE INTO asfound_evidence_posts (site_id, issue_id, run_hash, owner)
       SELECT site_id, issue_id, run_hash, 'legacy' FROM asfound_runs
       WHERE site_id = ? AND posting_state = 'legacy' AND comment_id IS NULL`,
      [site],
    );
    await this.adapter.execute(
      "DELETE FROM asfound_containment WHERE site_id = ? AND lot_issue_id NOT LIKE ?",
      [site, `${RELEASE_GUARD_PREFIX}%`],
    );
    for (const table of [
      "asfound_results",
      "asfound_runs",
      "asfound_measurements",
      "asfound_checks",
      "asfound_sample_events",
      "asfound_records",
    ]) {
      await this.adapter.execute(`DELETE FROM ${table} WHERE site_id = ?`, [
        site,
      ]);
    }
    await this.adapter.execute(
      "UPDATE asfound_settings SET sample_id = CASE WHEN sample_id = 'thermal' THEN sample_id ELSE NULL END, sample_creating = FALSE, sample_operation = NULL, resetting = FALSE WHERE site_id = ?",
      [site],
    );
  }
}
