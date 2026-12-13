import { DatabaseSync } from "node:sqlite";
import {
  type Calibration,
  canonical,
  type Failure,
  type Instrument,
  type InterimCheck,
  type Lab,
  type LookBackReport,
  lookBack,
  type Measurement,
  type Model,
} from "../../shared/engine.ts";
import { openStateDatabase } from "./task-store.js";
import { sampleLab } from "../../shared/sample-lab.ts";

/** A failure recorded under another work item or chat. */
export interface OpenFailure {
  key: string;
  failure: Failure;
}

export interface RecordedLookBack {
  report: LookBackReport;
  replayed: boolean;
  /** The look-back this run replaced, when the result changed. */
  superseded?: LookBackReport;
  /** Failures of the same item recorded under other keys that this run replaced. */
  replaced: OpenFailure[];
  /** The key's latest recorded version already had this exact result (same hash), so it was posted before. */
  repeat: boolean;
  /** Other work items whose recorded look-back no longer matches the lab. */
  stale: string[];
}

/**
 * Look-backs and failure rows are never deleted when a result changes: the
 * old ones are marked superseded (ISO/IEC 17025 7.5.2 keeps amended records).
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS labs (
  cloud_id TEXT PRIMARY KEY,
  seeded_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS instruments (
  cloud_id TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL,
  nominal REAL, unit TEXT NOT NULL, resolution REAL,
  PRIMARY KEY (cloud_id, id)
);
CREATE TABLE IF NOT EXISTS calibrations (
  cloud_id TEXT NOT NULL, id TEXT NOT NULL, instrument_id TEXT NOT NULL,
  at TEXT NOT NULL, standard_id TEXT, link TEXT NOT NULL, point REAL,
  result TEXT NOT NULL, as_found REAL NOT NULL, as_found_u REAL NOT NULL,
  adjusted INTEGER NOT NULL DEFAULT 1, k REAL NOT NULL DEFAULT 2,
  as_left REAL, as_left_u REAL,
  superseded_at TEXT,
  PRIMARY KEY (cloud_id, id)
);
CREATE TABLE IF NOT EXISTS measurements (
  cloud_id TEXT NOT NULL, id TEXT NOT NULL, instrument_id TEXT NOT NULL,
  at TEXT NOT NULL, value REAL NOT NULL, lower REAL NOT NULL, upper REAL NOT NULL,
  u REAL NOT NULL, lot TEXT NOT NULL, customer TEXT, shipped INTEGER NOT NULL,
  k REAL NOT NULL DEFAULT 2,
  decision_rule TEXT NOT NULL DEFAULT '{"kind":"simple"}',
  PRIMARY KEY (cloud_id, id)
);
CREATE TABLE IF NOT EXISTS checks (
  cloud_id TEXT NOT NULL, id TEXT NOT NULL, instrument_id TEXT NOT NULL,
  at TEXT NOT NULL, value REAL NOT NULL, expanded_u REAL NOT NULL,
  k REAL NOT NULL DEFAULT 2, lower REAL NOT NULL, upper REAL NOT NULL, point REAL,
  PRIMARY KEY (cloud_id, id)
);
CREATE TABLE IF NOT EXISTS lookbacks (
  cloud_id TEXT NOT NULL, issue_key TEXT NOT NULL, version INTEGER NOT NULL,
  hash TEXT NOT NULL, report TEXT NOT NULL, created_at TEXT NOT NULL,
  superseded_at TEXT,
  PRIMARY KEY (cloud_id, issue_key, version)
);
`;

interface InstrumentRow {
  id: string;
  kind: Instrument["kind"];
  nominal: number | null;
  unit: string;
  resolution: number | null;
}

interface CalibrationRow {
  id: string;
  instrument_id: string;
  at: string;
  standard_id: string | null;
  link: Calibration["link"];
  point: number | null;
  result: Calibration["result"];
  as_found: number;
  as_found_u: number;
  adjusted: number;
  k: number;
  as_left: number | null;
  as_left_u: number | null;
}

interface MeasurementRow {
  id: string;
  instrument_id: string;
  at: string;
  value: number;
  lower: number;
  upper: number;
  /** The existing column stores expanded uncertainty. */
  u: number;
  k: number;
  decision_rule: string;
  lot: string;
  customer: string | null;
  shipped: number;
}

