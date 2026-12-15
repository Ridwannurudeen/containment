import { createHash, randomUUID } from "node:crypto";
import { guardBandFits } from "../../shared/decimal.ts";
import type {
  Lab,
  LookBackReport,
  Measurement,
  Model,
  CheckRanking,
  LookBackOptions,
} from "../../shared/engine.ts";
import {
  CALCULATION_SEMANTICS_VERSION,
  canonical,
  flagged,
  rankChecks,
  validateCalibrations,
} from "../../shared/engine.ts";
import {
  DEFAULT_SAMPLE,
  SAMPLES,
  OPTIONAL_SAMPLES,
  type Sample,
  type SampleId,
} from "../../shared/sample-lab.ts";
import { jiraEvidenceAssumptions, jiraEvidenceText, reportForCalibration } from "./core.ts";
import type {
  Database,
  EvidenceRendererInput,
  MappedRecord,
  NotebookRegistration,
} from "./database.ts";
import {
  Jira,
  JiraError,
  SAMPLE_LABEL,
  CHECK_PROPOSAL_LABEL,
  type JiraIssue,
} from "./jira.ts";
import {
  calculationUpgradeReason,
  FIXTURE_HOLD_LOT,
  FIXTURE_HOLDER,
  finishFixtureHold,
  placeFixtureOnsetProposal,
  startFixtureHold,
  HELD_LABEL,
  approvedLotEvidence,
  evidenceLinkOf,
  mirror,
  matchesFixtureEvidence,
  matchesLotIssue,
} from "./containment.ts";
import {
  notebookAnchor,
  notebookExport,
  notebookReset,
  notebookSequence,
  type NotebookPublication,
  type NotebookSavedOnsets,
} from "./notebook.ts";
import {
  evidenceHash,
  evidenceConfirmers,
  evidenceInput,
  PANEL_POINTER,
  renderEvidenceSummary,
  type AdfNode,
  type EvidenceCommentRef,
  type EvidenceText,
} from "./evidence-comment.ts";
import { handoffReceipt } from "./evidence-handoff.ts";
import { EvidenceUnavailable } from "./read-auth.ts";
import { onsetKey } from "./onset-key.ts";
import {
  parseRecord,
  parseMeasurement,
  parseSettings,
  parseCheckProposal,
  parseWhatIf,
  type AcceptedCheck,
  type CheckProposal,
  type LabRecord,
  type OnsetCalibration,
  type SavedOnset,
  type SiteSettings,
} from "./records.ts";

/** The failure item id of the sample this build seeds. */
export const SAMPLE_FAILURE_ID = DEFAULT_SAMPLE.failureId;
const identity = (record: LabRecord) => `${record.kind}:${record.data.id}`;
/** Every record identity any known sample seeds: what Reset may remove. */
const sampleIdentities = () =>
  new Set(
    Object.values(SAMPLES).flatMap((sample) =>
      sampleRecords(sample).map(identity),
    ),
  );
/** The records of `existing` that `sample` does not seed. */
const outside = (existing: MappedRecord[], sample: Sample) => {
  const target = new Set(sampleRecords(sample).map(identity));
  return existing.filter((entry) => !target.has(identity(entry.record)));
};

/**
 * Infer a sample when no choice is stored. The shared mass prefix belongs to
 * mass-v2 on legacy sites. An empty notebook uses the preferred sample.
 */
export function sampleOf(
  records: MappedRecord[],
  preferred: Sample = DEFAULT_SAMPLE,
): Sample {
  if (!records.length) return preferred;
  const legacy = SAMPLES["mass-v2"];
  if (!outside(records, legacy).length) return legacy;
  return (
    [preferred, ...Object.values(SAMPLES)].find(
      (sample) => !outside(records, sample).length,
    ) ?? preferred
  );
}
const identityLabel = (record: LabRecord) =>
  `asfound-${createHash("sha256").update(identity(record)).digest("hex").slice(0, 20)}`;

/** Bind a pre-upgrade lab without a persisted generation to its saved mappings. */
export function legacyResetGeneration(records: MappedRecord[]): string {
  return createHash("sha256")
    .update(canonical(records.map(({ record, issueId }) => [
      identity(record),
      issueId ?? null,
    ])))
    .digest("hex");
}

export interface LabSnapshot {
  revision: string;
  settings: SiteSettings;
  records: MappedRecord[];
  lab: Lab;
  failures: { id: string; issueId: string; issueKey?: string }[];
  guardBandRepairs?: { lotId: string; instrumentId: string }[];
}

function invalidGuardBand(
  value: Pick<Measurement, "lower" | "upper" | "decisionRule">,
): boolean {
  return (
    value.decisionRule.kind === "guarded" &&
    Number.isFinite(value.decisionRule.guardBand) &&
    value.decisionRule.guardBand >= 0 &&
    !guardBandFits(value.lower, value.upper, value.decisionRule.guardBand)
  );
}

const GUARD_BAND_REPAIR =
  "The agreed guard band exceeds half the recorded limits. Open Record edit to correct the lot specification and its matching measurements before running or approving evidence.";

export function snapshotRevision({
  settings,
  lab,
  records,
  failures,
}: Omit<LabSnapshot, "revision">): string {
  return createHash("sha256")
    .update(
      canonical({
        settings,
        lab,
        records,
        failures,
        calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
      }),
    )
    .digest("hex");
}

/**
 * The Lab page reply: the saved-policy look-back of every failed calibration,
 * or why it cannot be computed.
 */
export interface LabView extends LabSnapshot {
  lookBacks: ({ failureId: string } & (
    | { report: LookBackReport }
    | { error: string }
  ))[];
}

/**
 * Empty while a record is unready, and an error per failure the engine
 * rejects, so the Lab page still loads to repair the records.
 */
export function labView(snapshot: LabSnapshot): LabView {
  const ready = snapshot.records.every((entry) => entry.ready);
  return {
    ...snapshot,
    lookBacks: ready
      ? snapshot.failures.flatMap<LabView["lookBacks"][number]>((failure) => {
          if (snapshot.guardBandRepairs?.length)
            return [{ failureId: failure.id, error: GUARD_BAND_REPAIR }];
          const calibration = snapshot.lab.calibrations.find(
            (entry) => entry.id === failure.id,
          );
          if (!calibration) return [];
          try {
            return [
              {
                failureId: failure.id,
                report: reportForCalibration(
                  snapshot.lab,
                  calibration,
                  snapshot.settings.policy,
                ),
              },
            ];
          } catch (error: unknown) {
            return [
              {
                failureId: failure.id,
                error:
                  error instanceof Error
                    ? error.message
                    : "The look-back could not be computed.",
              },
            ];
          }
        })
      : [],
  };
}

export interface PanelSnapshot extends LabSnapshot {
  report: LookBackReport | null;
  reports: Record<Model, LookBackReport> | null;
  lots: { id: string; issueId?: string; issueKey?: string }[];
}

/**
 * Serialized UTF-8 bytes of evidence text (computed and remote) that one panel
 * response carries: the size of one complete remote handoff.
 */
export const PANEL_EVIDENCE_BYTES = 262_144;
const PANEL_RECEIPTS_PER_PAGE = 8;
const PANEL_RECEIPT_CONCURRENCY = 4;
const PANEL_EVIDENCE_TIMEOUT_MS = 8_000;

/** A stored remote input as the panel carries it. */
export interface PanelEvidenceInput extends EvidenceText {
  /**
   * Present when only a prefix is carried; the `storedEvidence` resolver
   * returns the complete input. Counts are in characters (code points);
   * `headlineCharacters` is present when the headline is cut too.
   */
  shortened?: {
    receipt: string;
    characters: number;
    headlineCharacters?: number;
  };
}

/** The stored evidence for one run hash of a work item, as the panel carries it. */
export interface StoredEvidence {
  hash: string;
  /** Forge's computed evidence for its saved run; whole for the current run when it fits. */
  computed?: string;
  /** Present when `computed` is a prefix; the `storedEvidence` resolver without a receipt returns it whole. */
  computedShortened?: { characters: number };
  /** Authenticated remote evidence with its context and citations, verbatim or marked as shortened. */
  inputs: PanelEvidenceInput[];
  confirmers: string[];
}

/** One complete stored text fetched on demand: a remote input, or a run's computed evidence. */
export type FullEvidence = EvidenceText | { computed: string };

const serializedBytes = (text: string) =>
  Buffer.byteLength(JSON.stringify(text), "utf8") - 2;

/** The longest prefix whose serialized text fits in `bytes`, never ending inside a surrogate pair. */
function prefixWithin(text: string, bytes: number): string {
  const whole = (length: number) =>
    /[\uD800-\uDBFF]/.test(text.charAt(length - 1)) ? length - 1 : length;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (serializedBytes(text.slice(0, whole(middle))) <= bytes) low = middle;
    else high = middle - 1;
  }
  return text.slice(0, whole(low));
}

export interface EvidencePage {
  evidence: StoredEvidence[];
  evidenceCursor?: string;
}

export interface LotContext {
  lotId: string;
  status: string;
  held: boolean;
  approval:
    | "none"
    | "awaiting"
    | "current"
    | "stale"
    | "repair"
    | "resume-approval"
    | "approval-interrupted";
  holdRenewalAvailable: boolean;
  fictionalHolder: boolean;
  changes: string[];
  sources: {
    issueId: string;
    issueKey: string;
    calibrationId: string;
    readings: LookBackReport["results"];
    heldSource: boolean;
    approvedSource: boolean;
  }[];
}

export interface PanelView extends PanelSnapshot, EvidencePage {
  lotContext?: LotContext;
}

export interface EvidenceVisibility {
  actor?: string;
  issues: ReadonlyMap<string, JiraIssue>;
  readIssue(id: string): Promise<JiraIssue>;
  verifySnapshot(value: LabSnapshot): Promise<void>;
  jira: Pick<Jira, "evidenceHandoff" | "evidenceComment" | "evidenceReceipts">;
}

export interface OnsetCandidate {
  issueKey: string;
  date: string;
  dateSource: "asfound-event" | "due date" | "created";
  summary: string;
  source: "jira-link" | "teamwork-graph";
}

export interface CheckProposalView {
  issueId: string;
  issueKey: string;
  hash: string;
  proposal: CheckProposal;
  accepted: boolean;
}

const proposalHash = (proposal: CheckProposal) =>
  createHash("sha256").update(canonical(proposal)).digest("hex");

export function assertFiniteEvidence(value: unknown): void {
  if (typeof value === "number" && !Number.isFinite(value))
    throw new Error(
      "The proposed metrology produces non-finite evidence. Check its uncertainty, coverage and comparison load.",
    );
  if (value && typeof value === "object")
    for (const entry of Object.values(value)) assertFiniteEvidence(entry);
}

export function validateLabEdit({
  lab,
  settings,
  records = [],
}: Pick<LabSnapshot, "lab" | "settings"> &
  Partial<Pick<LabSnapshot, "records">>): Map<string, LookBackReport> {
  if (
    records.some(
      ({ record }) =>
        record.kind === "lot" &&
        record.data.specifications.some(invalidGuardBand),
    )
  )
    throw new Error(GUARD_BAND_REPAIR);
  validateCalibrations(lab);
  const reports = new Map<string, LookBackReport>();
  for (const calibration of lab.calibrations) {
    const report = reportForCalibration(lab, calibration, settings.policy);
    assertFiniteEvidence(report);
    reports.set(calibration.id, report);
  }
  return reports;
}

class NotebookConflictError extends Error {}

export function sampleRecords(sample: Sample = DEFAULT_SAMPLE): LabRecord[] {
  const lab = sample.lab();
  const { failure } = sample;
  const records: LabRecord[] = [
    ...lab.instruments.map(
      (data): LabRecord => ({
        version: 1,
        kind: "instrument",
        sample: true,
        data,
      }),
    ),
    ...lab.calibrations.map(
      (data): LabRecord => ({
        version: 1,
        kind: "calibration",
        sample: true,
        data,
      }),
    ),
    {
      version: 1,
      kind: "calibration",
      sample: true,
      data: {
        id: sample.failureId,
        instrumentId: failure.instrumentId,
        at: failure.at,
        asFound: failure.asFound,
        asFoundU: failure.asFoundU,
        k: failure.k,
        link: sample.failureLink,
        result: "fail",
        adjusted: false,
      },
    },
  ];
  for (const id of [...new Set(lab.measurements.map((row) => row.lot))]) {
    const rows = lab.measurements.filter((row) => row.lot === id);
    const instrumentIds = [...new Set(rows.map((row) => row.instrumentId))];
    records.push({
      version: 1,
      kind: "lot",
      sample: true,
      data: {
        id,
        customer: rows[0].customer!,
        shipped: rows[0].shipped ?? false,
        instrumentIds,
        specifications: instrumentIds.map((instrumentId) => {
          const row = rows.find(
            (measurement) => measurement.instrumentId === instrumentId,
          )!;
          return {
            instrumentId,
            lower: row.lower,
            upper: row.upper,
            U: row.U,
            k: row.k ?? 2,
            decisionRule: row.decisionRule,
          };
        }),
      },
    });
  }
  return records.map(parseRecord);
}

type Notebook = Pick<
  Database,
  | "getSettings"
  | "saveSettings"
  | "getSampleChoice"
  | "getSampleOperation"
  | "setSampleChoice"
  | "isSampleCreating"
  | "finishSampleCreation"
  | "isResetting"
  | "setResetting"
  | "listRecords"
  | "putRecord"
  | "deleteRecord"
  | "listMeasurements"
  | "putMeasurements"
  | "listChecks"
  | "putChecks"
  | "deleteCheck"
  | "getRun"
  | "listRuns"
  | "saveRun"
  | "claimEvidencePost"
  | "acknowledgeEvidencePost"
  | "releaseEvidencePost"
  | "listRunComments"
  | "listEvidenceClaims"
  | "addEvidenceSource"
  | "listEvidenceSources"
  | "saveEvidenceInput"
  | "listEvidenceInputs"
  | "getEvidenceInput"
  | "saveEvidenceConfirmers"
  | "listEvidenceConfirmers"
  | "deleteEvidence"
  | "putResults"
  | "leaseSecondsRemaining"
  | "acquireLease"
  | "releaseLease"
  | "queueNotebookSync"
  | "pendingNotebookSync"
  | "completeNotebookSync"
  | "reset"
> &
  Partial<
    Pick<
      Database,
      "getSampleEvents" | "putSampleEvents" | "getContainment" | "putContainment"
    >
  >;

