import { createHash, randomUUID } from "node:crypto";
import type { Lab, LookBackReport } from "../../shared/engine.ts";
import { canonical } from "../../shared/engine.ts";
import { SAMPLE_FAILURE, sampleLab } from "../../shared/sample-lab.ts";
import { reportForCalibration } from "./core.ts";
import type { Database, MappedRecord } from "./database.ts";
import { Jira, JiraError, SAMPLE_LABEL } from "./jira.ts";
import {
  parseRecord,
  parseSettings,
  type LabRecord,
  type SiteSettings,
} from "./records.ts";

export const SAMPLE_FAILURE_ID = "CAL-REF100G-FAILED";
const identity = (record: LabRecord) => `${record.kind}:${record.data.id}`;
const identityLabel = (record: LabRecord) =>
  `asfound-${createHash("sha256").update(identity(record)).digest("hex").slice(0, 20)}`;

export function sampleRecords(): LabRecord[] {
  const lab = sampleLab();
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
        id: SAMPLE_FAILURE_ID,
        instrumentId: SAMPLE_FAILURE.instrumentId,
        at: SAMPLE_FAILURE.at,
        asFound: SAMPLE_FAILURE.asFound,
        asFoundU: SAMPLE_FAILURE.asFoundU,
        k: SAMPLE_FAILURE.k,
        link: "relative",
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
  | "isResetting"
  | "setResetting"
  | "listRecords"
  | "putRecord"
  | "deleteRecord"
  | "listMeasurements"
  | "putMeasurements"
  | "listChecks"
  | "putChecks"
  | "getRun"
  | "saveRun"
  | "putResults"
  | "acquireLease"
  | "releaseLease"
  | "reset"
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

function calibrationIssues(records: MappedRecord[]): string[] {
  return records.flatMap((entry) =>
    entry.record.kind === "calibration" && entry.issueId ? [entry.issueId] : [],
  );
}

export class LabService {
  constructor(
    private readonly db: Notebook,
    private readonly jira: Jira,
    private readonly registerNotebook?: (
      site: string,
      projectId: string,
      revision: string | null,
    ) => Promise<void>,
  ) {}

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
        records.length &&
        previous &&
        (previous.projectId !== settings.projectId ||
          previous.issueTypeId !== settings.issueTypeId ||
          previous.linkTypeId !== settings.linkTypeId ||
          previous.recordsMode !== settings.recordsMode)
      )
        throw new Error(
          "Reset the existing sample before changing its space, types or record storage mode.",
        );
      if (previous && previous.projectId !== settings.projectId)
        await this.registerNotebook?.(site, previous.projectId, null);
      await this.registerNotebook?.(site, settings.projectId, null);
      await this.jira.invalidateNotebook(calibrationIssues(records));
      await this.db.saveSettings(site, settings);
      await this.publishNotebook(site, settings);
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  async createSample(
    site: string,
  ): Promise<{ done: boolean; message: string; failureIssueKey?: string }> {
    const owner = randomUUID();
    if (!(await this.db.acquireLease(site, "sample", owner, 300)))
      throw new Error(
        "Sample setup is already running. Retry after it finishes.",
      );
    try {
      const settings = await this.settings(site);
      if (await this.db.isResetting(site))
        throw new Error("Finish the sample reset before creating it again.");
      const existing = await this.db.listRecords(site);
      await this.registerNotebook?.(site, settings.projectId, null);
      await this.jira.invalidateNotebook(calibrationIssues(existing));
      const records = sampleRecords();
      const next = records.find(
        (record) =>
          !existing.some(
            (entry) =>
              identity(entry.record) === identity(record) && entry.ready,
          ),
      );
      if (next) {
        const previous = existing.find(
          (entry) => identity(entry.record) === identity(next),
        );
        const mirror =
          settings.recordsMode === "jira" ||
          next.kind === "lot" ||
          (next.kind === "calibration" && next.data.result === "fail");
        let issueId = previous?.issueId;
        let issueKey = previous?.issueKey;
        if (mirror && !issueId) {
          const found = await this.jira.findSample(
            settings.projectId,
            identityLabel(next),
          );
          if (found) {
            const recovered = parseRecord(found.properties?.asfound);
            if (
              identity(recovered) !== identity(next) ||
              found.fields.project.id !== settings.projectId ||
              !found.fields.labels.includes(SAMPLE_LABEL)
            )
              throw new Error(
                "A sample identity is already used by another work item. Resolve it before retrying setup.",
              );
            issueId = found.id;
            issueKey = found.key;
          } else {
            if (previous)
              throw new Error(
                "A previous work-item create has an unknown outcome. Wait for Jira search to index it and retry Create sample lab before resetting.",
              );
            await this.db.putRecord(site, next);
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
                [400, 401, 403, 422].includes(error.status)
              )
                await this.db.deleteRecord(site, next.kind, next.data.id);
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
        };
      }
      const lab = sampleLab();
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
        (entry) => entry.record.data.id === SAMPLE_FAILURE_ID,
      );
      await this.publishNotebook(site, settings);
      return {
        done: true,
        message: `${records.length} records and ${lab.measurements.length} measurements ready. The failed calibration is ready for look-back.`,
        failureIssueKey: failure?.issueKey,
      };
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  async resetSample(site: string): Promise<{ done: boolean; message: string }> {
    const owner = randomUUID();
    if (!(await this.db.acquireLease(site, "sample", owner, 300)))
      throw new Error("Sample setup or reset is already running.");
    try {
      const settings = await this.settings(site);
      const existing = await this.db.listRecords(site);
      const expected = new Set(sampleRecords().map(identity));
      if (existing.some((entry) => !expected.has(identity(entry.record))))
        throw new Error(
          "Reset stopped: the notebook contains records outside this sample.",
        );
      if (existing.some((entry) => !entry.issueId && !entry.ready))
        throw new Error(
          "Reset stopped: a work-item create has an unknown outcome. Retry Create sample lab to recover its issue id before resetting.",
        );
      await this.registerNotebook?.(site, settings.projectId, null);
      await this.jira.invalidateNotebook(calibrationIssues(existing));
      await this.db.setResetting(site, true);
      const next = existing.at(-1);
      if (next) {
        if (next.issueId)
          await this.jira.removeSample(next.issueId, next.record);
        await this.db.deleteRecord(site, next.record.kind, next.record.data.id);
        return {
          done: false,
          message: `Reset ${next.record.kind} ${next.record.data.id}.`,
        };
      }
      await this.db.reset(site);
      return { done: true, message: "Sample lab reset. Settings retained." };
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  private async publishNotebook(
    site: string,
    settings: SiteSettings,
  ): Promise<void> {
    const [records, measurements, checks] = await Promise.all([
      this.db.listRecords(site),
      this.db.listMeasurements(site),
      this.db.listChecks(site),
    ]);
    const sample = sampleLab();
    if (
      records.some((entry) => !entry.ready) ||
      sampleRecords().some(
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
    const register = this.registerNotebook;
    await this.jira.publishNotebook(
      calibrationIssues(records),
      { settings, records, measurements, checks },
      register
        ? (revision) => register(site, settings.projectId, revision)
        : undefined,
    );
  }

  private async lab(site: string, settings: SiteSettings): Promise<Lab> {
    const mappings = await this.db.listRecords(site);
    if (!mappings.length || mappings.some((entry) => !entry.ready))
      throw new Error(
        "Finish creating the sample lab before running a look-back.",
      );
    const items = await Promise.all(
      mappings.map(async (entry) => {
        if (settings.recordsMode === "forge-storage")
          return { record: entry.record, issue: undefined };
        if (!entry.issueId)
          throw new Error("A lab record has no Jira work item.");
        const issue = await this.jira.issue(entry.issueId);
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
        canonical(specification.decisionRule) !== canonical(row.decisionRule)
      )
        throw new Error(
          `Lot ${row.lot} specification conflicts with recorded release evidence. Repair the lot specification or its measurement records before running.`,
        );
      row.customer = lot.record.data.customer;
      row.shipped = lot.record.data.shipped;
    }
    const sample = sampleLab();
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
    return lab;
  }

  async run(
    site: string,
    issueId: string,
  ): Promise<LookBackReport | undefined> {
    const owner = randomUUID();
    if (!(await this.db.acquireLease(site, "sample", owner, 300)))
      throw new Error(
        "Lab setup or another look-back is running; retry shortly.",
      );
    try {
      const settings = await this.db.getSettings(site);
      if (!settings || (await this.db.isResetting(site))) return undefined;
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
      )
        return undefined;
      const lab = await this.lab(site, settings);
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
      )
        return undefined;
      const report = reportForCalibration(lab, calibration, settings.policy);
      const previous = await this.db.getRun(site, issueId, report.hash);
      if (!previous) {
        await this.db.putResults(site, issueId, report);
        await this.db.saveRun(site, issueId, report);
      }
      const evidence = {
        hash: report.hash,
        policy: report.policy,
        counts: report.counts,
        lots: report.lots,
        customers: report.customers,
        assumptions: report.assumptions,
      };
      if (
        canonical(issue.properties?.["asfound-lookback"]) !==
        canonical(evidence)
      )
        await this.jira.setEvidence(issueId, evidence);
      if (settings.writeBack === "system" && !previous?.commentId) {
        const text = summary(report);
        const found = await this.jira.findComment(issueId, text);
        const commentId = found ?? (await this.jira.comment(issueId, text));
        await this.db.saveRun(site, issueId, report, commentId);
      }
      return report;
    } finally {
      await this.db.releaseLease(site, "sample", owner);
    }
  }

  async reconcile(site: string): Promise<void> {
    const records = await this.db.listRecords(site);
    for (const entry of records) {
      if (entry.record.kind === "calibration" && entry.issueId)
        await this.run(site, entry.issueId);
    }
  }
}

function summary(report: LookBackReport): string {
  return [
    `Computed evidence; disposition by a qualified person. Policy: ${report.policy}.`,
    `${report.counts["still conforms"]} still conform; ${report.counts["now fails"]} now fail; ${report.counts.indeterminate} indeterminate.`,
    `Failure: ${report.failure.instrumentId}, ${report.failure.at}, as-found ${report.failure.asFound}, U ${report.failure.asFoundU}, k ${report.failure.k ?? 2}.`,
    `Lots: ${report.lots.map((lot) => `${lot.lot}: ${lot.verdict} (${lot.measurements})`).join("; ")}.`,
    ...report.assumptions,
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