interface CheckRow {
  id: string;
  instrument_id: string;
  at: string;
  value: number;
  expanded_u: number;
  k: number;
  lower: number;
  upper: number;
  point: number | null;
}

interface LookBackRow {
  issue_key: string;
  version: number;
  report: string;
}

const failureRowId = (issueKey: string, version: number) =>
  `FAIL-${issueKey}-${version}`;

/** The report without its hash: what a person reads. Equal bodies mean the same answer. */
const answer = ({ hash: _, ...body }: LookBackReport) => canonical(body);

export class LabStore {
  private readonly db: DatabaseSync;

  private readonly stateDb: DatabaseSync;
  private readonly snapshots = new Map<string, Lab>();

  constructor(
    readonly file: string,
    private readonly options: { seedSample?: boolean } = {},
  ) {
    this.stateDb = openStateDatabase(file);
    this.db = new DatabaseSync(":memory:");
    this.db.exec("PRAGMA temp_store = MEMORY");
    this.db.exec(SCHEMA);
  }

  checkHealth(): void {
    const rows = this.stateDb.prepare("PRAGMA quick_check(1)").all();
    if (rows.length !== 1 || rows[0].quick_check !== "ok")
      throw new Error("state database integrity check failed");
    for (const table of ["tasks", "continuations", "lookback_hashes"])
      this.stateDb.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get();
  }

  setLab(cloudId: string, lab: Lab): void {
    this.clearLab(cloudId);
    this.seed(cloudId, lab);
  }

  /** The site's lab: current calibrations only (superseded failure rows are left out). */
  labFor(cloudId: string): Lab {
    if (!this.db.prepare("SELECT 1 FROM labs WHERE cloud_id = ?").get(cloudId))
      if (this.options.seedSample === false)
        throw new Error("Jira lab is not loaded");
      else this.seed(cloudId);
    const instruments = (
      this.db
        .prepare(
          "SELECT id, kind, nominal, unit, resolution FROM instruments WHERE cloud_id = ? ORDER BY id",
        )
        .all(cloudId) as unknown as InstrumentRow[]
    ).map(
      (r): Instrument => ({
        id: r.id,
        kind: r.kind,
        nominal: r.nominal ?? undefined,
        unit: r.unit,
        resolution: r.resolution ?? undefined,
      }),
    );
    const calibrations = (
      this.db
        .prepare(
          "SELECT * FROM calibrations WHERE cloud_id = ? AND superseded_at IS NULL ORDER BY at, id",
        )
        .all(cloudId) as unknown as CalibrationRow[]
    ).map(
      (r): Calibration => ({
        id: r.id,
        instrumentId: r.instrument_id,
        at: r.at,
        standardId: r.standard_id ?? undefined,
        link: r.link,
        point: r.point ?? undefined,
        result: r.result,
        asFound: r.as_found,
        asFoundU: r.as_found_u,
        adjusted: r.adjusted === 1,
        k: r.k,
        asLeft: r.as_left ?? undefined,
        asLeftU: r.as_left_u ?? undefined,
      }),
    );
    const measurements = (
      this.db
        .prepare(
          "SELECT * FROM measurements WHERE cloud_id = ? ORDER BY at, id",
        )
        .all(cloudId) as unknown as MeasurementRow[]
    ).map(
      (r): Measurement => ({
        id: r.id,
        instrumentId: r.instrument_id,
        at: r.at,
        value: r.value,
        lower: r.lower,
        upper: r.upper,
        U: r.u,
        k: r.k,
        decisionRule: JSON.parse(
          r.decision_rule,
        ) as Measurement["decisionRule"],
        lot: r.lot,
        customer: r.customer ?? undefined,
        shipped: r.shipped === 1,
      }),
    );
    const checks = (
      this.db
        .prepare("SELECT * FROM checks WHERE cloud_id = ? ORDER BY at, id")
        .all(cloudId) as unknown as CheckRow[]
    ).map(
      (r): InterimCheck => ({
        id: r.id,
        instrumentId: r.instrument_id,
        at: r.at,
        value: r.value,
        U: r.expanded_u,
        k: r.k,
        lower: r.lower,
        upper: r.upper,
        point: r.point ?? undefined,
      }),
    );
    const source = this.snapshots.get(cloudId);
    if (source) {
      const original = new Map(source.calibrations.map((row) => [row.id, row]));
      return structuredClone({
        ...source,
        calibrations: calibrations.map((row) => original.get(row.id) ?? row),
      });
    }
    return { instruments, calibrations, measurements, checks };
  }