function targets(record: LabRecord): string[] {
  if (record.kind === "calibration")
    return [
      record.data.instrumentId,
      ...(record.data.standardId ? [record.data.standardId] : []),
    ];
  if (record.kind === "lot") return record.data.instrumentIds;
  return [];
}

function pendingMirror(entry: MappedRecord, settings: SiteSettings): boolean {
  return (
    settings.recordsMode === "forge-storage" &&
    !entry.ready &&
    !entry.issueId &&
    entry.record.kind === "calibration" &&
    entry.record.data.result === "fail"
  );
}

export class LabService {
  constructor(
    private readonly db: Notebook,
    private readonly jira: Jira,
    private readonly remoteRegister?: (
      site: string,
      projectId: string,
      revision: string | null,
      anchorIssueId: string | null,
      savedOnsets?: NotebookSavedOnsets,
      sequence?: number,
    ) => Promise<void>,
    private readonly remoteEvidence?: (
      site: string,
      issueId: string,
    ) => Promise<string[]>,
    private readonly sample: Sample = DEFAULT_SAMPLE,
    private readonly optional: readonly SampleId[] = OPTIONAL_SAMPLES,
  ) {}

  private eventStore(site: string) {
    const get = this.db.getSampleEvents?.bind(this.db);
    const put = this.db.putSampleEvents?.bind(this.db);
    if (!get || !put)
      throw new Error(
        "SQL event ownership storage is unavailable. No event work items were changed.",
      );
    return {
      get: (issueId: string) => get(site, issueId),
      put: (issueId: string, setup: unknown) => put(site, issueId, setup),
    };
  }

  /** The containment store, when this notebook provides one (the Forge database does). */
  private containmentStore() {
    const get = this.db.getContainment?.bind(this.db);
    const put = this.db.putContainment?.bind(this.db);
    return get && put ? { getContainment: get, putContainment: put } : undefined;
  }

  private async attemptNotebookSync(
    site: string,
    registration: NotebookRegistration,
    savedOnsets?: NotebookSavedOnsets,
    deadline = Date.now() + 3000,
  ): Promise<void> {
    const desired = await this.acknowledgeNotebookReset(site, registration, deadline);
    if (desired && await this.sendNotebookRegistration(
      site, desired, notebookSequence(desired.generation), deadline, savedOnsets,
    ))
      await this.db.completeNotebookSync(site, desired.projectId, desired.generation);
  }

  private async acknowledgeNotebookReset(
    site: string, registration: NotebookRegistration, deadline: number,
  ): Promise<NotebookRegistration | undefined> {
    const reset = notebookReset(registration.generation);
    if (!reset || reset.sequence === notebookSequence(registration.generation))
      return registration;
    const cancellation = { ...registration, revision: null, anchorIssueId: null };
    if (!(await this.sendNotebookRegistration(site, cancellation, reset.sequence, deadline)))
      return undefined;
    // Checkpoint the Reset before trying the pin. A lost pin acknowledgement
    // must retry the pin itself, since the remote would now reject the old Reset.
    await this.db.completeNotebookSync(site, registration.projectId, registration.generation, reset.generation);
    return { ...registration, generation: reset.generation };
  }