  /**
   * The site's lab as a work item's look-back sees it: without that item's own
   * recorded failure, and without the failures of other keys it replaces.
   */
  labWithout(cloudId: string, issueKey: string, replacing: string[] = []): Lab {
    const lab = this.labFor(cloudId);
    const current = this.current(cloudId, issueKey);
    const gone = new Set(
      [
        ...(current ? [current] : []),
        ...this.currentOf(cloudId, replacing),
      ].map((row) => failureRowId(row.issue_key, row.version)),
    );
    return {
      ...lab,
      calibrations: lab.calibrations.filter((c) => !gone.has(c.id)),
    };
  }

  /**
   * Failures of the same item recorded under other keys in the same
   * calibration interval: the item has not been recalibrated since, so the
   * person must say whether the new one replaces them or is a further reading.
   */
  openFailures(
    cloudId: string,
    issueKey: string,
    failure: Failure,
  ): OpenFailure[] {
    const lab = this.labFor(cloudId);
    const ms = (iso: string) => Date.parse(iso);
    const t = ms(failure.at);
    const resets = lab.calibrations
      .filter(
        (c) =>
          c.instrumentId === failure.instrumentId &&
          (c.result === "pass" || c.standardId !== undefined),
      )
      .map((c) => ms(c.at));
    const start = Math.max(-Infinity, ...resets.filter((r) => r < t));
    const end = Math.min(Infinity, ...resets.filter((r) => r >= t));
    const others = this.db
      .prepare(
        "SELECT issue_key, version, report FROM lookbacks WHERE cloud_id = ? AND issue_key <> ? AND superseded_at IS NULL ORDER BY issue_key",
      )
      .all(cloudId, issueKey) as unknown as LookBackRow[];
    return others
      .filter((row) => {
        const own = lab.calibrations.find(
          (c) => c.id === failureRowId(row.issue_key, row.version),
        );
        return (
          own?.instrumentId === failure.instrumentId &&
          ms(own.at) > start &&
          ms(own.at) <= end
        );
      })
      .map((row) => ({
        key: row.issue_key,
        failure: (JSON.parse(row.report) as LookBackReport).failure,
      }));
  }

  /**
   * Failures recorded under other keys whose presence changes this look-back:
   * each is left out in turn and the answer compared.
   */
  knownStates(
    cloudId: string,
    issueKey: string,
    failure: Failure,
    policy: Model,
    replacing: string[] = [],
  ): OpenFailure[] {
    const base = answer(
      lookBack(this.labWithout(cloudId, issueKey, replacing), failure, policy),
    );
    const others = this.db
      .prepare(
        "SELECT issue_key, version, report FROM lookbacks WHERE cloud_id = ? AND issue_key <> ? AND superseded_at IS NULL ORDER BY issue_key",
      )
      .all(cloudId, issueKey) as unknown as LookBackRow[];
    return others
      .filter(
        (row) =>
          !replacing.includes(row.issue_key) &&
          answer(
            lookBack(
              this.labWithout(cloudId, issueKey, [...replacing, row.issue_key]),
              failure,
              policy,
            ),
          ) !== base,
      )
      .map((row) => ({
        key: row.issue_key,
        failure: (JSON.parse(row.report) as LookBackReport).failure,
      }));
  }

  /** The look-back currently recorded for a work item, if any. */
  recorded(cloudId: string, issueKey: string): LookBackReport | undefined {
    const row = this.current(cloudId, issueKey);
    return row ? (JSON.parse(row.report) as LookBackReport) : undefined;
  }

  /**
   * Runs the look-back for a failure raised on a work item and records it.
   * When the work item already has a look-back with the same answer, that one
   * is replayed (same hash). When the answer differs, because the values or
   * the lab changed, the earlier record is superseded, not deleted. With
   * `replace`, the item's open failures under other keys are superseded too.
   */
  recordFailure(
    cloudId: string,
    issueKey: string,
    failure: Failure,
    policy: Model,
    options: { replace?: boolean } = {},
  ): RecordedLookBack {
    const current = this.current(cloudId, issueKey);
    const previous = current
      ? (JSON.parse(current.report) as LookBackReport)
      : undefined;
    const replaced = options.replace
      ? this.openFailures(cloudId, issueKey, failure)
      : [];
    const report = lookBack(
      this.labWithout(
        cloudId,
        issueKey,
        replaced.map((r) => r.key),
      ),
      failure,
      policy,
    );
    const now = new Date().toISOString();
    const others = this.currentOf(
      cloudId,
      replaced.map((r) => r.key),
    );
    if (previous && answer(previous) === answer(report)) {
      if (!replaced.length)
        return {
          report: previous,
          replayed: true,
          replaced,
          repeat: false,
          stale: [],
        };
      this.db.exec("BEGIN");
      try {
        this.supersede(cloudId, others, now);
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
      return {
        report: previous,
        replayed: true,
        replaced,
        repeat: false,
        stale: this.staleAfter(cloudId, issueKey),
      };
    }

    const latest = this.db
      .prepare(
        "SELECT version, hash FROM lookbacks WHERE cloud_id = ? AND issue_key = ? ORDER BY version DESC LIMIT 1",
      )
      .get(cloudId, issueKey) as { version: number; hash: string } | undefined;
    const version = (latest?.version ?? 0) + 1;
    this.db.exec("BEGIN");
    try {
      this.supersede(cloudId, [...(current ? [current] : []), ...others], now);
      this.insertCalibration(cloudId, {
        id: failureRowId(issueKey, version),
        instrumentId: failure.instrumentId,
        at: failure.at,
        link: "relative",
        point: failure.point,
        result: "fail",
        asFound: failure.asFound,
        asFoundU: failure.asFoundU,
        adjusted: false,
        k: failure.k,
      });
      this.db
        .prepare(
          "INSERT INTO lookbacks (cloud_id, issue_key, version, hash, report, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(
          cloudId,
          issueKey,
          version,
          report.hash,
          JSON.stringify(report),
          now,
        );
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return {
      report,
      replayed: false,
      superseded: previous,
      replaced,
      repeat: latest?.hash === report.hash,
      stale: this.staleAfter(cloudId, issueKey),
    };
  }

  lookBackCount(cloudId: string): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS n FROM lookbacks WHERE cloud_id = ? AND superseded_at IS NULL",
      )
      .get(cloudId) as { n: number };
    return row.n;
  }