  private async sendNotebookRegistration(
    site: string,
    { projectId, revision, anchorIssueId }: NotebookRegistration,
    sequence: number,
    deadline: number,
    savedOnsets?: NotebookSavedOnsets,
  ): Promise<boolean> {
    const register = this.remoteRegister;
    const remaining = deadline - Date.now();
    if (!register || remaining <= 0) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        Promise.resolve()
          .then(() =>
            register(
              site,
              projectId,
              revision,
              anchorIssueId,
              savedOnsets?.length ? savedOnsets : undefined,
              sequence,
            ),
          )
          .then(
            () => true,
            () => false,
          ),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), remaining);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async registerNotebook(
    site: string,
    projectId: string,
    revision: string | null,
    anchorIssueId: string | null,
    savedOnsets?: NotebookSavedOnsets,
  ): Promise<void> {
    if (!this.remoteRegister) return;
    const registration = await this.db.queueNotebookSync(
      site,
      projectId,
      revision,
      anchorIssueId,
    );
    await this.attemptNotebookSync(site, registration, savedOnsets);
  }

  private async retryNotebookSync(
    site: string,
    includeAcknowledged = false,
  ): Promise<void> {
    if (!this.remoteRegister) return;
    const pending = await this.db.pendingNotebookSync(site);
    const registrations = includeAcknowledged
      ? await this.db.pendingNotebookSync(site, true)
      : pending;
    const store = this.containmentStore();
    const results = await Promise.allSettled(
      registrations.map(async (queued) => {
        const deadline = notebookReset(queued.generation) ? Date.now() + 3000 : undefined;
        const registration = deadline === undefined
          ? queued
          : await this.acknowledgeNotebookReset(site, queued, deadline);
        if (!registration) return;
        let onsets: NotebookSavedOnsets = [];
        if (registration.revision && registration.anchorIssueId) {
          const settings = await this.db.getSettings(site);
          if (settings?.projectId === registration.projectId) {
            const records = await this.db.listRecords(site);
            onsets = await this.notebookOnsets(site, records);
            if (onsets.length && store) {
              const index = await this.jira.notebookIndex(registration.anchorIssueId);
              if (index?.version !== 2 || !index.ready || index.revision !== registration.revision) {
                // The legacy pin cannot describe the saved onset. Keep the
                // old index unreadable even if publishing is interrupted.
                if (index?.ready !== false)
                  await this.jira.invalidateNotebook(registration.anchorIssueId);
                const desired = pending.some((entry) => entry.projectId === registration.projectId)
                  ? registration
                  : await this.db.queueNotebookSync(
                      site, registration.projectId, registration.revision, registration.anchorIssueId,
                    );
                const key = `notebook-migration:${settings.projectId}`;
                const migration = await store.getContainment(site, key);
                const progress = await this.publishOnsetNotebookUnderLease(
                  site, await this.readSnapshot(site), migration?.notebookMigration ?? null,
                );
                if (progress) {
                  await store.putContainment(site, {
                    version: 1, lotId: "notebook-migration", lotIssueId: key,
                    notebookMigration: progress,
                  });
                  return;
                }
                if (migration?.notebookMigration)
                  await store.putContainment(site, { ...migration, notebookMigration: undefined });
                const migrated = (await this.db.pendingNotebookSync(site)).find(
                  (entry) =>
                    entry.projectId === settings.projectId &&
                    entry.revision !== null &&
                    entry.generation !== desired.generation,
                );
                if (migrated) await this.attemptNotebookSync(site, migrated, onsets);
                return;
              }
            }
          }
        }
        const desired = includeAcknowledged || !notebookSequence(registration.generation)
          ? await this.db.queueNotebookSync(
              site,
              registration.projectId,
              registration.revision,
              registration.anchorIssueId,
            )
          : registration;
        await this.attemptNotebookSync(site, desired, onsets, deadline);
      }),
    );
    const failures = results.filter((result) => result.status === "rejected");
    if (failures.length) throw failures[0].reason;
  }

  async agentSync(site: string, projectId?: string): Promise<"pending" | "ready"> {
    const currentProject = (await this.db.getSettings(site))?.projectId;
    if (!currentProject || (projectId && currentProject !== projectId)) return "ready";
    const [creating, pending] = await Promise.all([
      this.db.isSampleCreating(site),
      this.db.pendingNotebookSync(site),
    ]);
    if (creating || pending.some((entry) => entry.projectId === currentProject))
      return "pending";
    if (this.remoteRegister) {
      const registration = (await this.db.pendingNotebookSync(site, true)).find((entry) => entry.projectId === currentProject);
      if (registration && (!registration.revision || !notebookSequence(registration.generation)) &&
        (await this.notebookOnsets(site, await this.db.listRecords(site))).length)
        return "pending";
    }
    return "ready";
  }

  async settings(site: string): Promise<SiteSettings> {
    const settings = await this.db.getSettings(site);
    if (!settings)
      throw new Error(
        "Choose a software space and save the lab settings first.",
      );
    return settings;
  }

  async configure(
    site: string,
    value: unknown,
    recordsMode: SiteSettings["recordsMode"],
  ): Promise<void> {
    const owner = randomUUID();
    if (!(await this.db.acquireLease(site, "sample", owner, 300)))
      throw new Error(
        "Lab setup or another operation is running; retry shortly.",
      );
    try {
      if (await this.db.isResetting(site))
        throw new Error("Finish the sample reset before changing settings.");
      const settings = parseSettings(value);
      settings.recordsMode = recordsMode;
      const project = await this.jira.project(settings.projectId);
      if (project.projectTypeKey !== "software")
        throw new Error(
          "Choose a software space. Service-management spaces do not support the assignment journey.",
        );
      if (
        !project.issueTypes?.some(
          (type) => type.id === settings.issueTypeId && !type.subtask,
        )
      )
        throw new Error(
          "Choose an existing non-subtask work-item type in this software space.",
        );
      if (
        !(await this.jira.linkTypes()).some(
          (type) => type.id === settings.linkTypeId,
        )
      )
        throw new Error("Choose an existing work-item link type.");
      const previous = await this.db.getSettings(site);
      const records = await this.db.listRecords(site);
      if (
        (records.length || (await this.db.isSampleCreating(site))) &&
        previous &&
        (previous.projectId !== settings.projectId ||
          previous.issueTypeId !== settings.issueTypeId ||
          previous.linkTypeId !== settings.linkTypeId ||
          previous.recordsMode !== settings.recordsMode)
      )
        throw new Error(
          "Reset the existing sample before changing its space, types or record storage mode.",
        );
      // The sample hold is bound to the evidence in between its two Create
      // steps; a change of policy or release status would make it stale.
      if (
        previous &&
        (await this.db.isSampleCreating(site)) &&
        (previous.policy !== settings.policy ||
          previous.releaseStatus !== settings.releaseStatus)
      )
        throw new Error(
          "Finish creating the sample lab before changing the policy or release status.",
        );
      if (previous && previous.projectId !== settings.projectId)
        await this.registerNotebook(site, previous.projectId, null, null);
      const anchor = notebookAnchor(records);
      await this.registerNotebook(site, settings.projectId, null, anchor);
      await this.jira.invalidateNotebook(anchor);
      await this.db.saveSettings(site, settings);
      await this.publishNotebook(site, settings);
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  async createSample(
    site: string,
    requested?: Sample,
    request?: { operation: string } | { projectId: string; repair?: boolean },
  ): Promise<
    | { done: false; message: string; operation: string }
    | { done: true; message: string; failureIssueKey?: string }
  > {
    const owner = randomUUID();
    const cooldownLease = "sample-create-rate-limit";
    if (!(await this.db.acquireLease(site, "sample", owner, 300)))
      throw new Error(
        "Sample setup is already running. Retry after it finishes.",
      );
    try {
      const settings = await this.settings(site);
      if (await this.db.isResetting(site))
        throw new Error("Finish the sample reset before creating it again.");
      const activeOperation = await this.db.getSampleOperation(site);
      if (
        request &&
        "operation" in request &&
        request.operation !== activeOperation
      )
        throw new Error(
          "This sample setup is no longer active. Reload to check the current sample.",
        );
      if (
        request &&
        "projectId" in request &&
        request.projectId !== settings.projectId
      )
        throw new Error(
          "The saved software space changed. Reload before creating the sample lab.",
        );
      const cooldown = await this.db.leaseSecondsRemaining(site, cooldownLease);
      if (cooldown > 0)
        throw new Error(
          `Jira's rate limit is still active. Retry Create sample lab in ${cooldown} seconds.`,
        );
      const existing = await this.db.listRecords(site);
      const savedChoice = await this.db.getSampleChoice(site);
      if (savedChoice && !Object.hasOwn(SAMPLES, savedChoice))
        throw new Error(
          "The saved sample is unavailable. Reset the sample lab before choosing another.",
        );
      const savedSample = savedChoice
        ? SAMPLES[savedChoice as SampleId]
        : sampleOf(existing, this.sample);
      if (
        request &&
        "repair" in request &&
        request.repair &&
        (!existing.length || requested !== savedSample)
      )
        throw new Error("This saved sample is no longer available to repair.");
      const sample = requested ?? savedSample;
      const sampleId = Object.entries(SAMPLES).find(
        ([, value]) => value.failureId === sample.failureId,
      )?.[0];
      if (!sampleId) throw new Error("Choose a registered sample lab.");
      if (
        sampleId === "thermal" &&
        this.sample !== SAMPLES.thermal &&
        !this.optional.includes("thermal")
      )
        throw new Error(
          "This sample is no longer available for Create. Use Reset sample lab to choose an available sample.",
        );
      if (
        ((activeOperation || existing.length) &&
          savedSample.failureId !== sample.failureId) ||
        this.holdsAnotherSample(existing, sample)
      ) {
        await this.recoverLostCreates(site, settings, existing);
        throw new Error(
          "The notebook holds records of another sample. Reset sample lab, then create it again.",
        );
      }
      const operationId = activeOperation ?? owner;
      if (this.remoteRegister && !activeOperation && !existing.length) {
        const prior = (await this.db.pendingNotebookSync(site)).find(
          (entry) => entry.projectId === settings.projectId,
        );
        // A pre-upgrade Reset left an anchorless null when it finished offline.
        // Retain that intent before Create can replace it with a new pin.
        if (prior?.revision === null && prior.anchorIssueId === null && !notebookReset(prior.generation))
          await this.db.queueNotebookSync(site, settings.projectId, null, null, true);
      }
      if (!activeOperation)
        await this.db.setSampleChoice(site, sampleId, operationId);
      const records = sampleRecords(sample).map(
        (record) =>
          existing.find((entry) => identity(entry.record) === identity(record))
            ?.record ?? record,
      );
      const anchor = notebookAnchor(existing);
      const registration = (await this.db.pendingNotebookSync(site, true)).find(
        (entry) => entry.projectId === settings.projectId,
      );
      const currentExport = registration?.revision
        ? notebookExport({
            settings,
            records: existing,
            measurements: await this.db.listMeasurements(site),
            checks: await this.db.listChecks(site),
            savedOnsets: await this.notebookOnsets(site, existing),
          }).index.revision
        : undefined;
      if (
        !registration ||
        registration.revision === null ||
        registration.revision !== currentExport
      ) {
        if (
          registration?.anchorIssueId &&
          registration.anchorIssueId !== anchor
        )
          await this.jira.invalidateNotebook(registration.anchorIssueId);
        await this.jira.invalidateNotebook(anchor);
        if (
          registration?.revision ||
          (!registration &&
            existing.length &&
            !activeOperation)
        )
          await this.registerNotebook(site, settings.projectId, null, anchor);
        else if (!registration && this.remoteRegister)
          await this.db.queueNotebookSync(
            site,
            settings.projectId,
            null,
            anchor,
          );
      }
      const next = records.find(
        (record) =>
          !existing.some(
            (entry) =>
              identity(entry.record) === identity(record) &&
              entry.ready &&
              (record.kind !== "instrument" || entry.issueId),
          ),
      );
      if (next) {
        const previous = existing.find(
          (entry) => identity(entry.record) === identity(next),
        );
        const mirror =
          settings.recordsMode === "jira" ||
          next.kind === "lot" ||
          next.kind === "instrument" ||
          (next.kind === "calibration" && next.data.result === "fail");
        let issueId = previous?.issueId;
        let issueKey = previous?.issueKey;
        if (previous && pendingMirror(previous, settings)) {
          const recovered = await this.failureMirror(
            site,
            settings,
            previous,
            previous.record,
          );
          issueId = recovered.issueId;
          issueKey = recovered.issueKey;
        }
        if (mirror && !issueId) {
          const found = await this.findSampleItem(settings, next);
          if (found) {
            issueId = found.id;
            issueKey = found.key;
          } else {
            if (previous && !previous.ready)
              throw new Error(
                "A previous work-item create has an unknown outcome. Wait for Jira search to index it and retry Create sample lab before resetting.",
              );
            try {
              await this.db.putRecord(site, next);
            } catch (error: unknown) {
              const claim = (await this.db.listRecords(site)).find(
                (entry) => identity(entry.record) === identity(next),
              );
              if (
                claim &&
                !claim.ready &&
                !claim.issueId &&
                canonical(claim.record) === canonical(next)
              ) {
                if (previous)
                  await this.db.putRecord(
                    site,
                    previous.record,
                    previous.issueId,
                    previous.issueKey,
                    previous.ready,
                  );
                else await this.db.deleteRecord(site, next.kind, next.data.id);
              }
              throw error;
            }
            let created: { id: string; key: string };
            try {
              created = await this.jira.create(
                settings.projectId,
                settings.issueTypeId,
                next,
                identityLabel(next),
              );
            } catch (error: unknown) {
              if (
                error instanceof JiraError &&
                [400, 401, 403, 422, 429].includes(error.status)
              ) {
                if (previous)
                  await this.db.putRecord(
                    site,
                    previous.record,
                    previous.issueId,
                    previous.issueKey,
                    previous.ready,
                  );
                else await this.db.deleteRecord(site, next.kind, next.data.id);
              }
              throw error;
            }
            issueId = created.id;
            issueKey = created.key;
          }
          await this.db.putRecord(site, next, issueId, issueKey);
        }
        if (issueId && settings.recordsMode === "jira") {
          const issue = await this.jira.issue(issueId);
          for (const target of targets(next)) {
            const mapped = existing.find(
              (entry) =>
                entry.record.kind === "instrument" &&
                entry.record.data.id === target,
            );
            if (!mapped?.issueId)
              throw new Error(
                `Create the instrument ${target} before its calibration or lot.`,
              );
            await this.jira.link(issue, mapped.issueId, settings.linkTypeId);
          }
        }
        await this.db.putRecord(
          site,
          previous?.record ?? next,
          issueId,
          issueKey,
          true,
        );
        return {
          done: false,
          message: `Created ${next.kind} ${next.data.id}.`,
          operation: operationId,
        };
      }
      const lab = sample.lab();
      for (const instrumentId of new Set(
        sample.events.map((event) => event.instrumentId),
      )) {
        const standard = existing.find(
          (entry) =>
            entry.record.kind === "instrument" &&
            entry.record.data.id === instrumentId,
        );
        if (!standard?.issueId)
          throw new Error(
            "The event standard has no work item. Retry sample setup.",
          );
        const event = await this.jira.seedEvents(
          standard.issueId,
          settings.projectId,
          settings.issueTypeId,
          settings.linkTypeId,
          sample.events.filter((event) => event.instrumentId === instrumentId),
          this.eventStore(site),
        );
        if (event)
          return {
            done: false,
            message: `Linked dated sample event: ${event.summary}.`,
            operation: operationId,
          };
      }
      const stored = new Set(
        (await this.db.listMeasurements(site)).map((row) => row.id),
      );
      await this.db.putMeasurements(
        site,
        lab.measurements
          .filter((row) => !stored.has(row.id))
          .map((row) => {
            const lot = existing.find(
              (entry) =>
                entry.record.kind === "lot" && entry.record.data.id === row.lot,
            );
            if (!lot?.issueId)
              throw new Error(`Lot ${row.lot} has no work item.`);
            return { lotIssueId: lot.issueId, row };
          }),
      );
      const checks = new Set(
        (await this.db.listChecks(site)).map((row) => row.id),
      );
      await this.db.putChecks(
        site,
        (lab.checks ?? []).filter((row) => !checks.has(row.id)),
      );
      const failure = existing.find(
        (entry) => entry.record.data.id === sample.failureId,
      );
      // The sample lot hold belongs to sample creation alone: a judge who works
      // alone is then the genuine second person. Imported data never reaches
      // it. Two steps (bind it to the evidence; write it to Jira) so that no
      // Create step grows past the others.
      const fixtureLot = existing.find(
        (entry) =>
          entry.record.kind === "lot" &&
          entry.record.data.id === FIXTURE_HOLD_LOT,
      );
      const store = this.containmentStore();
      if (store && failure?.issueId && failure.issueKey && fixtureLot?.issueId) {
        const saved = await store.getContainment(site, fixtureLot.issueId);
        const deps = { db: store, jira: this.jira };
        const hold = saved?.hold;
        const unfinishedFixture = hold?.by === FIXTURE_HOLDER && !hold.ready;
        const upgradeReason = unfinishedFixture
          ? calculationUpgradeReason(hold)
          : "";
        if (!hold || upgradeReason) {
          if (
            await startFixtureHold(
              store,
              site,
              this.panelSnapshot(await this.readSnapshot(site), failure.issueId),
              failure.issueId,
              sample.failureId,
            )
          )
            return {
              done: false,
              message: `Bound the sample hold on lot ${FIXTURE_HOLD_LOT} to the current look-back.`,
              operation: operationId,
            };
        }
        if (saved && unfinishedFixture) {
          if (
            upgradeReason ||
            !(await finishFixtureHold(
              deps,
              site,
              saved,
              failure.issueKey,
              settings.projectId,
            ))
          )
            throw new Error(
              `${upgradeReason}Open the source Look-back and use Repair hold on lot ${FIXTURE_HOLD_LOT}, then resume sample setup.`,
            );
          return {
            done: false,
            message: `Placed the hold on lot ${FIXTURE_HOLD_LOT} as the fictional sample technician, so you can approve it.`,
            operation: operationId,
          };
        }
      }
      // The sample ticket that dates the onset is proposed by the same
      // fictional technician; the judge approves it as the second person.
      // One Jira read: the ticket the event ledger recorded for the event.
      const onsetEvent = sample.events.find((entry) => entry.kind === "asset tag");
      const eventStandard = existing.find(
        (entry) =>
          entry.record.kind === "instrument" &&
          entry.record.data.id === onsetEvent?.instrumentId,
      );
      if (store && failure?.issueId && onsetEvent && eventStandard?.issueId) {
        const saved = await store.getContainment(
          site,
          onsetKey(sample.failureId),
        );
        const ledger = saved?.onset
          ? undefined
          : ((await this.eventStore(site).get(eventStandard.issueId)) as
              | { events?: { event?: { id?: string }; issueId?: string }[] }
              | undefined);
        const ticketId = ledger?.events?.find(
          (entry) => entry.event?.id === onsetEvent.id,
        )?.issueId;
        const ticket = ticketId ? await this.jira.issue(ticketId) : undefined;
        const at = (ticket?.properties?.["asfound-event"] as { at?: unknown })
          ?.at;
        if (
          ticket &&
          ticket.id === ticketId &&
          ticket.fields.project.id === settings.projectId &&
          at === onsetEvent.at &&
          typeof ticket.fields.summary === "string" &&
          (await placeFixtureOnsetProposal(store, site, sample.failureId, {
            date: onsetEvent.at,
            issueId: ticket.id,
            issueKey: ticket.key,
            summary: ticket.fields.summary,
          }))
        )
          return {
            done: false,
            message: `Proposed the dated sample ticket ${ticket.key} as the onset, as the fictional sample technician, so you can approve it.`,
            operation: operationId,
          };
      }
      await this.publishNotebook(site, settings, undefined, true);
      await this.db.finishSampleCreation(site);
      return {
        done: true,
        message: `${records.length} records and ${lab.measurements.length} measurements ready. The failed calibration is ready for look-back.`,
        failureIssueKey: failure?.issueKey,
      };
    } catch (error: unknown) {
      if (
        error instanceof JiraError &&
        error.retryAfterSeconds !== undefined &&
        error.retryAfterSeconds > 0
      ) {
        // UNIX_TIMESTAMP() truncates to seconds. Round the lease up so that
        // it cannot expire before the end of Jira's promised backoff.
        await this.db.acquireLease(
          site,
          cooldownLease,
          owner,
          error.retryAfterSeconds + 1,
        );
      }
      throw error;
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  async resetSample(
    site: string,
    request?: { generation: string } | { operation: string },
    verify?: (settings: SiteSettings, records: MappedRecord[]) => Promise<boolean>,
  ): Promise<
    | { done: false; message: string; operation: string }
    | { done: true; message: string }
  > {
    const owner = randomUUID();
    if (!(await this.db.acquireLease(site, "sample", owner, 300)))
      throw new Error("Sample setup or reset is already running.");
    try {
      const settings = await this.settings(site);
      let existing = await this.db.listRecords(site);
      const missingMapping = await verify?.(settings, existing);
      const [resetting, generation] = await Promise.all([
        this.db.isResetting(site),
        this.db.getSampleOperation(site, true),
      ]);
      if (request && "operation" in request) {
        if (!resetting || request.operation !== generation)
          throw new Error(
            "This sample reset is no longer active. Reload to check the current sample.",
          );
      } else if (
        request &&
        ((resetting && generation) ||
          (!resetting && !generation && !existing.length) ||
          request.generation !== (generation ?? legacyResetGeneration(existing)))
      ) {
        throw new Error(
          "The sample lab changed. Reload and confirm Reset for the current sample lab.",
        );
      }
      const operation = (resetting && generation) || owner;
      const expected = sampleIdentities();
      if (existing.some((entry) => !expected.has(identity(entry.record))))
        throw new Error(
          "Reset stopped: the notebook contains records outside the app's samples.",
        );
      if (existing.some((entry) => !entry.issueId && !entry.ready)) {
        const recover = missingMapping || [this.sample, ...this.optional.map((id) => SAMPLES[id])].every(
          (sample) => this.holdsAnotherSample(existing, sample),
        );
        if (recover)
          existing = await this.recoverLostCreates(site, settings, existing,
            verify && (async (entry) => { await verify(settings, [entry]); }),
          );
        if (existing.some((entry) => !entry.issueId && !entry.ready))
          throw new Error(
            recover
              ? "Reset stopped: a work-item create has an unknown outcome. Wait for Jira search to index it, then retry Reset sample lab."
              : "Reset stopped: a work-item create has an unknown outcome. Retry Create sample lab to recover its issue id before resetting.",
          );
      }
      const anchor = notebookAnchor(existing);
      if (this.remoteRegister) {
        const cancellation = await this.db.queueNotebookSync(
          site, settings.projectId, null, null, true,
        );
        await this.attemptNotebookSync(site, cancellation);
      }
      await this.jira.invalidateNotebook(anchor);
      if (!resetting || !generation)
        await this.db.setResetting(site, true, operation);
      const next = existing.at(-1);
      if (next) {
        if (next.issueId) {
          if (next.record.kind === "instrument")
            await this.jira.removeEvents(
              next.issueId,
              settings.projectId,
              this.eventStore(site),
            );
          await this.jira.removeSample(next.issueId, next.record);
          await this.db.deleteEvidence(site, next.issueId);
        }
        await this.db.deleteRecord(site, next.record.kind, next.record.data.id);
        return {
          done: false,
          message: `Reset ${next.record.kind} ${next.record.data.id}.`,
          operation,
        };
      }
      await this.db.reset(site);
      return { done: true, message: "Sample lab reset. Settings retained." };
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  /** The notebook holds records of a registered sample other than `sample`. */
  private holdsAnotherSample(
    existing: MappedRecord[],
    sample: Sample,
  ): boolean {
    const known = sampleIdentities();
    return outside(existing, sample).some((entry) =>
      known.has(identity(entry.record)),
    );
  }

  /** The sample work item carrying this record's identity label, if Jira search finds it. */
  private async findSampleItem(settings: SiteSettings, record: LabRecord) {
    const found = await this.jira.findSample(
      settings.projectId,
      identityLabel(record),
    );
    if (
      found &&
      (identity(parseRecord(found.properties?.asfound)) !== identity(record) ||
        found.fields.project.id !== settings.projectId ||
        !found.fields.labels.includes(SAMPLE_LABEL))
    )
      throw new Error(
        "A sample identity is already used by another work item. Resolve it before retrying setup.",
      );
    return found;
  }

  /**
   * Recover a lost create by its identity label. Search can be stale, so keep
   * the pending record until the issue can be identified.
   */
  private async recoverLostCreates(
    site: string,
    settings: SiteSettings,
    existing: MappedRecord[],
    verify?: (entry: MappedRecord) => Promise<void>,
  ): Promise<MappedRecord[]> {
    const recovered: MappedRecord[] = [];
    for (const entry of existing) {
      if (entry.issueId || entry.ready) {
        recovered.push(entry);
        continue;
      }
      const found = await this.findSampleItem(settings, entry.record);
      if (found) {
        const mapped = { ...entry, issueId: found.id, issueKey: found.key };
        await verify?.(mapped);
        await this.db.putRecord(site, entry.record, found.id, found.key);
        recovered.push(mapped);
      } else recovered.push(entry);
    }
    return recovered;
  }

  private async notebookOnsets(
    site: string,
    records: MappedRecord[],
  ): Promise<NotebookSavedOnsets> {
    const store = this.containmentStore();
    if (!store) return [];
    const onsets: NotebookSavedOnsets = [];
    for (const { record, issueId } of records) {
      if (record.kind !== "calibration" || !issueId) continue;
      const calibrationId = record.data.id;
      const onset = (await store.getContainment(site, onsetKey(calibrationId)))
        ?.onset?.applied;
      if (onset) onsets.push({ calibrationId, onset });
    }
    return onsets;
  }

  private async onsetNotebookData(site: string, { settings, records }: LabSnapshot) {
    const [measurements, checks, savedOnsets] = await Promise.all([
      this.db.listMeasurements(site),
      this.db.listChecks(site),
      this.notebookOnsets(site, records),
    ]);
    return { settings, records, measurements, checks, savedOnsets };
  }

  /** The caller holds the lab lease for the whole approval and publication. */
  async invalidateOnsetNotebookUnderLease(
    site: string,
    snapshot: LabSnapshot,
    proposed: NotebookSavedOnsets[number],
  ) {
    const anchor = notebookAnchor(snapshot.records);
    if (!anchor) throw new Error("The notebook has no calibration to publish.");
    if (snapshot.guardBandRepairs?.length) throw new Error(GUARD_BAND_REPAIR);
    const data = await this.onsetNotebookData(site, snapshot);
    notebookExport({
      ...data,
      savedOnsets: [...data.savedOnsets.filter(({ calibrationId }) => calibrationId !== proposed.calibrationId), proposed],
    });
    await this.jira.invalidateNotebook(anchor);
    if (this.remoteRegister)
      await this.db.queueNotebookSync(site, snapshot.settings.projectId, null, anchor);
  }

  async publishOnsetNotebookUnderLease(
    site: string,
    snapshot: LabSnapshot,
    progress?: NotebookPublication | null,
  ) {
    const { settings, records, guardBandRepairs } = snapshot;
    const anchor = notebookAnchor(records);
    if (!anchor) throw new Error("The notebook has no calibration to publish.");
    if (guardBandRepairs?.length) {
      if (this.remoteRegister)
        await this.db.queueNotebookSync(site, settings.projectId, null, anchor);
      throw new Error(GUARD_BAND_REPAIR);
    }
    let revision: string | undefined;
    const next = await this.jira.publishNotebook(
      anchor, await this.onsetNotebookData(site, snapshot),
      async (value) => { revision = value; }, progress,
    );
    if (revision && this.remoteRegister)
      await this.db.queueNotebookSync(site, settings.projectId, revision, anchor);
    return next;
  }

  private async publishNotebook(
    site: string,
    settings: SiteSettings,
    snapshot?: { records: MappedRecord[]; revision?: string },
    completingSample = false,
  ): Promise<void> {
    if (!completingSample && (await this.db.isSampleCreating(site))) return;
    const [records, measurements, checks] = await Promise.all([
      snapshot ? Promise.resolve(snapshot.records) : this.db.listRecords(site),
      this.db.listMeasurements(site),
      this.db.listChecks(site),
    ]);
    const held = sampleOf(records, this.sample);
    const sample = held.lab();
    if (
      records.some(
        ({ record }) =>
          record.kind === "lot" &&
          record.data.specifications.some(invalidGuardBand),
      ) || measurements.some(invalidGuardBand)
    )
      return;
    if (
      records.some((entry) => !entry.ready) ||
      sampleRecords(held).some(
        (expected) =>
          !records.some(
            (entry) => identity(entry.record) === identity(expected),
          ),
      ) ||
      sample.measurements.some(
        (expected) => !measurements.some((row) => row.id === expected.id),
      ) ||
      sample.checks?.some(
        (expected) => !checks.some((row) => row.id === expected.id),
      )
    )
      return;
    const anchor = notebookAnchor(records);
    const savedOnsets = await this.notebookOnsets(site, records);
    await this.jira.publishNotebook(
      anchor,
      {
        settings,
        records,
        measurements,
        checks,
        savedOnsets,
      },
      async (revision) => {
        const desired = completingSample
          ? (await this.db.pendingNotebookSync(site, true)).find(
              (entry) =>
                entry.projectId === settings.projectId &&
                entry.revision === revision &&
                entry.anchorIssueId === anchor,
            )
          : undefined;
        if (!desired)
          await this.registerNotebook(
            site,
            settings.projectId,
            revision,
            anchor,
            savedOnsets,
          );
        else if (
          (await this.db.pendingNotebookSync(site)).some(
            (entry) => entry.generation === desired.generation,
          )
        )
          await this.attemptNotebookSync(site, desired, savedOnsets);
        if (snapshot?.revision !== undefined) {
          let current: LabSnapshot;
          try {
            current = await this.readSnapshot(site);
          } catch (cause: unknown) {
            throw new NotebookConflictError(
              "The lab changed or could not be rechecked. Reload before saving your edit.",
              { cause },
            );
          }
          if (current.revision !== snapshot.revision)
            throw new NotebookConflictError(
              "The lab changed. Reload before saving your edit.",
            );
        }
      },
    );
  }

  private async notebook(
    site: string,
    settings: SiteSettings,
    allowPendingMirrors = false,
    issues?: ReadonlyMap<string, JiraIssue>,
    readIssue: (id: string) => Promise<JiraIssue> = (id) => this.jira.issue(id),
    allowEmpty = false,
  ) {
    const mappings = await this.db.listRecords(site);
    if (allowEmpty && !mappings.length && !(await this.db.isSampleCreating(site))) {
      const lab: Lab = {
        instruments: [],
        calibrations: [],
        measurements: [],
        checks: [],
      };
      return { lab, records: [], failures: [] };
    }
    if (
      !mappings.length ||
      mappings.some(
        (entry) =>
          !entry.ready &&
          !(allowPendingMirrors && pendingMirror(entry, settings)),
      )
    )
      throw new Error(
        "Finish creating the sample lab before running a look-back.",
      );
    const items = await Promise.all(
      mappings.map(async (entry) => {
        if (settings.recordsMode === "forge-storage") {
          const issue = entry.issueId
            ? (issues?.get(entry.issueId) ?? (await readIssue(entry.issueId)))
            : undefined;
          if (issue && issue.fields.project.id !== settings.projectId)
            throw new Error(
              "A lab record has moved. Repair its mapping before running.",
            );
          return { record: entry.record, issue };
        }
        if (!entry.issueId)
          throw new Error("A lab record has no Jira work item.");
        const issue =
          issues?.get(entry.issueId) ?? (await readIssue(entry.issueId));
        const record = parseRecord(issue.properties?.asfound);
        if (
          issue.fields.project.id !== settings.projectId ||
          identity(record) !== identity(entry.record)
        )
          throw new Error(
            "A lab record has moved or its identity changed. Repair its mapping before running.",
          );
        return { record, issue };
      }),
    );
    if (settings.recordsMode === "jira") {
      for (const { record, issue } of items) {
        for (const target of targets(record)) {
          const parent = items.find(
            (item) =>
              item.record.kind === "instrument" &&
              item.record.data.id === target,
          );
          if (
            !parent?.issue ||
            !issue?.fields.issuelinks.some(
              (link) =>
                link.type.id === settings.linkTypeId &&
                link.outwardIssue?.id === parent.issue!.id,
            )
          )
            throw new Error(
              `Missing issue link from ${record.data.id} to instrument ${target}. Repair the link before running.`,
            );
        }
      }
    }
    const lab: Lab = {
      instruments: [],
      calibrations: [],
      measurements: await this.db.listMeasurements(site),
      checks: await this.db.listChecks(site),
    };
    for (const { record } of items) {
      if (record.kind === "instrument") lab.instruments.push(record.data);
      if (record.kind === "calibration") {
        lab.calibrations.push(record.data);
      }
    }
    for (const row of lab.measurements) {
      const lot = items.find(
        (item) => item.record.kind === "lot" && item.record.data.id === row.lot,
      );
      if (
        !lot ||
        lot.record.kind !== "lot" ||
        !lot.record.data.instrumentIds.includes(row.instrumentId)
      )
        throw new Error(
          `Measurement ${row.id} has no matching lot/instrument record.`,
        );
      const specification = lot.record.data.specifications.find(
        (entry) => entry.instrumentId === row.instrumentId,
      );
      if (
        !specification ||
        specification.lower !== row.lower ||
        specification.upper !== row.upper ||
        specification.U !== row.U ||
        specification.k !== (row.k ?? 2) ||
        (canonical(specification.decisionRule) !== canonical(row.decisionRule) &&
          !(
            specification.decisionRule.kind === "guarded" &&
            row.decisionRule.kind === "guarded" &&
            (invalidGuardBand(specification) || invalidGuardBand(row))
          ))
      )
        throw new Error(
          `Lot ${row.lot} specification conflicts with recorded release evidence. Repair the lot specification or its measurement records before running.`,
        );
      row.customer = lot.record.data.customer;
      row.shipped = lot.record.data.shipped;
    }
    const sample = sampleOf(mappings, this.sample).lab();
    if (
      sample.measurements.some(
        (expected) => !lab.measurements.some((row) => row.id === expected.id),
      ) ||
      sample.checks?.some(
        (expected) => !lab.checks?.some((row) => row.id === expected.id),
      )
    )
      throw new Error(
        "Finish creating the sample measurements and checks before running a look-back.",
      );
    const byId = (a: { id: string }, b: { id: string }) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    const byTime = (
      a: { at: string; id: string },
      b: { at: string; id: string },
    ) => (a.at < b.at ? -1 : a.at > b.at ? 1 : byId(a, b));
    lab.instruments.sort(byId);
    lab.calibrations.sort(byTime);
    lab.measurements.sort(byTime);
    lab.checks?.sort(byTime);
    const failures = items.flatMap(({ record, issue }) =>
      record.kind === "calibration" &&
      issue &&
      (record.data.result === "fail" ||
        issue.fields.status.name.toLowerCase() === "failed")
        ? [{ id: record.data.id, issueId: issue.id, issueKey: issue.key }]
        : [],
    );
    await this.attachSavedOnsets(site, lab, failures);
    return {
      lab,
      records: mappings.map((entry, index) => ({
        ...entry,
        record: items[index].record,
      })),
      failures,
    };
  }

  /**
   * Attach each failed calibration's approved onset to a copy of the
   * calibration. The stored record is never touched, so the onset is part of
   * the evidence (hash and revision) without being written back as lab data.
   */
  private async attachSavedOnsets(
    site: string,
    lab: Lab,
    failures: { id: string }[],
  ): Promise<void> {
    const store = this.containmentStore();
    if (!store) return;
    for (const failure of failures) {
      const applied = (await store.getContainment(site, onsetKey(failure.id)))
        ?.onset?.applied;
      if (!applied) continue;
      const index = lab.calibrations.findIndex(
        (entry) => entry.id === failure.id,
      );
      if (index < 0) continue;
      const saved: SavedOnset = {
        date: applied.date,
        issueId: applied.issueId,
        issueKey: applied.issueKey,
        proposedBy: applied.proposedBy,
        approvedBy: applied.approvedBy,
      };
      lab.calibrations[index] = {
        ...lab.calibrations[index],
        savedOnset: saved,
      } as OnsetCalibration;
    }
  }

  async readSnapshot(
    site: string,
    issues?: ReadonlyMap<string, JiraIssue>,
    readIssue?: (id: string) => Promise<JiraIssue>,
    allowEmpty = false,
  ): Promise<LabSnapshot> {
    if (await this.db.isResetting(site))
      throw new Error("Finish the sample reset before opening the lab.");
    const settings = await this.settings(site);
    const notebook = await this.notebook(
      site,
      settings,
      true,
      issues,
      readIssue,
      allowEmpty,
    );
    // A caller who cannot read the ticket behind a saved onset is refused
    // the lab, so the ticket is not disclosed through it.
    if (readIssue)
      for (const entry of notebook.lab.calibrations) {
        const saved = (entry as OnsetCalibration).savedOnset;
        if (saved) await readIssue(saved.issueId);
      }
    const guardBandRepairs = notebook.records.flatMap(({ record }) =>
      record.kind === "lot"
        ? record.data.specifications.flatMap((specification) =>
            invalidGuardBand(specification) ||
            notebook.lab.measurements.some(
              (row) =>
                row.lot === record.data.id &&
                row.instrumentId === specification.instrumentId &&
                invalidGuardBand(row),
            )
              ? [{
                  lotId: record.data.id,
                  instrumentId: specification.instrumentId,
                }]
              : [],
          )
        : [],
    );
    validateCalibrations(
      guardBandRepairs.length
        ? {
            ...notebook.lab,
            measurements: notebook.lab.measurements.filter(
              (row) => !invalidGuardBand(row),
            ),
          }
        : notebook.lab,
    );
    notebook.records.sort((a, b) =>
      identity(a.record).localeCompare(identity(b.record)),
    );
    notebook.failures.sort((a, b) => a.id.localeCompare(b.id));
    const value = { settings, ...notebook };
    return {
      ...value,
      revision: snapshotRevision(value),
      ...(guardBandRepairs.length ? { guardBandRepairs } : {}),
    };
  }

  async snapshot(
    site: string,
    access?: Pick<EvidenceVisibility, "issues" | "readIssue">,
    allowEmpty = false,
  ): Promise<LabSnapshot> {
    const owner = randomUUID();
    if (!(await this.db.acquireLease(site, "sample", owner, 300)))
      throw new Error(
        "Lab setup or another operation is running; retry shortly.",
      );
    try {
      await this.retryNotebookSync(site);
      return await this.readSnapshot(site, access?.issues, access?.readIssue, allowEmpty);
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  async panel(
    site: string,
    issueId: string,
    access?: EvidenceVisibility,
    cursor?: string,
  ): Promise<PanelView> {
    const snapshot = cursor
      ? await this.readSnapshot(site, access?.issues, access?.readIssue)
      : await this.snapshot(site, access);
    await access?.verifySnapshot(snapshot);
    const view = this.panelSnapshot(snapshot, issueId);
    const lot = snapshot.records.find(
      (entry) => entry.issueId === issueId && entry.record.kind === "lot",
    );
    if (lot?.record.kind === "lot") {
      const lotId = lot.record.data.id;
      const state = await this.db.getContainment?.(site, issueId);
      if (state && (state.lotId !== lotId || state.lotIssueId !== issueId))
        throw new EvidenceUnavailable();
      const issue = access
        ? await access.readIssue(issueId)
        : await this.jira.issue(issueId);
      if (
        issue.id !== issueId ||
        issue.fields.project.id !== snapshot.settings.projectId
      )
        throw new EvidenceUnavailable();
      const hold = state?.hold;
      const sources: LotContext["sources"] = [];
      const sourceReports = new Map<string, LookBackReport>();
      const sourceIssues = new Map<string, JiraIssue>();
      for (const failure of snapshot.failures) {
        const calibration = snapshot.lab.calibrations.find(
          ({ id }) => id === failure.id,
        );
        if (!calibration) continue;
        const report = reportForCalibration(
          snapshot.lab,
          calibration,
          snapshot.settings.policy,
        );
        sourceReports.set(failure.issueId, report);
        const readings = report.results.filter(
          (row) => row.lot === lotId && flagged(row),
        );
        if (!readings.length && hold?.calibrationIssueId !== failure.issueId)
          continue;
        const source = access
          ? await access.readIssue(failure.issueId)
          : await this.jira.issue(failure.issueId);
        if (
          source.id !== failure.issueId ||
          source.fields.project.id !== snapshot.settings.projectId
        )
          throw new EvidenceUnavailable();
        sourceIssues.set(source.id, source);
        sources.push({
          issueId: source.id,
          issueKey: source.key,
          calibrationId: calibration.id,
          readings,
          heldSource: hold?.calibrationIssueId === source.id,
          approvedSource: !!(
            hold?.calibrationIssueId === source.id &&
            hold.ready &&
            hold.signer &&
            hold.by !== hold.signer &&
            hold.hash === report.hash &&
            hold.revision === snapshot.revision
          ),
        });
      }
      if (
        hold &&
        !sources.some((source) => source.issueId === hold.calibrationIssueId)
      ) {
        const source = access
          ? await access.readIssue(hold.calibrationIssueId)
          : await this.jira.issue(hold.calibrationIssueId);
        const record = parseRecord(source.properties?.asfound);
        if (
          source.id !== hold.calibrationIssueId ||
          source.fields.project.id !== snapshot.settings.projectId ||
          record.kind !== "calibration"
        )
          throw new EvidenceUnavailable();
        sources.push({
          issueId: source.id,
          issueKey: source.key,
          calibrationId: record.data.id,
          readings: [],
          heldSource: true,
          approvedSource: false,
        });
      }
      const heldReport = hold && sourceReports.get(hold.calibrationIssueId);
      const holdRenewalAvailable = !!heldReport?.lots.some((lot) => lot.lot === lotId);
      const current =
        !!hold &&
        hold.calculationSemanticsVersion === CALCULATION_SEMANTICS_VERSION &&
        holdRenewalAvailable &&
        hold.revision === snapshot.revision &&
        heldReport?.hash === hold.hash;
      const heldLabel = issue.fields.labels.includes(HELD_LABEL);
      const hasMarker =
        heldLabel ||
        Object.hasOwn(issue.properties ?? {}, "asfound-containment");
      const heldKey = hold && snapshot.records.find(
        (entry) => entry.issueId === hold.calibrationIssueId && entry.record.kind === "calibration",
      )?.issueKey;
      let validLot = false;
      if (hold && issue.properties?.asfound !== undefined) {
        try {
          validLot = matchesLotIssue(issue, snapshot.settings.projectId, lotId);
        } catch {
          // A malformed Jira lot marker cannot support approval.
          validLot = false;
        }
      }
      const marker =
        !!hold &&
        !!heldKey &&
        canonical(issue.properties?.["asfound-containment"]) ===
          canonical(mirror(state!, evidenceLinkOf(heldKey)));
      const fixture =
        !hold ||
        hold.by !== FIXTURE_HOLDER ||
        (lotId === FIXTURE_HOLD_LOT &&
          sourceIssues
            .get(hold.calibrationIssueId)
            ?.fields.labels.includes(SAMPLE_LABEL) === true &&
          matchesFixtureEvidence(
            { ...view, report: heldReport ?? null },
            hold.calibrationIssueId,
          ));
      let approval: LotContext["approval"] = hasMarker ? "repair" : "none";
      if (hold) {
        const secondPerson = hold.signer && hold.signer !== hold.by;
        if (!current) approval = "stale";
        else if (!validLot || !heldLabel || !heldKey || !fixture) approval = "repair";
        else if (!hold.ready && secondPerson)
          approval = hold.signer === access?.actor ? "resume-approval" : "approval-interrupted";
        else if (!hold.ready || !marker) approval = "repair";
        else approval = secondPerson ? "current" : "awaiting";
      }
      if (approval !== "current")
        for (const source of sources) source.approvedSource = false;
      const changes: string[] = [];
      if (hold?.signer) {
        const upgrade = calculationUpgradeReason(hold);
        if (upgrade) changes.push(upgrade.trimEnd());
        if (!heldReport)
          changes.push("The source is no longer a failed calibration.");
        else if (hold.hash !== heldReport.hash)
          changes.push("The saved-policy look-back changed.");
        if (hold.revision !== snapshot.revision)
          changes.push("The notebook records or settings changed.");
        if (hold.ready && hold.reviewedLot && heldReport && hold.hash !== heldReport.hash) {
          const evidence = approvedLotEvidence({ ...view, report: heldReport }, lotId);
          if (hold.reviewedLot.sources === evidence.sources) {
            const reviewed = new Map(hold.reviewedLot.rows.map((row) => [row.id, row]));
            const current = new Map(evidence.rows.map((row) => [row.id, row]));
            for (const { id, requiresReview, fingerprint } of evidence.rows) {
              const prior = reviewed.get(id);
              if (requiresReview && !prior?.requiresReview)
                changes.push(`${id} now requires review.`);
              else if (!requiresReview && prior?.requiresReview)
                changes.push(`${id} no longer requires review under this calibration.`);
              else if (requiresReview && prior?.fingerprint !== fingerprint)
                changes.push(`${id} still requires review and its saved result changed.`);
            }
            for (const row of snapshot.lab.measurements)
              if (row.lot === lotId && reviewed.get(row.id)?.requiresReview && !current.has(row.id))
                changes.push(`${row.id} is now outside this calibration's look-back.`);
          }
        }
      }
      return {
        ...view,
        evidence: [],
        lotContext: {
          lotId,
          status: issue.fields.status.name,
          held: !!hold,
          approval,
          holdRenewalAvailable,
          fictionalHolder: hold?.by === FIXTURE_HOLDER,
          changes,
          sources,
        },
      };
    }
    return {
      ...view,
      ...(await this.storedEvidence(site, issueId, view, access, cursor)),
    };
  }

  /**
   * The Jira-linked and graph-found tickets that could date the onset, read
   * as the caller. A ticket the caller cannot read is skipped without a trace.
   */
  private async onsetScan(
    site: string,
    issueId: string,
    readIssue: (id: string) => Promise<JiraIssue>,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
    graphIssueIds: string[] = [],
    loaded?: LabSnapshot,
    linkedIssueId?: string,
  ): Promise<{
    snapshot: LabSnapshot;
    onsetCandidates: (OnsetCandidate & { issueId: string })[];
    graphSkipped: number;
  }> {
    // A caller that already read and verified the lab under its lease passes
    // it in, so one invocation does not read every lab item again.
    const snapshot = loaded ?? (await this.readSnapshot(site));
    if (!loaded) await verifySnapshot?.(snapshot);
    // Candidates are dated against the unpinned look-back, so the ticket a
    // saved onset came from stays a candidate after it is saved.
    const report = this.panelSnapshot(
      {
        ...snapshot,
        lab: {
          ...snapshot.lab,
          calibrations: snapshot.lab.calibrations.map((entry) => {
            const { savedOnset: _saved, ...rest } = entry as OnsetCalibration;
            return rest;
          }),
        },
      },
      issueId,
    ).report;
    if (!report)
      throw new Error("Open a failed Calibration to investigate it.");
    const standard = snapshot.records.find(
      (entry) =>
        entry.record.kind === "instrument" &&
        entry.record.data.id === report.failure.instrumentId,
    );
    const onsetCandidates: (OnsetCandidate & { issueId: string })[] = [];
    let graphSkipped = 0;
    if (standard?.issueId) {
      const root = await readIssue(standard.issueId);
      if (
        root.id !== standard.issueId ||
        root.fields.project.id !== snapshot.settings.projectId
      )
        throw new Error(
          "The standard moved outside the configured software space.",
        );
      const links = [
        ...new Set(
          root.fields.issuelinks.flatMap((link) => {
            const id = link.outwardIssue?.id ?? link.inwardIssue?.id;
            return id && !snapshot.records.some((entry) => entry.issueId === id)
              ? [id]
              : [];
          }),
        ),
      ];
      if (links.length > 200)
        throw new Error(
          "The standard has too many context links. Narrow its linked context before investigating.",
        );
      const from = report.exposures.find(
        (entry) => entry.path.length === 1,
      )?.from;
      const graphNew = graphIssueIds.filter(
        (id) =>
          !links.includes(id) &&
          !snapshot.records.some((entry) => entry.issueId === id),
      );
      const graphOnly = graphNew.slice(0, Math.max(0, 200 - links.length));
      graphSkipped = graphNew.length - graphOnly.length;
      const candidates = linkedIssueId === undefined
        ? [...links, ...graphOnly]
        : links.filter((id) => id === linkedIssueId);
      const items = new Map<string, JiraIssue>();
      for (let i = 0; i < candidates.length; i += 10)
        await Promise.all(
          candidates.slice(i, i + 10).map(async (id) => {
            try {
              items.set(id, await readIssue(id));
            } catch (error: unknown) {
              if (
                !(error instanceof EvidenceUnavailable) &&
                !(
                  error instanceof JiraError &&
                  [403, 404].includes(error.status)
                )
              )
                throw error;
              if (graphIssueIds.includes(id)) graphSkipped++;
            }
          }),
        );
      for (const id of candidates) {
        const item = items.get(id);
        if (
          !item ||
          item.id !== id ||
          item.fields.project.id !== snapshot.settings.projectId ||
          item.properties?.asfound !== undefined
        )
          continue;
        const event = item.properties?.["asfound-event"];
        const explicit = event !== undefined;
        const rawDate =
          explicit && event && typeof event === "object" && "at" in event
            ? event.at
            : explicit
              ? undefined
              : item.fields.duedate
                ? `${item.fields.duedate}T00:00:00.000Z`
                : item.fields.created;
        const raw =
          !explicit && !item.fields.duedate && typeof rawDate === "string"
            ? rawDate.replace(/([+-]\d{2})(\d{2})$/, "$1:$2")
            : rawDate;
        let date: string;
        try {
          date = parseWhatIf({ pinnedOnset: raw }).pinnedOnset!;
          if (!date) continue;
        } catch (error: unknown) {
          if (!(error instanceof Error)) throw error;
          continue;
        }
        if (
          (from && Date.parse(date) <= Date.parse(from)) ||
          Date.parse(date) > Date.parse(report.failure.at)
        )
          continue;
        if (
          typeof item.fields.summary !== "string" ||
          item.fields.summary.length > 1000 ||
          !item.fields.summary.trim() ||
          onsetCandidates.some((entry) => entry.issueKey === item.key)
        )
          continue;
        onsetCandidates.push({
          issueId: item.id,
          issueKey: item.key,
          date,
          dateSource: explicit
            ? "asfound-event"
            : item.fields.duedate
              ? "due date"
              : "created",
          summary: item.fields.summary,
          source: links.includes(id) ? "jira-link" : "teamwork-graph",
        });
      }
    }

    return { snapshot, onsetCandidates, graphSkipped };
  }

  /**
   * One Jira-linked candidate by key, as the caller sees it, with the id of
   * its work item. Undefined for a ticket that is hidden, unlinked, undated or
   * absent: the four cases are not told apart.
   */
  async onsetSource(
    site: string,
    issueId: string,
    issueKey: string,
    readIssue: (id: string) => Promise<JiraIssue>,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
    loaded?: LabSnapshot,
    linkedIssueId?: string,
  ): Promise<(OnsetCandidate & { issueId: string }) | undefined> {
    const { onsetCandidates } = await this.onsetScan(
      site,
      issueId,
      readIssue,
      verifySnapshot,
      [],
      loaded,
      linkedIssueId,
    );
    return onsetCandidates.find(
      (entry) => entry.issueKey === issueKey && entry.source === "jira-link",
    );
  }

  async investigationContext(
    site: string,
    issueId: string,
    readIssue: (id: string) => Promise<JiraIssue>,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
    graphIssueIds: string[] = [],
  ): Promise<{
    onsetCandidates: OnsetCandidate[];
    checkProposals: CheckProposalView[];
    graphSkipped?: number;
  }> {
    const { snapshot, onsetCandidates, graphSkipped } = await this.onsetScan(
      site,
      issueId,
      readIssue,
      verifySnapshot,
      graphIssueIds,
    );
    const checkProposals: CheckProposalView[] = [];
    for (const mapped of snapshot.records.filter(
      (entry) => entry.record.kind === "instrument" && entry.issueId,
    )) {
      const item = await readIssue(mapped.issueId!);
      if (
        item.id !== mapped.issueId ||
        item.fields.project.id !== snapshot.settings.projectId
      )
        throw new Error(
          "A proposal item is outside the configured software space.",
        );
      if (!item.fields.labels.includes(CHECK_PROPOSAL_LABEL)) continue;
      const proposal = parseCheckProposal(
        item.properties?.["asfound-check-proposal"],
      );
      if (proposal.instrumentId !== mapped.record.data.id)
        throw new Error(
          "The check proposal identifies a different instrument.",
        );
      const hash = proposalHash(proposal);
      checkProposals.push({
        issueId: item.id,
        issueKey: item.key,
        hash,
        proposal,
        accepted:
          snapshot.lab.checks?.some((check) => check.id === `check-${hash}`) ??
          false,
      });
    }
    return {
      onsetCandidates: onsetCandidates
        .sort(
          (a, b) =>
            a.date.localeCompare(b.date) ||
            a.issueKey.localeCompare(b.issueKey),
        )
        .map(({ issueId: _issueId, ...entry }) => entry),
      checkProposals,
      ...(graphIssueIds.length ? { graphSkipped } : {}),
    };
  }

  async whatIf(
    site: string,
    issueId: string,
    input: unknown,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
  ): Promise<{
    saved: false;
    report: LookBackReport;
    ranking: CheckRanking[];
  }> {
    const options = parseWhatIf(input);
    const snapshot = await this.readSnapshot(site);
    await verifySnapshot?.(snapshot);
    if (snapshot.guardBandRepairs?.length) throw new Error(GUARD_BAND_REPAIR);
    const failure = snapshot.failures.find(
      (entry) => entry.issueId === issueId,
    );
    const original = snapshot.lab.calibrations.find(
      (entry) => entry.id === failure?.id,
    );
    if (!original || snapshot.records.some((entry) => !entry.ready))
      throw new Error(
        "Open a ready failed Calibration to preview its evidence.",
      );
    const calibration = {
      ...original,
      ...(options.error === undefined ? {} : { asFound: options.error }),
    };
    const lab = {
      ...snapshot.lab,
      calibrations: snapshot.lab.calibrations.map((entry) =>
        entry.id === calibration.id ? calibration : entry,
      ),
    };
    const baseline = reportForCalibration(
      lab,
      calibration,
      snapshot.settings.policy,
      options,
    );
    const savedStability = (
      snapshot.lab.checks as AcceptedCheck[] | undefined
    )?.some((check) => check.assessment?.calibrationId === calibration.id);
    const ranking = options.check
      ? rankChecks(
          {
            ...lab,
            calibrations: lab.calibrations.filter(
              (entry) => entry.id !== calibration.id,
            ),
          },
          baseline.failure,
          [options.check],
          snapshot.settings.policy,
          calibration,
          {
            ...options,
            pinnedOnset: baseline.pinnedOnset,
            ...(savedStability && options.checkStability === undefined
              ? { checkStability: "since-calibration" as const }
              : {}),
          },
        )
      : [];
    const report = options.check
      ? reportForCalibration(
          { ...lab, checks: [...(lab.checks ?? []), options.check] },
          calibration,
          snapshot.settings.policy,
          options,
        )
      : baseline;
    assertFiniteEvidence({ report, ranking });
    return { saved: false, report, ranking };
  }

  async acceptCheckProposal(
    site: string,
    issueId: string,
    instrumentIssueId: string,
    revision: string,
    hash: string,
    checkStability: LookBackOptions["checkStability"],
    authorize: (id: string) => Promise<void>,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
  ): Promise<{ report: LookBackReport; revision: string }> {
    const owner = randomUUID();
    if (!(await this.db.acquireLease(site, "sample", owner, 300)))
      throw new Error("Another lab operation is running. Retry shortly.");
    try {
      if (await this.db.isSampleCreating(site))
        throw new Error(
          "Finish creating the sample lab before accepting its proposal.",
        );
      const snapshot = await this.readSnapshot(site);
      await verifySnapshot?.(snapshot);
      const failure = snapshot.failures.find(
        (entry) => entry.issueId === issueId,
      );
      const instrument = snapshot.records.find(
        (entry) =>
          entry.issueId === instrumentIssueId &&
          entry.record.kind === "instrument",
      );
      if (!failure || !instrument)
        throw new Error(
          "Choose a mapped instrument proposal and failed Calibration.",
        );
      await authorize(issueId);
      await authorize(instrumentIssueId);
      const item = await this.jira.issue(instrumentIssueId);
      if (
        item.id !== instrumentIssueId ||
        item.fields.project.id !== snapshot.settings.projectId ||
        !item.fields.labels.includes(CHECK_PROPOSAL_LABEL)
      )
        throw new Error(
          "Reload the current instrument proposal before accepting it.",
        );
      const proposal = parseCheckProposal(
        item.properties?.["asfound-check-proposal"],
      );
      if (
        proposal.instrumentId !== instrument.record.data.id ||
        proposalHash(proposal) !== hash
      )
        throw new Error("The proposal changed. Reload before accepting it.");
      const check: AcceptedCheck = {
        id: `check-${hash}`,
        ...proposal,
        ...(checkStability
          ? { assessment: { calibrationId: failure.id, checkStability } }
          : {}),
      };
      const existing = snapshot.lab.checks?.find(
        (entry) => entry.id === check.id,
      );
      if (existing && canonical(existing) !== canonical(check))
        throw new Error(
          "This reading was accepted with a different assessment choice. Reload its evidence.",
        );
      if (!existing && snapshot.revision !== revision)
        throw new Error(
          "The lab changed. Reload before accepting the proposal.",
        );
      if (!existing)
        snapshot.lab.checks = [...(snapshot.lab.checks ?? []), check].sort(
          (a, b) =>
            a.at < b.at
              ? -1
              : a.at > b.at
                ? 1
                : a.id < b.id
                  ? -1
                  : a.id > b.id
                    ? 1
                    : 0,
        );
      validateLabEdit(snapshot);
      const fresh = await this.persistEdit(
        site,
        snapshot,
        verifySnapshot,
        undefined,
        undefined,
        undefined,
        existing ? [] : [check],
        async () => {
          await authorize(issueId);
          await authorize(instrumentIssueId);
          const current = await this.jira.issue(instrumentIssueId);
          if (
            current.id !== instrumentIssueId ||
            current.fields.project.id !== snapshot.settings.projectId ||
            !current.fields.labels.includes(CHECK_PROPOSAL_LABEL) ||
            proposalHash(
              parseCheckProposal(
                current.properties?.["asfound-check-proposal"],
              ),
            ) !== hash
          )
            throw new Error(
              "The proposal changed. Reload before accepting it.",
            );
        },
      );
      await verifySnapshot?.(fresh);
      const report = await this.runUnderLease(site, issueId, verifySnapshot);
      if (!report)
        throw new Error("The failed Calibration changed. Reload its evidence.");
      const confirmed = await this.readSnapshot(site);
      await verifySnapshot?.(confirmed);
      return { report, revision: confirmed.revision };
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  private async visibleHandoff(
    access: EvidenceVisibility,
    projectId: string,
    issueId: string,
    receipt: string,
    readInput: (hash: string) => Promise<EvidenceText | undefined>,
    controller?: AbortController,
  ) {
    const signal = controller?.signal;
    let proof: { hash: string; source: EvidenceText; accounts: string[] };
    try {
      const payload = await access.jira.evidenceHandoff(
        issueId,
        receipt,
        projectId,
        controller,
      );
      if (
        !payload ||
        payload.issueId !== issueId ||
        payload.revision === "0".repeat(64) ||
        handoffReceipt(payload) !== receipt
      )
        return undefined;
      proof = {
        hash: payload.hash,
        source: evidenceInput(payload.body),
        accounts: evidenceConfirmers(payload.body),
      };
    } catch (error: unknown) {
      if (error instanceof JiraError && error.status === 429) throw error;
      signal?.throwIfAborted();
      // An unreadable or malformed Jira source cannot authorize a stored copy.
      return undefined;
    }
    signal?.throwIfAborted();
    const input = await readInput(proof.hash);
    if (
      !input ||
      proof.source.headline !== input.headline ||
      proof.source.evidence !== input.evidence
    )
      return undefined;
    return {
      input: { hash: proof.hash, receipt, ...input },
      accounts: proof.accounts,
    };
  }

  private async verifiedEvidenceRows(
    site: string,
    issueId: string,
    view: PanelSnapshot,
    access: EvidenceVisibility,
    cursor: string | undefined,
    controller: AbortController,
  ) {
    const { signal } = controller;
    const current = new Map(
      Object.values(view.reports ?? {}).map((report) => [report.hash, report]),
    );
    const runs: LookBackReport[] = [];
    const inputs: EvidenceRendererInput[] = [];
    const visible = new Map(
      [...current.keys()].map((hash) => [hash, new Set<string>()]),
    );
    if (!current.size && !cursor) return { runs, inputs, confirmers: [] };
    let receipts: string[];
    try {
      receipts = await access.jira.evidenceReceipts(issueId);
    } catch (error: unknown) {
      if (error instanceof JiraError && [403, 404].includes(error.status))
        throw new EvidenceUnavailable();
      throw error;
    }
    const version = createHash("sha256")
      .update(canonical([site, issueId, view.revision, receipts]))
      .digest("hex");
    const start = cursor ? Number(cursor.split(".")[0]) : 0;
    if (
      cursor &&
      (cursor !== `${start}.${version}` ||
        start < PANEL_RECEIPTS_PER_PAGE ||
        start >= receipts.length ||
        start % PANEL_RECEIPTS_PER_PAGE !== 0 ||
        !current.size)
    )
      throw new Error("Stored evidence changed. Refresh the panel and retry.");
    const end = Math.min(start + PANEL_RECEIPTS_PER_PAGE, receipts.length);
    for (let offset = start; offset < end; offset += PANEL_RECEIPT_CONCURRENCY) {
      signal.throwIfAborted();
      const proofs = await Promise.all(
        receipts
          .slice(offset, Math.min(end, offset + PANEL_RECEIPT_CONCURRENCY))
          .map((receipt) =>
            this.visibleHandoff(
              access,
              view.settings.projectId,
              issueId,
              receipt,
              async (hash) => current.has(hash)
                ? this.db.getEvidenceInput(site, issueId, hash, receipt)
                : undefined,
              controller,
            ),
          ),
      );
      for (const proof of proofs) {
        if (!proof) continue;
        inputs.push(proof.input);
        for (const id of proof.accounts) visible.get(proof.input.hash)!.add(id);
      }
    }
    signal.throwIfAborted();
    const confirmers = await this.db.listEvidenceConfirmers(site, issueId);
    if (!cursor) {
      const saved = await Promise.all(
        [...current.keys()].map((hash) => this.db.getRun(site, issueId, hash)),
      );
      for (const row of saved)
        if (
          row && current.has(row.report.hash) &&
          canonical(current.get(row.report.hash)) === canonical(row.report)
        )
          runs.push(row.report);
      const pending = new Set(confirmers.flatMap(({ hash, accountId }) => {
        const ids = visible.get(hash);
        return ids && !ids.has(accountId) ? [hash] : [];
      }));
      if (pending.size) {
        const [claims, legacy] = await Promise.all([
          this.db.listEvidenceClaims(site, issueId),
          this.db.listRunComments(site, issueId),
        ]);
        for (const hash of pending) {
          const commentId = [...claims, ...legacy].find(
            (entry) => entry.hash === hash && entry.commentId,
          )?.commentId;
          if (!commentId) continue;
          signal.throwIfAborted();
          try {
            const body = await access.jira.evidenceComment(issueId, commentId);
            if (evidenceHash(body) === hash)
              for (const id of evidenceConfirmers(body)) visible.get(hash)!.add(id);
          } catch (error: unknown) {
            if (error instanceof JiraError && error.status === 429) throw error;
            // Restricted and absent comments grant no access to SQL identities.
          }
        }
      }
    }
    return {
      runs,
      inputs,
      confirmers: confirmers.filter(({ hash, accountId }) =>
        visible.get(hash)?.has(accountId),
      ),
      ...(end < receipts.length ? { evidenceCursor: `${end}.${version}` } : {}),
    };
  }

  private async storedEvidence(
    site: string,
    issueId: string,
    view: PanelSnapshot,
    access?: EvidenceVisibility,
    cursor?: string,
  ): Promise<EvidencePage> {
    const currentHash = view.report?.hash;
    let rows: Awaited<ReturnType<LabService["verifiedEvidenceRows"]>>;
    if (access) {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        rows = await Promise.race([
          this.verifiedEvidenceRows(
            site, issueId, view, access, cursor, controller,
          ),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              const error = new Error("Stored evidence took too long to verify. Refresh the panel and retry.");
              controller.abort(error);
              reject(error);
            }, PANEL_EVIDENCE_TIMEOUT_MS);
          }),
        ]);
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
    } else {
      const [runs, inputs, confirmers] = await Promise.all([
        this.db.listRuns(site, issueId),
        this.db.listEvidenceInputs(site, issueId),
        this.db.listEvidenceConfirmers(site, issueId),
      ]);
      rows = { runs, inputs, confirmers };
    }
    const { runs, inputs, confirmers, evidenceCursor } = rows;
    const hashes = [
      ...new Set([
        ...runs.map((report) => report.hash),
        ...inputs.map((input) => input.hash),
        ...confirmers.map((entry) => entry.hash),
      ]),
    ].sort();
    const computed = runs.map((report) => ({
      hash: report.hash,
      text: summary(report),
    }));
    const texts = [
      ...computed.map(({ hash, text }) => ({
        hash,
        headline: "",
        evidence: text,
      })),
      ...inputs,
    ];
    const sizes = texts.map(
      ({ headline, evidence }) =>
        serializedBytes(headline) + serializedBytes(evidence),
    );
    // The current run's computed evidence comes first, whole if it fits; every
    // other text shares the rest, so smaller ones stay complete and larger ones
    // get equal prefixes.
    const first = computed.findIndex((entry) => entry.hash === currentHash);
    const allowances: number[] = [];
    let remaining = PANEL_EVIDENCE_BYTES;
    if (first >= 0) {
      allowances[first] = Math.min(sizes[first], remaining);
      remaining -= allowances[first];
    }
    const rest = sizes
      .map((_, i) => i)
      .filter((i) => i !== first)
      .sort((a, b) => sizes[a] - sizes[b]);
    let left = rest.length;
    for (const index of rest) {
      allowances[index] = Math.min(sizes[index], Math.floor(remaining / left));
      remaining -= allowances[index];
      left--;
    }
    const characters = (text: string) => [...text].length;
    const shown = texts.map(({ headline, evidence }, index) => {
      if (allowances[index] === sizes[index]) return undefined;
      const title = prefixWithin(headline, allowances[index]);
      return {
        headline: title,
        evidence: prefixWithin(
          evidence,
          allowances[index] - serializedBytes(title),
        ),
      };
    });
    const evidence = hashes.map((hash) => {
      const run = computed.findIndex((entry) => entry.hash === hash);
      const cut = shown[run];
      return {
        hash,
        ...(run < 0
          ? {}
          : cut
            ? {
                computed: cut.evidence,
                computedShortened: {
                  characters: characters(computed[run].text),
                },
              }
            : { computed: computed[run].text }),
        inputs: inputs.flatMap(
          ({ hash: inputHash, receipt, headline, evidence }, i) => {
            if (inputHash !== hash) return [];
            const part = shown[computed.length + i];
            if (!part) return [{ headline, evidence }];
            return [
              {
                ...part,
                shortened: {
                  receipt,
                  characters: characters(evidence),
                  ...(part.headline === headline
                    ? {}
                    : { headlineCharacters: characters(headline) }),
                },
              },
            ];
          },
        ),
        confirmers: confirmers
          .filter((entry) => entry.hash === hash)
          .map((entry) => entry.accountId),
      };
    });
    return { evidence, ...(evidenceCursor ? { evidenceCursor } : {}) };
  }

  private async currentEvidence(
    site: string,
    issueId: string,
    hash: string,
    access: EvidenceVisibility,
  ) {
    const snapshot = await this.readSnapshot(
      site,
      access.issues,
      access.readIssue,
    );
    await access.verifySnapshot(snapshot);
    const { reports } = this.panelSnapshot(snapshot, issueId);
    const report =
      reports && Object.values(reports).find((run) => run.hash === hash);
    if (!report) throw new EvidenceUnavailable();
    return { report, projectId: snapshot.settings.projectId };
  }

  async storedInput(
    site: string,
    issueId: string,
    hash: string,
    receipt: string,
    access?: EvidenceVisibility,
  ): Promise<EvidenceText> {
    const current =
      access && (await this.currentEvidence(site, issueId, hash, access));
    const input = await this.db.getEvidenceInput(site, issueId, hash, receipt);
    if (
      access &&
      (!input ||
        !(await this.visibleHandoff(access, current!.projectId, issueId, receipt,
          async (sourceHash) => sourceHash === hash ? input : undefined,
        )))
    )
      throw new EvidenceUnavailable();
    if (!input)
      throw new Error(
        "This stored evidence is no longer available. Refresh the panel.",
      );
    return input;
  }

  async storedComputed(
    site: string,
    issueId: string,
    hash: string,
    access?: EvidenceVisibility,
  ): Promise<string> {
    const current =
      access && (await this.currentEvidence(site, issueId, hash, access));
    const run = await this.db.getRun(site, issueId, hash);
    if (
      current &&
      (!run || canonical(current.report) !== canonical(run.report))
    )
      throw new EvidenceUnavailable();
    if (!run)
      throw new Error(
        "This stored evidence is no longer available. Refresh the panel.",
      );
    return summary(run.report);
  }

  async panelUnderLease(site: string, issueId: string): Promise<PanelSnapshot> {
    return this.panelSnapshot(await this.readSnapshot(site), issueId);
  }

  private panelSnapshot(snapshot: LabSnapshot, issueId: string): PanelSnapshot {
    if (snapshot.guardBandRepairs?.length) throw new Error(GUARD_BAND_REPAIR);
    if (snapshot.records.some((entry) => !entry.ready))
      throw new Error(
        "Finish saving the pending failed calibration on the Lab page before opening its look-back.",
      );
    const failure = snapshot.failures.find(
      (entry) => entry.issueId === issueId,
    );
    const calibration = failure
      ? snapshot.lab.calibrations.find((entry) => entry.id === failure.id)
      : undefined;
    const reports = calibration
      ? (Object.fromEntries(
          (["step", "linear", "bounded"] as Model[]).map((policy) => [
            policy,
            reportForCalibration(snapshot.lab, calibration, policy),
          ]),
        ) as Record<Model, LookBackReport>)
      : null;
    return {
      ...snapshot,
      report: reports?.[snapshot.settings.policy] ?? null,
      reports,
      lots: snapshot.records.flatMap((entry) =>
        entry.record.kind === "lot"
          ? [
              {
                id: entry.record.data.id,
                issueId: entry.issueId,
                issueKey: entry.issueKey,
              },
            ]
          : [],
      ),
    };
  }

  private async failureMirror(
    site: string,
    settings: SiteSettings,
    previous: MappedRecord,
    record: LabRecord,
    authorize?: (issueId: string) => Promise<void>,
  ): Promise<MappedRecord> {
    const found = await this.jira.findSample(
      settings.projectId,
      identityLabel(record),
    );
    let issueId = found?.id;
    let issueKey = found?.key;
    if (!found) {
      if (pendingMirror(previous, settings))
        throw new Error(
          "A previous work-item create has an unknown outcome. Wait for Jira search to index it and save this pending calibration again.",
        );
      await this.db.putRecord(site, record, undefined, undefined, false);
      try {
        const created = await this.jira.create(
          settings.projectId,
          settings.issueTypeId,
          record,
          identityLabel(record),
        );
        issueId = created.id;
        issueKey = created.key;
      } catch (error: unknown) {
        if (
          error instanceof JiraError &&
          [400, 401, 403, 422].includes(error.status)
        )
          await this.db.putRecord(
            site,
            previous.record,
            previous.issueId,
            previous.issueKey,
            previous.ready,
          );
        throw error;
      }
    }
    await authorize?.(issueId!);
    const issue = await this.jira.issue(issueId!);
    const property = parseRecord(issue.properties?.asfound);
    if (
      identity(property) !== identity(record) ||
      issue.fields.project.id !== settings.projectId ||
      !issue.fields.labels.includes(SAMPLE_LABEL)
    )
      throw new Error(
        "The new failure item does not identify this lab record. Repair it before retrying the save.",
      );
    if (canonical(property) !== canonical(record))
      await this.jira.setRecord(issue.id, record);
    const mapped = {
      record,
      issueId: issue.id,
      issueKey: issueKey!,
      ready: true,
    };
    await this.db.putRecord(
      site,
      record,
      mapped.issueId,
      mapped.issueKey,
      true,
    );
    return mapped;
  }

  private async persistEdit(
    site: string,
    snapshot: LabSnapshot,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
    record?: LabRecord,
    rows?: Measurement[],
    authorizeMirror?: (issueId: string) => Promise<void>,
    checks?: AcceptedCheck[],
    beforeChecks?: () => Promise<void>,
  ): Promise<LabSnapshot> {
    const measurements = new Map(
      (await this.db.listMeasurements(site)).map((row) => [row.id, row]),
    );
    for (const row of rows ?? []) measurements.set(row.id, row);
    notebookExport({
      settings: snapshot.settings,
      records: snapshot.records,
      measurements: [...measurements.values()],
      checks: snapshot.lab.checks ?? [],
      savedOnsets: await this.notebookOnsets(site, snapshot.records),
    });
    const anchor = notebookAnchor(snapshot.records);
    await verifySnapshot?.(snapshot);
    await this.registerNotebook(
      site,
      snapshot.settings.projectId,
      null,
      anchor,
    );
    await this.jira.invalidateNotebook(anchor);
    await beforeChecks?.();
    const current = await this.readSnapshot(site);
    await verifySnapshot?.(current);
    if (current.revision !== snapshot.revision)
      throw new NotebookConflictError(
        "The lab changed. Reload before saving your edit.",
      );
    if (record) {
      const mapped = snapshot.records.find(
        (entry) => identity(entry.record) === identity(record),
      )!;
      if (
        !mapped.issueId &&
        snapshot.settings.recordsMode === "forge-storage" &&
        record.kind === "calibration" &&
        record.data.result === "fail"
      )
        await this.failureMirror(
          site,
          snapshot.settings,
          current.records.find(
            (entry) => identity(entry.record) === identity(record),
          )!,
          record,
          authorizeMirror,
        );
      else if (mapped.issueId)
        await this.jira.setRecord(mapped.issueId, record);
      if (
        snapshot.settings.recordsMode === "forge-storage" &&
        (mapped.issueId ||
          record.kind !== "calibration" ||
          record.data.result !== "fail")
      )
        await this.db.putRecord(
          site,
          record,
          mapped.issueId,
          mapped.issueKey,
          mapped.ready,
        );
    }
    if (rows)
      await this.db.putMeasurements(
        site,
        rows.map((row) => {
          const lot = snapshot.records.find(
            (entry) =>
              entry.record.kind === "lot" && entry.record.data.id === row.lot,
          )!;
          return { lotIssueId: lot.issueId!, row };
        }),
      );
    let fresh: LabSnapshot;
    try {
      if (checks?.length) await this.db.putChecks(site, checks);
      fresh = await this.readSnapshot(site);
      await verifySnapshot?.(fresh);
      if (
        beforeChecks &&
        canonical({ ...fresh, revision: snapshot.revision }) !==
          canonical(snapshot)
      )
        throw new NotebookConflictError(
          "The lab changed. Reload before saving your edit.",
        );
      if (record?.kind !== "lot" || !fresh.guardBandRepairs?.length)
        validateLabEdit(fresh);
      for (const entry of fresh.records)
        await this.db.putRecord(
          site,
          entry.record,
          entry.issueId,
          entry.issueKey,
          entry.ready,
        );
      if (record?.kind === "lot" && fresh.guardBandRepairs?.length) return fresh;
    } catch (error: unknown) {
      for (const check of checks ?? [])
        await this.db.deleteCheck(site, check.id);
      throw error;
    }
    try {
      await this.publishNotebook(site, fresh.settings, fresh);
      let confirmed: LabSnapshot;
      try {
        confirmed = await this.readSnapshot(site);
        await verifySnapshot?.(confirmed);
      } catch (cause: unknown) {
        throw new NotebookConflictError(
          "The lab changed or could not be rechecked. Reload before saving your edit.",
          { cause },
        );
      }
      if (confirmed.revision !== fresh.revision)
        throw new NotebookConflictError(
          "The lab changed. Reload before saving your edit.",
        );
      return confirmed;
    } catch (error: unknown) {
      try {
        if (error instanceof NotebookConflictError)
          for (const check of checks ?? [])
            await this.db.deleteCheck(site, check.id);
        await this.registerNotebook(
          site,
          fresh.settings.projectId,
          null,
          notebookAnchor(fresh.records),
        );
      } finally {
        await this.jira.invalidateNotebook(notebookAnchor(fresh.records));
      }
      throw error;
    }
  }

  async saveRecord(
    site: string,
    revision: string,
    input: unknown,
    authorizeMirror?: (issueId: string) => Promise<void>,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
  ): Promise<LabSnapshot> {
    const owner = randomUUID();
    if (!(await this.db.acquireLease(site, "sample", owner, 300)))
      throw new Error(
        "Lab setup or another operation is running; retry shortly.",
      );
    try {
      const snapshot = await this.readSnapshot(site);
      await verifySnapshot?.(snapshot);
      const record = parseRecord(input);
      const mapped = snapshot.records.find(
        (entry) => identity(entry.record) === identity(record),
      );
      if (!mapped)
        throw new Error(
          "Choose an existing lab record; its identity cannot change.",
        );
      if (record.kind === "lot") {
        if (revision !== snapshot.revision)
          throw new Error("The lab changed. Reload before saving your edit.");
        if (
          mapped.record.kind !== "lot" ||
          !snapshot.guardBandRepairs?.some(
            (repair) => repair.lotId === record.data.id,
          )
        )
          throw new Error("Edit an instrument or calibration on the Lab page.");
        const permitted = structuredClone(mapped.record);
        for (const specification of permitted.data.specifications) {
          if (
            !snapshot.guardBandRepairs.some(
              (repair) =>
                repair.lotId === record.data.id &&
                repair.instrumentId === specification.instrumentId,
            )
          ) continue;
          const proposed = record.data.specifications.find(
            (entry) => entry.instrumentId === specification.instrumentId,
          );
          if (proposed?.decisionRule.kind !== "guarded")
            throw new Error(
              "Repair the affected guard band while retaining the recorded limits and guarded decision rule.",
            );
          specification.decisionRule = proposed.decisionRule;
        }
        if (canonical(permitted) !== canonical(record))
          throw new Error(
            "Repair only the affected guard band. Retain the lot identity, shipment, customer, instruments and other release specifications.",
          );
        const rows = snapshot.lab.measurements
          .filter((row) => row.lot === record.data.id)
          .map((row) => ({
            ...row,
            decisionRule: record.data.specifications.find(
              (specification) => specification.instrumentId === row.instrumentId,
            )!.decisionRule,
          }));
        const replacements = new Map(rows.map((row) => [row.id, row]));
        mapped.record = record;
        snapshot.lab.measurements = snapshot.lab.measurements.map(
          (row) => replacements.get(row.id) ?? row,
        );
        validateLabEdit({
          ...snapshot,
          records: snapshot.records.filter(
            (entry) =>
              entry.record.kind !== "lot" ||
              entry.record.data.id === record.data.id,
          ),
          lab: {
            ...snapshot.lab,
            measurements: snapshot.lab.measurements.filter(
              (row) => row.lot === record.data.id || !invalidGuardBand(row),
            ),
          },
        });
        return await this.persistEdit(
          site, snapshot, verifySnapshot, record, rows, authorizeMirror,
        );
      }
      if (snapshot.guardBandRepairs?.length) throw new Error(GUARD_BAND_REPAIR);
      if (pendingMirror(mapped, snapshot.settings)) {
        if (canonical(record) !== canonical(mapped.record))
          throw new Error(
            "Finish saving the exact pending calibration before changing its data.",
          );
      } else if (revision !== snapshot.revision)
        throw new Error("The lab changed. Reload before saving your edit.");
      if (canonical(targets(mapped.record)) !== canonical(targets(record)))
        throw new Error(
          "Calibration instrument and standard links cannot change in this editor.",
        );
      if (
        record.kind === "instrument" &&
        mapped.record.kind === "instrument" &&
        record.data.unit !== mapped.record.data.unit &&
        (snapshot.lab.calibrations.some(
          (entry) =>
            entry.instrumentId === record.data.id ||
            entry.standardId === record.data.id,
        ) ||
          snapshot.lab.measurements.some(
            (entry) => entry.instrumentId === record.data.id,
          ) ||
          snapshot.lab.checks?.some(
            (entry) => entry.instrumentId === record.data.id,
          ) ||
          snapshot.records.some(
            (entry) =>
              entry.record.kind === "lot" &&
              entry.record.data.instrumentIds.includes(record.data.id),
          ))
      )
        throw new Error(
          `Cannot change unit for ${record.data.id}: historical evidence uses ${mapped.record.data.unit}.`,
        );
      mapped.record = record;
      if (record.kind === "instrument")
        snapshot.lab.instruments = snapshot.lab.instruments.map((entry) =>
          entry.id === record.data.id ? record.data : entry,
        );
      else {
        const calibrationId = record.data.id;
        const index = snapshot.lab.calibrations.findIndex(
          (entry) => entry.id === calibrationId,
        );
        const prior = snapshot.lab.calibrations[index] as OnsetCalibration;
        snapshot.lab.calibrations[index] = record.data;
        if (
          record.data.result === "fail" ||
          (prior.savedOnset && mapped.issueId &&
            (await this.jira.issue(mapped.issueId)).fields.status.name.toLowerCase() === "failed")
        ) {
          await this.attachSavedOnsets(site, snapshot.lab, [{ id: calibrationId }]);
          const candidate = snapshot.lab.calibrations[index] as OnsetCalibration;
          // A dormant onset was absent from the caller's original snapshot.
          if (!prior.savedOnset && candidate.savedOnset)
            await verifySnapshot?.(snapshot);
        }
      }
      validateLabEdit(snapshot);
      return await this.persistEdit(
        site,
        snapshot,
        verifySnapshot,
        record,
        undefined,
        authorizeMirror,
      );
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  async saveMeasurements(
    site: string,
    revision: string,
    input: unknown,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
  ): Promise<LabSnapshot> {
    const owner = randomUUID();
    if (!(await this.db.acquireLease(site, "sample", owner, 300)))
      throw new Error(
        "Lab setup or another operation is running; retry shortly.",
      );
    try {
      const snapshot = await this.readSnapshot(site);
      await verifySnapshot?.(snapshot);
      if (snapshot.guardBandRepairs?.length) throw new Error(GUARD_BAND_REPAIR);
      if (revision !== snapshot.revision)
        throw new Error("The lab changed. Reload before saving your edit.");
      if (!Array.isArray(input) || input.length === 0 || input.length > 1000)
        throw new Error(
          "Import at least one measurement and at most 1000 rows per batch.",
        );
      const rows = input.map(parseMeasurement);
      if (new Set(rows.map((row) => row.id)).size !== rows.length)
        throw new Error("Duplicate measurement ids in the import batch.");
      for (const row of rows) {
        const previous = snapshot.lab.measurements.find(
          (entry) => entry.id === row.id,
        );
        if (
          previous &&
          (previous.lot !== row.lot ||
            previous.instrumentId !== row.instrumentId)
        )
          throw new Error(
            `Measurement ${row.id} cannot move to another lot or instrument.`,
          );
        const lot = snapshot.records.find(
          (entry) =>
            entry.record.kind === "lot" && entry.record.data.id === row.lot,
        );
        if (!lot?.issueId || lot.record.kind !== "lot")
          throw new Error(`Measurement ${row.id} needs a mapped lot.`);
        const specification = lot.record.data.specifications.find(
          (entry) => entry.instrumentId === row.instrumentId,
        );
        if (
          !specification ||
          specification.lower !== row.lower ||
          specification.upper !== row.upper ||
          specification.U !== row.U ||
          specification.k !== (row.k ?? 2) ||
          canonical(specification.decisionRule) !== canonical(row.decisionRule)
        )
          throw new Error(
            `Measurement ${row.id} must retain the lot's recorded release limits, uncertainty and decision rule.`,
          );
        row.customer = lot.record.data.customer;
        row.shipped = lot.record.data.shipped;
      }
      const proposed = new Map(
        snapshot.lab.measurements.map((row) => [row.id, row]),
      );
      for (const row of rows) proposed.set(row.id, row);
      snapshot.lab.measurements = [...proposed.values()];
      validateLabEdit(snapshot);
      return await this.persistEdit(
        site,
        snapshot,
        verifySnapshot,
        undefined,
        rows,
      );
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  async run(
    site: string,
    issueId: string,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
  ): Promise<LookBackReport | undefined> {
    const owner = randomUUID();
    if (!(await this.db.acquireLease(site, "sample", owner, 300)))
      throw new Error(
        "Lab setup or another look-back is running; retry shortly.",
      );
    try {
      return await this.runUnderLease(site, issueId, verifySnapshot);
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  private async runUnderLease(
    site: string,
    issueId: string,
    verifySnapshot?: (value: LabSnapshot) => Promise<void>,
  ): Promise<LookBackReport | undefined> {
    const settings = await this.db.getSettings(site);
    if (
      !settings ||
      (await this.db.isResetting(site)) ||
      (await this.db.isSampleCreating(site))
    )
      return undefined;
    const mappings = await this.db.listRecords(site);
    const mapped = mappings.find(
      (entry) =>
        entry.issueId === issueId && entry.record.kind === "calibration",
    );
    if (!mapped || mappings.some((entry) => !entry.ready)) return undefined;
    const issue = await this.jira.issue(issueId);
    if (issue.fields.project.id !== settings.projectId) return undefined;
    const property =
      settings.recordsMode === "jira"
        ? parseRecord(issue.properties?.asfound)
        : mapped.record;
    if (
      property.kind !== "calibration" ||
      identity(property) !== identity(mapped.record)
    )
      return undefined;
    if (
      property.data.result !== "fail" &&
      issue.fields.status.name.toLowerCase() !== "failed"
    ) {
      await this.recoverEvidence(site, settings, issueId);
      return undefined;
    }
    const notebook = await this.notebook(site, settings);
    if (
      notebook.records.some(
        ({ record }) =>
          record.kind === "lot" &&
          record.data.specifications.some(invalidGuardBand),
      ) || notebook.lab.measurements.some(invalidGuardBand)
    )
      throw new Error(GUARD_BAND_REPAIR);
    if (verifySnapshot) {
      const snapshot = { settings, ...notebook };
      await verifySnapshot({
        ...snapshot,
        revision: snapshotRevision(snapshot),
      });
    }
    const { lab } = notebook;
    const calibration = lab.calibrations.find(
      (entry) => entry.id === property.data.id,
    );
    if (!calibration)
      throw new Error(
        "The failed calibration is missing from the loaded notebook.",
      );
    if (
      calibration.result !== "fail" &&
      issue.fields.status.name.toLowerCase() !== "failed"
    ) {
      await this.recoverEvidence(site, settings, issueId);
      return undefined;
    }
    const report = reportForCalibration(lab, calibration, settings.policy);
    const previous = await this.db.getRun(site, issueId, report.hash);
    if (!previous) {
      await this.db.putResults(site, issueId, report);
      await this.db.saveRun(site, issueId, report);
    }
    const evidence = {
      hash: report.hash,
      calculationSemanticsVersion: report.calculationSemanticsVersion,
      policy: report.policy,
      counts: report.counts,
      lots: report.lots,
      customers: report.customers,
      assumptions: jiraEvidenceAssumptions(report),
    };
    if (
      canonical(issue.properties?.["asfound-lookback"]) !== canonical(evidence)
    )
      await this.jira.setEvidence(issueId, evidence);
    if (settings.writeBack === "system") {
      const commentId = await this.writeEvidence(site, issueId, report);
      if (commentId && commentId !== previous?.commentId)
        await this.db.saveRun(site, issueId, report, commentId);
    }
    return report;
  }

  /** Queued remote evidence is merged even after the failure was corrected. */
  private async recoverEvidence(
    site: string,
    settings: SiteSettings,
    issueId: string,
  ): Promise<void> {
    if (settings.writeBack === "system")
      await this.writeEvidence(site, issueId);
  }

  private async evidenceReceipts(
    site: string,
    issueId: string,
  ): Promise<string[]> {
    if (!this.remoteEvidence) return [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // An unavailable remote leaves its receipts pending, without blocking
      // Forge's own summary. A missing reply never grants POST permission.
      return await Promise.race([
        this.remoteEvidence(site, issueId).catch(() => []),
        new Promise<string[]>((resolve) => {
          timer = setTimeout(() => resolve([]), 3000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async writeEvidence(
    site: string,
    issueId: string,
    report?: LookBackReport,
  ): Promise<string | undefined> {
    const comments = await this.jira.evidenceComments(issueId);
    const groups = new Map<string, EvidenceCommentRef[]>();
    for (const comment of comments) {
      const hash = evidenceHash(comment.body)!;
      groups.set(hash, [...(groups.get(hash) ?? []), comment]);
    }
    const sources = new Set<string>();
    const registered = await this.db.listEvidenceSources(site, issueId);
    const receipts = new Set([
      ...registered.map((source) => source.receipt),
      ...(await this.evidenceReceipts(site, issueId)),
    ]);
    for (const receipt of receipts) {
      const payload = await this.jira.evidenceHandoff(issueId, receipt);
      const stored = registered.find((source) => source.receipt === receipt);
      if (!payload) {
        if (stored)
          throw new Error(
            "A saved evidence source is missing from Jira. Restore it before merging evidence.",
          );
        continue; // The remote registered the digest before its property PUT.
      }
      if (
        payload.issueId !== issueId ||
        handoffReceipt(payload) !== receipt ||
        (stored && payload.hash !== stored.hash)
      )
        throw new Error("Evidence handoff identity or receipt does not match.");
      await this.db.addEvidenceSource(site, issueId, payload.hash, receipt);
      if (payload.revision !== "0".repeat(64)) {
        const input = evidenceInput(payload.body);
        await this.db.saveEvidenceInput(site, issueId, {
          hash: payload.hash,
          receipt,
          ...input,
        });
      }
      await this.db.saveEvidenceConfirmers(
        site,
        issueId,
        payload.hash,
        evidenceConfirmers(payload.body),
      );
      sources.add(payload.hash);
    }
    // Every confirmer in an owned comment is stored before any comment is
    // rewritten or deleted, so recovery never depends on comment text.
    for (const comment of comments)
      await this.db.saveEvidenceConfirmers(
        site,
        issueId,
        evidenceHash(comment.body)!,
        evidenceConfirmers(comment.body),
      );
    const savedInputs = await this.db.listEvidenceInputs(site, issueId);
    const savedConfirmers = await this.db.listEvidenceConfirmers(site, issueId);
    // Comment ids saved by earlier versions become acknowledged claims, so an
    // invisible comment is pending rather than a licence to post again.
    const acknowledged = await this.db.listEvidenceClaims(site, issueId);
    for (const run of await this.db.listRunComments(site, issueId))
      if (
        !acknowledged.some(
          (claim) => claim.hash === run.hash && claim.commentId,
        )
      )
        await this.db.acknowledgeEvidencePost(
          site,
          issueId,
          run.hash,
          run.commentId,
        );
    const claims = await this.db.listEvidenceClaims(site, issueId);
    const hashes = new Set([
      ...groups.keys(),
      ...sources,
      ...savedInputs.map((input) => input.hash),
      ...claims.map((claim) => claim.hash),
      ...(report ? [report.hash] : []),
    ]);
    let activeId: string | undefined;
    let activePending = false;
    for (const hash of hashes) {
      const entries = groups.get(hash) ?? [];
      const inputs = savedInputs.filter((input) => input.hash === hash);
      let body: ReturnType<typeof renderEvidenceSummary> | undefined;
      if (entries.length !== 1 || inputs.length || sources.has(hash) ||
        (report?.hash === hash && report.pinnedOnset)) {
        const saved = await this.db.getRun(site, issueId, hash);
        let base: EvidenceText | undefined = inputs[0];
        if (saved) {
          const [headline, ...rest] = summary(saved.report, jiraEvidenceAssumptions(saved.report)).split("\n");
          base = { headline, evidence: rest.join("\n") };
        }
        if (base)
          body = renderEvidenceSummary({
            ...base,
            evidence: jiraEvidenceText(base.evidence),
            confirmers: savedConfirmers
              .filter((entry) => entry.hash === hash)
              .map((entry) => entry.accountId),
            pointer: PANEL_POINTER,
          });
        else if (entries.length > 1)
          throw new Error(
            "Stored evidence records are missing. Restore them before duplicate recovery.",
          );
      }
      let commentId: string | undefined;
      if (entries.length) {
        const primary = entries[0];
        const shared = body ?? (primary.body && redactEvidenceComment(primary.body));
        if (shared && canonical(shared) !== canonical(primary.body))
          await this.jira.updateEvidenceComment(issueId, primary.id, shared);
        for (const duplicate of entries.slice(1))
          await this.jira.removeEvidenceComment(issueId, duplicate.id);
        commentId = primary.id;
        await this.db.acknowledgeEvidencePost(site, issueId, hash, commentId);
      } else {
        const claim = claims.find((entry) => entry.hash === hash);
        // Invisible acknowledged comments and unknown POSTs never permit a create.
        if (claim) {
          if (hash === report?.hash) activePending = true;
          continue;
        }
        if (!body) continue;
        const owner = randomUUID();
        if (!(await this.db.claimEvidencePost(site, issueId, hash, owner))) {
          if (hash === report?.hash) activePending = true;
          continue;
        }
        try {
          commentId = await this.jira.postEvidenceBody(issueId, body);
        } catch (error: unknown) {
          if (
            error instanceof JiraError &&
            error.status >= 400 &&
            error.status < 500 &&
            error.status !== 408
          )
            await this.db.releaseEvidencePost(site, issueId, hash, owner);
          throw error;
        }
        await this.db.acknowledgeEvidencePost(site, issueId, hash, commentId);
      }
      if (hash === report?.hash) activeId = commentId;
    }
    if (activePending)
      throw new Error(
        "The evidence POST has an unknown outcome or is pending visibility. Retry recovery later.",
      );
    return activeId;
  }

  async reconcile(site: string): Promise<void> {
    const owner = randomUUID();
    if (!(await this.db.acquireLease(site, "sample", owner, 300)))
      throw new Error(
        "Lab setup or another operation is running; retry shortly.",
      );
    try {
      await this.retryNotebookSync(site, true);
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
    const records = await this.db.listRecords(site);
    const failures: unknown[] = [];
    for (const entry of records) {
      if (entry.record.kind === "calibration" && entry.issueId) {
        try {
          await this.run(site, entry.issueId);
        } catch (error) {
          failures.push(error);
        }
      }
    }
    if (failures.length) throw failures[0];
  }
}

function redactEvidenceComment(node: AdfNode): AdfNode {
  return {
    ...node,
    ...(node.text !== undefined ? { text: jiraEvidenceText(node.text) } : {}),
    ...(node.content ? { content: node.content.map(redactEvidenceComment) } : {}),
  };
}

function summary(report: LookBackReport, assumptions = report.assumptions): string {
  return [
    `Computed evidence; disposition by a qualified person. Policy: ${report.policy}.`,
    `${report.counts["still conforms"]} still conform; ${report.counts["now fails"]} now fail; ${report.counts.indeterminate} indeterminate.`,
    `Failure: ${report.failure.instrumentId}, ${report.failure.at}, as-found ${report.failure.asFound}, U ${report.failure.asFoundU}, k ${report.failure.k ?? 2}.`,
    `Lots: ${report.lots.map((lot) => `${lot.lot}: ${lot.verdict} (${lot.measurements})`).join("; ")}.`,
    ...assumptions,
    `look-back ${report.hash}`,
  ].join("\n");
}

export function eventIssueId(event: unknown): string | undefined {
  if (!event || typeof event !== "object" || !("issue" in event))
    return undefined;
  const issue = event.issue;
  if (
    !issue ||
    typeof issue !== "object" ||
    !("id" in issue) ||
    typeof issue.id !== "string" ||
    !/^\d+$/.test(issue.id)
  )
    return undefined;
  return issue.id;
}