  private clearLab(cloudId: string): void {
    this.snapshots.delete(cloudId);
    this.db.exec("BEGIN");
    try {
      for (const table of [
        "labs",
        "instruments",
        "calibrations",
        "measurements",
        "checks",
        "lookbacks",
      ]) {
        this.db.prepare(`DELETE FROM ${table} WHERE cloud_id = ?`).run(cloudId);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Erase signal: drops every row of one site from memory and does not reseed the sample. */
  eraseLab(cloudId: string): void {
    this.clearLab(cloudId);
  }

  resetLab(cloudId: string): void {
    this.clearLab(cloudId);
    if (this.options.seedSample !== false) this.seed(cloudId);
  }

  close(): void {
    this.snapshots.clear();
    this.stateDb.close();
    this.db.close();
  }

  private current(cloudId: string, issueKey: string): LookBackRow | undefined {
    return this.db
      .prepare(
        "SELECT issue_key, version, report FROM lookbacks WHERE cloud_id = ? AND issue_key = ? AND superseded_at IS NULL",
      )
      .get(cloudId, issueKey) as LookBackRow | undefined;
  }

  /** Marks look-backs and their failure rows superseded; call inside a transaction. */
  private supersede(cloudId: string, rows: LookBackRow[], now: string): void {
    for (const row of rows) {
      this.db
        .prepare(
          "UPDATE lookbacks SET superseded_at = ? WHERE cloud_id = ? AND issue_key = ? AND version = ?",
        )
        .run(now, cloudId, row.issue_key, row.version);
      this.db
        .prepare(
          "UPDATE calibrations SET superseded_at = ? WHERE cloud_id = ? AND id = ?",
        )
        .run(now, cloudId, failureRowId(row.issue_key, row.version));
    }
  }

  private currentOf(cloudId: string, issueKeys: string[]): LookBackRow[] {
    return issueKeys.flatMap((key) => this.current(cloudId, key) ?? []);
  }

  /** Other current look-backs whose answer the lab, as it now stands, would change. */
  private staleAfter(cloudId: string, issueKey: string): string[] {
    const others = this.db
      .prepare(
        "SELECT issue_key, version, report FROM lookbacks WHERE cloud_id = ? AND issue_key <> ? AND superseded_at IS NULL ORDER BY issue_key",
      )
      .all(cloudId, issueKey) as unknown as LookBackRow[];
    return others
      .filter((row) => {
        const stored = JSON.parse(row.report) as LookBackReport;
        const again = lookBack(
          this.labWithout(cloudId, row.issue_key),
          stored.failure,
          stored.policy,
        );
        return answer(again) !== answer(stored);
      })
      .map((row) => row.issue_key);
  }

  private seed(cloudId: string, lab: Lab = sampleLab()): void {
    const snapshot = structuredClone(lab);
    const byId = (a: { id: string }, b: { id: string }) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    const byTime = (
      a: { at: string; id: string },
      b: { at: string; id: string },
    ) => (a.at < b.at ? -1 : a.at > b.at ? 1 : byId(a, b));
    snapshot.instruments.sort(byId);
    snapshot.calibrations.sort(byTime);
    snapshot.measurements.sort(byTime);
    snapshot.checks?.sort(byTime);
    this.db.exec("BEGIN");
    try {
      const instrument = this.db.prepare(
        "INSERT INTO instruments (cloud_id, id, kind, nominal, unit, resolution) VALUES (?, ?, ?, ?, ?, ?)",
      );
      for (const i of lab.instruments)
        instrument.run(
          cloudId,
          i.id,
          i.kind,
          i.nominal ?? null,
          i.unit,
          i.resolution ?? null,
        );
      for (const c of lab.calibrations) this.insertCalibration(cloudId, c);
      const measurement = this.db.prepare(
        "INSERT INTO measurements (cloud_id, id, instrument_id, at, value, lower, upper, u, lot, customer, shipped, k, decision_rule) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const m of lab.measurements)
        measurement.run(
          cloudId,
          m.id,
          m.instrumentId,
          m.at,
          m.value,
          m.lower,
          m.upper,
          m.U,
          m.lot,
          m.customer ?? null,
          m.shipped ? 1 : 0,
          m.k ?? 2,
          canonical(m.decisionRule),
        );
      const check = this.db.prepare(
        "INSERT INTO checks (cloud_id, id, instrument_id, at, value, expanded_u, k, lower, upper, point) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const c of lab.checks ?? [])
        check.run(
          cloudId,
          c.id,
          c.instrumentId,
          c.at,
          c.value,
          c.U,
          c.k ?? 2,
          c.lower,
          c.upper,
          c.point ?? null,
        );
      this.db
        .prepare("INSERT INTO labs (cloud_id, seeded_at) VALUES (?, ?)")
        .run(cloudId, new Date().toISOString());
      this.db.exec("COMMIT");
      this.snapshots.set(cloudId, snapshot);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private insertCalibration(cloudId: string, c: Calibration): void {
    this.db
      .prepare(
        "INSERT INTO calibrations (cloud_id, id, instrument_id, at, standard_id, link, point, result, as_found, as_found_u, adjusted, k, as_left, as_left_u) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        cloudId,
        c.id,
        c.instrumentId,
        c.at,
        c.standardId ?? null,
        c.link,
        c.point ?? null,
        c.result,
        c.asFound,
        c.asFoundU,
        (c.adjusted ?? true) ? 1 : 0,
        c.k ?? 2,
        c.asLeft ?? null,
        c.asLeftU ?? null,
      );
  }
}
