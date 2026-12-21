import { APP_ERROR_CODE, appError, engineCalculation } from "./app-error.ts";
import api, { assumeTrustedRoute, getAppContext } from "@forge/api";
import { makeResolver, type Request } from "@forge/resolver";
import { randomUUID } from "node:crypto";
import { createAgentActions } from "./actions.ts";
import { createAmendmentPreview, exchangedLab } from "./amend.ts";
import { createCaseHandlers } from "./case-import.ts";
import { createAgentHandler, readOnlyJira } from "./mcp.ts";
import { codeVersionOf } from "./build-stamp.ts";
import type { LookBackReport } from "../../shared/engine.ts";
import {
  DEFAULT_SAMPLE_ID,
  MASS_V3_CORRECTIONS,
  SAMPLES,
  SELECTABLE_SAMPLES,
  type SampleId,
} from "../../shared/sample-lab.ts";
import { reportForCalibration } from "./core.ts";
import { Database, StoragePendingError, type MappedRecord } from "./database.ts";
import { Jira, JiraError, PRIVATE_LOT_CUSTOMER } from "./jira.ts";
import { createPrivacyHandler } from "./privacy.ts";
import { createFreshSpace, recoverFreshSpaceReceipt, type FreshSpaceDependencies } from "./space-create.ts";
import {
  caseReviewRefusalMessage,
  ContainmentService,
  FIXTURE_HOLDER,
  FIXTURE_HOLD_LOT,
  REFRESH_RELEASE_CHECK,
  RELEASE_APPROVAL_REQUIRED,
  type ReleaseCheckTarget,
} from "./containment.ts";
import { onsetKey } from "./onset-key.ts";
import {
  sweepReleasedLots,
  type ReleaseSweepJira,
  type ReleaseSweepStore,
} from "./release-sweep.ts";
import { WorkflowSetup, type WorkflowPreflight, type WorkflowSetupInput } from "./workflow.ts";
import { ReleaseValidatorPayloadError, releaseValidatorIds } from "./jira-shapes.ts";
import { configuredSample, sampleInputsReady, SetupSelfTest, type SetupResult } from "./setup.ts";
import {
  isReleaseStatus,
  LEGACY_RELEASE_STATUS,
  SETTINGS_CHANGED,
  parseMeasurement,
  parseRecord,
  parseSettings,
  type SiteSettings,
} from "./records.ts";
import {
  eventIssueId,
  labView,
  LabService,
  legacyResetGeneration,
  orderForCalculation,
  sampleOf,
  sampleRecords,
  sameReleaseScope,
  SETUP_REQUIRED,
  settingsVersion,
  WRITE_LEASE_SECONDS,
  type FullEvidence,
  type GraphRelation,
} from "./service.ts";

import {
  authorizeLabRead,
  evidenceError,
  EvidenceUnavailable,
  readAppContext,
  requireEvidenceBrowse,
  sdkCall,
  sanitizeReply,
  trustedSite,
  type InstallationContext,
} from "./read-auth.ts";
export { trustedSite } from "./read-auth.ts";

const runtimeContext = () => readAppContext(getAppContext);
let loggedCodeVersion = false;

type Context = Record<string, unknown>;
const operationId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
/** The sample look-back after a reading exchange, computed in memory. */
export interface CorrectionTrial {
  /** The two readings whose recorded values are exchanged, in request order when selected. */
  exchange: [string, string];
  report: LookBackReport;
}
/** The Configure page's read-only sample look-back, computed in memory without SQL or Jira writes. */
export interface InvestigationPreview {
  sample: "mass-v3";
  measurements: number;
  /** Unit of the sample's failed instrument, shown beside the as-found reading. */
  unit: string;
  report: LookBackReport;
  /** The same in-memory sample after its reading exchange, by the exchange preview's logic. */
  correction: CorrectionTrial;
}
interface AdminDependencies {
  db: Pick<
    Database,
    | "ensureSchema"
    | "getSettings"
    | "saveSettings"
    | "getSampleChoice"
    | "getSampleOperation"
    | "getContainment"
    | "isResetting"
    | "listRecords"
    | "listMeasurements"
    | "listChecks"
    | "acquireLease"
    | "releaseLease"
  > &
    Partial<Pick<Database, "lotCustomerConflicts">>;
  jira: Pick<Jira, "projects" | "project" | "linkTypes">;
  user: Pick<Jira, "requireAdmin" | "requirePermission" | "issue">;
  service: Pick<
    LabService,
    "configure" | "createSample" | "resetSample" | "run"
  >;
  freshSpace?: FreshSpaceDependencies;
  appContext(): InstallationContext;
  recordsMode: SiteSettings["recordsMode"];
  /** The samples Create offers. */
  selectable: readonly SampleId[];
  prepareStorage(): Promise<void>;
  preflightWorkflow(settings: SiteSettings): Promise<WorkflowPreflight>;
  installGate(site: string, settings: SiteSettings): Promise<{ message: string; releaseStatusIds?: string[] }>;
  verifyGate?(site: string, access: Awaited<ReturnType<typeof authorizeLabRead>> & {
    settings: SiteSettings;
  }, target: ReleaseCheckTarget): Promise<{ verified: boolean; message: string }>;
  selfTest(site: string, verifyMappings: (settings: SiteSettings, records: MappedRecord[]) => Promise<void>): Promise<SetupResult>;
  resetItemRetired?(id: string): Promise<boolean>;
  legacyLotCustomer?: LabService["legacyLotCustomer"];
}

function payloadObject(value: unknown): Context {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw appError(APP_ERROR_CODE, "Invalid request.");
  return value as Context;
}

function sanitizeHandlerReplies(
  handlers: Record<string, (request: Request<unknown>) => Promise<unknown>>,
) {
  return Object.fromEntries(
    Object.entries(handlers).map(([name, handler]) => [
      name,
      async (request: Request<unknown>) => sanitizeReply(await handler(request)),
    ]),
  );
}

function failureReply(error: unknown) {
  error = evidenceError(error);
  return {
    ok: false,
    ...(error instanceof StoragePendingError
      ? {
          pending: "storage",
          ...(error.retryAfterSeconds !== undefined
            ? { retryAfterSeconds: error.retryAfterSeconds }
            : {}),
        }
      : {}),
    error:
      error instanceof Error
        ? error.message
        : "The operation failed. Retry the action.",
  };
}

export function createAdminResolver(dependencies: AdminDependencies) {
  const handlers: Record<
    string,
    (request: Request<unknown>) => Promise<unknown>
  > = {};
  function define<T>(
    name: string,
    operation: (site: string, payload: unknown, started: number) => Promise<T>,
  ) {
    handlers[name] = async ({ context, payload }) => {
      const started = Date.now();
      try {
        await dependencies.user.requireAdmin();
        const site = trustedSite(context, readAppContext(dependencies.appContext));
        const value = await operation(site, payload, started);
        return { ok: true, value };
      } catch (error: unknown) {
        return failureReply(error);
      }
    };
  }

  async function configuredAccess(site: string) {
    const settings = await dependencies.db.getSettings(site);
    if (!settings) throw new EvidenceUnavailable();
    return {
      settings,
      ...await authorizeLabRead(
        dependencies.db, dependencies.user, site, settings,
      ),
    };
  }

  async function resetSample(site: string, request: { generation: string } | { operation: string }) {
    const settings = await dependencies.db.getSettings(site);
    if (!settings) throw new EvidenceUnavailable();
    await requireEvidenceBrowse(dependencies.user, settings.projectId);
    const value = await dependencies.service.resetSample(
      site,
      request,
      async (current: SiteSettings, records: MappedRecord[]) => {
        if (current.projectId !== settings.projectId) throw new EvidenceUnavailable();
        const access = await authorizeLabRead(
          { listRecords: async () => records }, dependencies.user, site, current,
          undefined, false, dependencies.resetItemRetired,
        );
        return access.records.length !== records.length;
      },
    );
    return value.done ? value : { ...value, message: "Sample reset is in progress." };
  }

  const { freshSpace } = dependencies;
  define("bootstrap", async (site, payload) => {
    await dependencies.db.ensureSchema("cases");
    const settings = await dependencies.db.getSettings(site);
    const samples = dependencies.selectable.map((id) => ({
      id,
      name: SAMPLES[id].name,
    }));
    if (!settings) {
      const [projects, linkTypes, recoveredProject] = await Promise.all([
        dependencies.jira.projects(),
        dependencies.jira.linkTypes(),
        freshSpace && payload && typeof payload === "object" &&
          "recoverFreshSpace" in payload && payload.recoverFreshSpace === true
          ? recoverFreshSpaceReceipt(freshSpace, site)
          : undefined,
      ]);
      return {
        settings: null,
        settingsVersion: null,
        projects,
        ...(recoveredProject ? { recoveredProject } : {}),
        linkTypes,
        recordsMode: dependencies.recordsMode,
        sample: { count: 0, ready: false, id: DEFAULT_SAMPLE_ID },
        samples,
        defaultSample: DEFAULT_SAMPLE_ID,
        failure: null,
      };
    }
    await requireEvidenceBrowse(dependencies.user, settings.projectId);
    // Read the token before the mappings so a concurrent replacement cannot
    // supply a newer generation for a previously displayed lab.
    const generation = await dependencies.db.getSampleOperation(site, true);
    const resetting = await dependencies.db.isResetting(site);
    const { records, mappedRecords, issues } = await authorizeLabRead(
      dependencies.db, dependencies.user, site, settings,
      undefined, false, dependencies.resetItemRetired,
    );
    const resetRequired = !resetting && records.length !== mappedRecords.length;
    const [
      projects,
      linkTypes,
      measurements,
      checks,
      choice,
      operation,
      savedConflicts,
    ] = await Promise.all([
      dependencies.jira.projects(),
      dependencies.jira.linkTypes(),
      dependencies.db.listMeasurements(site),
      dependencies.db.listChecks(site),
      dependencies.db.getSampleChoice(site),
      dependencies.db.getSampleOperation(site),
      dependencies.db.lotCustomerConflicts?.(site),
    ]);
    if (!projects.some(({ id }) => id === settings.projectId)) {
      const { id, key, name, projectTypeKey } = await dependencies.jira.project(settings.projectId);
      if (id !== settings.projectId || projectTypeKey !== "software" || !key || !name)
        throw new EvidenceUnavailable();
      projects.push({ id, key, name, projectTypeKey });
    }
    // Identities only: customer names stay behind the EDIT_ISSUES-gated resolver.
    const lotCustomerConflicts = records.flatMap((entry) => {
      if (entry.record.kind !== "lot" || !entry.issueId) return [];
      const raw = (issues.get(entry.issueId)?.properties?.asfound as
        { data?: { customer?: unknown } } | undefined)?.data?.customer;
      return savedConflicts?.has(entry.issueId) ||
        (settings.recordsMode === "jira" && typeof raw === "string" &&
          raw !== PRIVATE_LOT_CUSTOMER && raw !== entry.record.data.customer)
        ? [{ issueId: entry.issueId, issueKey: entry.issueKey, lotId: entry.record.data.id }]
        : [];
    });
    const creating = operation !== undefined;
    const sample = configuredSample(choice, records);
    const failure = records.find(
      (entry) =>
        entry.record.kind === "calibration" &&
        entry.record.data.id === sample.failureId &&
        entry.ready,
    );
    const ready =
      !creating &&
      !resetting &&
      !resetRequired &&
      sampleInputsReady(sample, records, measurements, checks);
    let optionalSetup = false;
    if (ready && generation && sample === SAMPLES["mass-v3"]) {
      const lot = records.find(({ record }) => record.kind === "lot" && record.data.id === FIXTURE_HOLD_LOT);
      if (lot?.issueId) {
        const [state, onset] = await Promise.all([
          dependencies.db.getContainment(site, lot.issueId),
          dependencies.db.getContainment(site, onsetKey(sample.failureId)),
        ]);
        const hold = state?.hold;
        optionalSetup = !hold || (hold.by === FIXTURE_HOLDER && !hold.ready && !hold.signer) || !onset?.onset;
      }
    }
    return {
      settings,
      settingsVersion: settingsVersion(settings),
      projects,
      linkTypes,
      recordsMode: dependencies.recordsMode,
      sample: {
        count: records.length,
        ready,
        ...(optionalSetup ? { optionalSetup } : {}),
        ...(creating ? { creating } : {}),
        ...(resetting ? { resetting } : {}),
        ...(resetRequired ? { resetRequired } : {}),
        ...(operation && operation === generation && !resetting && !resetRequired
          ? { operation }
          : {}),
        ...(resetting && generation
          ? { resetOperation: generation }
          : mappedRecords.length || creating || resetting
            ? { generation: generation ?? legacyResetGeneration(mappedRecords) }
            : {}),
        id: (Object.keys(SAMPLES) as SampleId[]).find(
          (id) => SAMPLES[id] === sample,
        ),
      },
      samples,
      defaultSample: DEFAULT_SAMPLE_ID,
      failure: failure?.issueId
        ? { id: failure.issueId, key: failure.issueKey }
        : null,
      lotCustomerConflicts,
    };
  });
  define("prepareStorage", async () => {
    await dependencies.prepareStorage();
    return {};
  });
  define("projectDetails", async (_site, input) => {
    const payload = payloadObject(input);
    if (
      typeof payload.projectId !== "string" ||
      !/^\d+$/.test(payload.projectId)
    )
      throw appError(APP_ERROR_CODE, "Choose a software space.");
    await requireEvidenceBrowse(dependencies.user, payload.projectId);
    const project = await dependencies.jira.project(payload.projectId);
    if (project.id !== payload.projectId || project.projectTypeKey !== "software")
      throw new EvidenceUnavailable();
    return {
      issueTypes: (project.issueTypes ?? []).filter((entry) => !entry.subtask),
    };
  });
  if (freshSpace)
    define("createProject", async (site, input) => {
      if (Object.keys(payloadObject(input)).length !== 0)
        throw appError(APP_ERROR_CODE, "Create a Jira space from Configure.");
      return { project: await createFreshSpace(freshSpace, site) };
    });
  define("saveSettings", async (site, input, started) => {
    const { settingsVersion: expectedVersion, ...payload } = payloadObject(input);
    if (typeof payload.projectId !== "string" || !/^\d+$/.test(payload.projectId))
      throw appError(APP_ERROR_CODE, "Choose a software space.");
    const current = await dependencies.db.getSettings(site);
    if (current && current.projectId !== payload.projectId)
      await requireEvidenceBrowse(dependencies.user, payload.projectId);
    await authorizeLabRead(dependencies.db, dependencies.user, site, {
      projectId: current?.projectId ?? payload.projectId,
    });
    if (expectedVersion === undefined)
      throw appError(APP_ERROR_CODE, "Configure was updated. Reload the page before saving.");
    if (expectedVersion !== null && typeof expectedVersion !== "string")
      throw appError(APP_ERROR_CODE, SETTINGS_CHANGED);
    if (expectedVersion !== settingsVersion(current)) throw appError(APP_ERROR_CODE, SETTINGS_CHANGED);
    await dependencies.service.configure(
      site,
      { ...payload, recordsMode: dependencies.recordsMode },
      dependencies.recordsMode,
      expectedVersion,
      started,
    );
    return { message: "Settings saved." };
  });
  define("preflightWorkflow", async (_site, input) => {
    const settings = parseSettings({ ...payloadObject(input), recordsMode: dependencies.recordsMode });
    await requireEvidenceBrowse(dependencies.user, settings.projectId);
    return dependencies.preflightWorkflow(settings);
  });
  define("previewInvestigation", async (_site, input) => {
    const { exchange: requestedExchange, ...rest } = payloadObject(input);
    if (Object.keys(rest).length !== 0)
      throw appError(APP_ERROR_CODE, "Invalid request.");
    const sample = SAMPLES["mass-v3"];
    const lab = sample.lab();
    const failure = sampleRecords(sample).find(
      (record) => record.kind === "calibration" && record.data.id === sample.failureId,
    );
    if (failure?.kind !== "calibration")
      throw appError(APP_ERROR_CODE, "The mass-v3 sample has no failed calibration.");
    orderForCalculation(lab);
    // "step" is the sample's default policy; the preview reads no saved settings.
    const report = engineCalculation(reportForCalibration, lab, failure.data, "step");
    const instrument = lab.instruments.find(
      (entry) => entry.id === report.failure.instrumentId,
    );
    if (!instrument) throw appError(APP_ERROR_CODE, "The mass-v3 sample instrument is missing.");
    const exchange = requestedExchange === undefined
      ? [MASS_V3_CORRECTIONS[0][0], MASS_V3_CORRECTIONS[1][0]]
      : requestedExchange;
    // The saved sample lab holds its failed calibration; the exchange preview reads it the same way.
    const sourceLab = { ...lab, calibrations: [...lab.calibrations, failure.data] };
    orderForCalculation(sourceLab);
    const correctedLab = engineCalculation(
      exchangedLab,
      { lab: sourceLab, failures: [{ id: sample.failureId }], settings: { policy: "step" } },
      exchange,
    );
    return {
      sample: "mass-v3",
      measurements: lab.measurements.length,
      unit: instrument.unit,
      report,
      correction: {
        // exchangedLab validates the two IDs before this reply.
        exchange: exchange as [string, string],
        report: engineCalculation(reportForCalibration, correctedLab, failure.data, "step"),
      },
    } satisfies InvestigationPreview;
  });
  define("createSample", async (site, input) => {
    const { sample, operation, projectId, repair, pauseAfterEvidence, optionalSetup } = payloadObject(input);
    if (
      (pauseAfterEvidence !== undefined && pauseAfterEvidence !== true) ||
      (optionalSetup !== undefined && (optionalSetup !== true || operation === undefined || pauseAfterEvidence))
    )
      throw appError(APP_ERROR_CODE, "Invalid sample setup request.");
    async function verifyProgress(
      value: Awaited<ReturnType<LabService["createSample"]>>,
      verifyRecords: Awaited<ReturnType<typeof configuredAccess>>["verifyRecords"],
    ) {
      const records = await dependencies.db.listRecords(site);
      await verifyRecords(records);
      return value;
    }
    if (operation !== undefined) {
      if (
        sample !== undefined ||
        projectId !== undefined ||
        repair !== undefined ||
        typeof operation !== "string" ||
        !operationId.test(operation)
      )
        throw appError(APP_ERROR_CODE,
          "Invalid sample continuation. Reload to check the current sample.",
        );
      const { settings, verifyRecords, verifySnapshot } = await configuredAccess(site);
      const check = await dependencies.preflightWorkflow(settings);
      if (!check.compatible) throw appError(APP_ERROR_CODE, check.message);
      const value = await dependencies.service.createSample(site, undefined, {
        operation,
        ...(pauseAfterEvidence ? { pauseAfterEvidence } : {}),
        ...(optionalSetup ? { optionalSetup } : {}),
      }, verifySnapshot, settingsVersion(settings));
      return verifyProgress(value, verifyRecords);
    }
    if (
      typeof sample !== "string" ||
      !dependencies.selectable.some((id) => id === sample)
    )
      throw appError(APP_ERROR_CODE, "Choose a listed sample.");
    if (typeof projectId !== "string" || !/^\d+$/.test(projectId))
      throw appError(APP_ERROR_CODE, "Reload to confirm the saved software space.");
    const { settings, verifyRecords, verifySnapshot } = await configuredAccess(site);
    if (projectId !== settings.projectId) throw new EvidenceUnavailable();
    const check = await dependencies.preflightWorkflow(settings);
    if (!check.compatible) throw appError(APP_ERROR_CODE, check.message);
    const value = await dependencies.service.createSample(site, SAMPLES[sample as SampleId], {
      projectId,
      repair: repair === true,
      ...(pauseAfterEvidence ? { pauseAfterEvidence } : {}),
    }, verifySnapshot, settingsVersion(settings));
    return verifyProgress(value, verifyRecords);
  });
  define("installReleaseGate", async (site) => {
    const { settings } = await configuredAccess(site);
    const result = await dependencies.installGate(site, settings);
    if (result.releaseStatusIds !== undefined) {
      const owner = randomUUID();
      if (!(await dependencies.db.acquireLease(site, "sample", owner, WRITE_LEASE_SECONDS)))
        throw appError(APP_ERROR_CODE, "Another lab operation is running. Retry shortly.");
      try {
        const current = await dependencies.db.getSettings(site);
        if (
          current &&
          (settingsVersion(current) === settingsVersion(settings) ||
            sameReleaseScope(current, settings))
        )
          await dependencies.db.saveSettings(site, {
            ...current,
            // At most 50 ids are stored; overflow release statuses fall back to their names.
            releaseStatusIds: result.releaseStatusIds.slice(0, 50),
          });
      } finally {
        await dependencies.db.releaseLease(site, "sample", owner);
      }
    }
    return result;
  });
  define("verifyReleaseGate", async (site, input) => {
    const access = await configuredAccess(site);
    if (!dependencies.verifyGate)
      throw appError(APP_ERROR_CODE, "Release verification is unavailable.");
    const { generation, projectId, issueTypeId, releaseStatus } = payloadObject(input);
    if (
      typeof generation !== "string" || !(operationId.test(generation) || /^[a-f0-9]{64}$/.test(generation)) ||
      typeof projectId !== "string" || !/^\d+$/.test(projectId) ||
      typeof issueTypeId !== "string" || !/^\d+$/.test(issueTypeId) ||
      typeof releaseStatus !== "string" || !releaseStatus.trim() || releaseStatus.length > 255
    ) throw appError(APP_ERROR_CODE, REFRESH_RELEASE_CHECK);
    return dependencies.verifyGate(site, access, { generation, projectId, issueTypeId, releaseStatus });
  });
  define(
    "selfTest",
    async (site) => {
      const settings = await dependencies.db.getSettings(site);
      const access = settings && await authorizeLabRead(dependencies.db, dependencies.user, site, settings);
      return dependencies.selfTest(site, async (current, records) => {
        const authorized = access && settings?.projectId === current.projectId
          ? access
          : await authorizeLabRead(dependencies.db, dependencies.user, site, current);
        await authorized.verifyRecords(records);
      });
    },
  );
  define("resetSample", async (site, input) => {
    const { confirmation, generation, operation } = payloadObject(input);
    if (operation !== undefined) {
      if (
        confirmation !== undefined || generation !== undefined ||
        typeof operation !== "string" || !operationId.test(operation)
      )
        throw appError(APP_ERROR_CODE,
          "Invalid reset continuation. Reload to check the current sample.",
        );
      return resetSample(site, { operation });
    }
    if (confirmation !== "RESET")
      throw appError(APP_ERROR_CODE, "Type RESET to confirm sample deletion.");
    if (
      typeof generation !== "string" ||
      (!operationId.test(generation) && !/^[0-9a-f]{64}$/.test(generation))
    )
      throw appError(APP_ERROR_CODE,
        "Reload to confirm the current sample lab before resetting it.",
      );
    return resetSample(site, { generation });
  });
  define("runLookBack", async (site, _input, started) => {
    const { records, verifySnapshot } = await configuredAccess(site);
    const failure = records.find(
      (entry) =>
        entry.record.kind === "calibration" &&
        entry.record.data.id === sampleOf(records).failureId &&
        entry.ready,
    );
    if (!failure?.issueId)
      throw appError(APP_ERROR_CODE, "Create the sample lab before running its look-back.");
    const report = await dependencies.service.run(
      site,
      failure.issueId,
      verifySnapshot,
      false,
      started,
    );
    if (!report)
      throw appError(APP_ERROR_CODE,
        "The sample calibration is not ready for look-back. Finish creating the sample and retry.",
      );
    return { counts: report.counts, policy: report.policy, hash: report.hash };
  });
  define("legacyLotCustomer", async (site, input, started) => {
    const { issueId, use, version } = payloadObject(input);
    if (typeof issueId !== "string" || !/^\d{1,20}$/.test(issueId)) throw new EvidenceUnavailable();
    if (!dependencies.legacyLotCustomer) throw appError(APP_ERROR_CODE, "Legacy lot customer review is unavailable.");
    const authorize = async (projectId: string, id: string) => {
      await requireEvidenceBrowse(dependencies.user, projectId);
      await dependencies.user.requirePermission(projectId, "EDIT_ISSUES", id);
      return dependencies.user.issue(id);
    };
    if (use === undefined && version === undefined)
      return (
        (await dependencies.legacyLotCustomer(site, issueId, authorize, undefined, started)) ?? null
      );
    if ((use !== "jira" && use !== "sql") || typeof version !== "string" || !/^[a-f0-9]{64}$/.test(version))
      throw appError(APP_ERROR_CODE, "Choose a customer source from the current lot customer conflict.");
    await dependencies.legacyLotCustomer(site, issueId, authorize, { use, version }, started);
    return { resolved: true };
  });
  const resolve = makeResolver(sanitizeHandlerReplies(handlers));
  const handle: typeof resolve = (request, runtime) => {
    const { call } = request;
    // The Forge resolver normalizes falsy payloads to {} before the admin handler runs.
    if (call.functionKey === "previewInvestigation" && call.payload !== undefined && !call.payload)
      return resolve({ ...request, call: { ...call, payload: [] } }, runtime);
    return resolve(request, runtime);
  };
  return handle;
}

interface LabDependencies {
  db: Pick<Database, "getSettings" | "listRecords">;
  readDb: Pick<Database, "getSettings" | "listRecords">;
  readService: Pick<LabService, "whatIf" | "investigationContext">;
  user: Pick<Jira, "requirePermission" | "issue" | "evidenceHandoff" | "evidenceComment" | "evidenceReceipts"> &
    Partial<Pick<Jira, "callerInGroup">>;
  service: Pick<
    LabService,
    | "snapshot"
    | "panel"
    | "storedInput"
    | "storedComputed"
    | "saveRecord"
    | "saveMeasurements"
    | "acceptCheckProposal"
  >;
  appContext(): InstallationContext;
  containment: Pick<
    ContainmentService,
    "snapshot" | "hold" | "draftNotice" | "recoverNotice" | "sign"
  > &
    Partial<Pick<ContainmentService, "workflowProtection" | "proposeOnset" | "approveOnset" | "withdrawNotice" | "clearStaleHold">>;
  previewAmendment?: (request: Request<unknown>) => Promise<unknown>;
  caseHandlers?: ReturnType<typeof createCaseHandlers>;
  /** Advances cold Forge SQL preparation when the Lab or panel retry loop asks. */
  prepareStorage?(): Promise<void>;
}

function contextId(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || !("id" in value)) return undefined;
  return typeof value.id === "string" && /^\d+$/.test(value.id)
    ? value.id
    : undefined;
}

const validatorMessages = new Set([
  "Invalid request.",
  "Invalid workflow invocation",
  "The Jira installation context could not be verified. Reload the page and retry.",
  "The requested evidence is unavailable.",
  "Lab setup or another operation is running; retry shortly.",
]);
const storagePendingMessage =
  /^(Preparing lab storage for first use: \d+ of \d+ steps are ready\. Retry continues setup\.|Finishing lab storage setup\. Retry continues setup\.)( Forge SQL DDL cooldown active \(\d+ s\)\.)?$/;

/** Allow only fixed app messages or a Jira HTTP status; withhold all other text. */
function validatorErrorDetail(error: unknown): string {
  if (error instanceof JiraError) return `HTTP ${error.status}`;
  if (error instanceof Error) {
    if (error instanceof ReleaseValidatorPayloadError) return error.message;
    if (validatorMessages.has(error.message)) return error.message;
    if (
      error instanceof StoragePendingError &&
      storagePendingMessage.test(error.message)
    )
      return error.message;
  }
  return "message withheld";
}

export function createLabResolver(dependencies: LabDependencies) {
  const handlers: Record<
    string,
    (request: Request<unknown>) => Promise<unknown>
  > = {};
  for (const name of [
    "labSnapshot",
    "panelSnapshot",
    "storedEvidence",
    "saveRecord",
    "saveMeasurements",
    "holdLot",
    "draftNotice",
    "recoverNotice",
    "withdrawNotice",
    "signRelease",
    "proposeOnset",
    "approveOnset",
    "whatIf",
    "onsetCandidates",
    "acceptCheckProposal",
    "clearStaleHold",
  ]) {
    handlers[name] = async ({ context, payload }) => {
      const started = Date.now();
      try {
        const site = trustedSite(context, readAppContext(dependencies.appContext));
        const actor = context.accountId;
        if (
          typeof actor !== "string" ||
          !/^[A-Za-z0-9:-]{1,128}$/.test(actor) ||
          ["unknown", FIXTURE_HOLDER, "asfound-erased-holder"].includes(actor)
        )
          throw new EvidenceUnavailable();
        const readOnly = name === "whatIf" || name === "onsetCandidates";
        const database = readOnly ? dependencies.readDb : dependencies.db;
        const extension = payloadObject(context.extension);
        const isContainment = [
          "holdLot",
          "draftNotice",
          "recoverNotice",
          "withdrawNotice",
          "signRelease",
        ].includes(name);
        const isOnset = name === "proposeOnset" || name === "approveOnset";
        // Hold, Approve and Clear stale hold from a lot's own panel name the source calibration.
        const lotSource = name === "clearStaleHold" ||
          ((name === "holdLot" || name === "signRelease") && payload != null &&
            payloadObject(payload).calibrationIssueId !== undefined);
        const issueScoped =
          lotSource ||
          name === "panelSnapshot" ||
          name === "storedEvidence" ||
          readOnly ||
          name === "acceptCheckProposal" ||
          isContainment ||
          isOnset;
        const investigation = readOnly || name === "acceptCheckProposal";
        const investigationInput = investigation
          ? payloadObject(payload)
          : undefined;
        const selectedIssue =
          typeof investigationInput?.issueId === "string" &&
          /^\d+$/.test(investigationInput.issueId)
            ? investigationInput.issueId
            : undefined;
        const contextIssue = contextId(extension.issue);
        if (
          investigation &&
          investigationInput?.issueId !== undefined &&
          contextIssue &&
          selectedIssue !== contextIssue
        )
          throw appError(APP_ERROR_CODE,
            "Open the selected failed Calibration in its own panel.",
          );
        const panelIssueId = issueScoped
          ? (contextIssue ?? (investigation ? selectedIssue : undefined))
          : undefined;
        if (issueScoped && !panelIssueId)
          throw appError(APP_ERROR_CODE,
            "The current work item could not be verified. Reload the panel.",
          );
        const settings = await database.getSettings(site);
        if (!settings) throw appError(APP_ERROR_CODE, SETUP_REQUIRED);
        if (
          (!issueScoped || (investigation && !contextIssue) || extension.project !== undefined) &&
          contextId(extension.project) !== settings.projectId
        )
          throw new EvidenceUnavailable();
        const access = await authorizeLabRead(
          database,
          dependencies.user,
          site,
          settings,
          panelIssueId,
          !lotSource && (investigation || isContainment || isOnset || name === "storedEvidence"),
          undefined,
          name === "panelSnapshot",
        );
        const { records, readIssue, verifySnapshot } = access;
        const panelApproverReason = async (approvable: boolean) => {
          const group = settings.approverGroup;
          if (!group || !approvable) return undefined;
          // Use only a confirmed non-membership result for display. Approval checks Jira again.
          const isMember = await dependencies.user.callerInGroup?.(group).catch(() => undefined);
          if (isMember === false)
            return `Only members of the Jira group "${group}" can approve releases and onsets.`;
          return undefined;
        };
        if (access.lotOnly) {
          if (payload != null && payloadObject(payload).evidenceCursor !== undefined)
            throw new EvidenceUnavailable();
          const value = await dependencies.service
            .panel(site, panelIssueId!, undefined, undefined, { readIssue, actor })
            .catch((error: unknown) => {
              if (error instanceof JiraError && error.status === 429) throw error;
              throw new EvidenceUnavailable(error);
            });
          const visibleRecords = records.filter(({ issueId }) => issueId && access.issues.has(issueId));
          const protection = await dependencies.containment.workflowProtection?.(site, settings, visibleRecords);
          const signReason = await panelApproverReason(
            !!value.lotContext?.sources.some((source) => source.maySign),
          );
          const lotContext = signReason && value.lotContext ? {
            ...value.lotContext,
            sources: value.lotContext.sources.map((source) =>
              source.maySign ? { ...source, maySign: false, signReason } : source,
            ),
          } : undefined;
          return {
            ok: true,
            value: { ...value, ...(lotContext ? { lotContext } : {}), ...(protection ? { protection } : {}) },
          };
        }
        const evidence = { ...access, actor, jira: dependencies.user };
        const authorizeTarget = async (
          issueId: string,
          action: "edit" | "transition" | "link",
        ) => {
          await readIssue(issueId);
          // Both read-only checks must pass; running them together saves a Jira round trip.
          await Promise.all([
            dependencies.user.requirePermission(
              settings.projectId,
              action === "transition"
                ? "TRANSITION_ISSUES"
                : action === "link"
                  ? "LINK_ISSUES"
                  : "EDIT_ISSUES",
              issueId,
            ),
            ...(action === "edit"
              ? [dependencies.user.requirePermission(settings.projectId, "ADD_COMMENTS", issueId)]
              : []),
          ]);
        };
        // An optional QA group narrows who may approve; unset keeps the solo-judge path.
        const requireApprover = async () => {
          if (
            settings.approverGroup &&
            !(await dependencies.user.callerInGroup?.(settings.approverGroup))
          )
            throw appError(APP_ERROR_CODE,
              `Only members of the Jira group "${settings.approverGroup}" can approve releases and onsets.`,
            );
        };
        if (lotSource) {
          const input = payloadObject(payload);
          const lot = records.find(
            (entry) => entry.issueId === panelIssueId && entry.record.kind === "lot",
          );
          const source = records.find(
            (entry) => entry.issueId === input.calibrationIssueId && entry.record.kind === "calibration",
          );
          if (
            lot?.record.kind !== "lot" || !source?.issueId ||
            (name !== "clearStaleHold" && input.lotId !== lot.record.data.id)
          )
            throw appError(APP_ERROR_CODE, "Choose a source calibration from the current lot panel.");
          const revision = input.revision;
          if (typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision))
            throw appError(APP_ERROR_CODE, "The evidence revision is missing or invalid. Refresh the lot panel before continuing.");
          if (name === "clearStaleHold") {
            if (!dependencies.containment.clearStaleHold)
              throw appError(APP_ERROR_CODE, "Clearing a stale hold is unavailable.");
            const value = await dependencies.containment.clearStaleHold(
              site, panelIssueId!, source.issueId, actor, authorizeTarget, access, revision, started,
            );
            return { ok: true, value };
          }
          await authorizeTarget(panelIssueId!, "edit");
          if (typeof input.hash !== "string" || !/^[a-f0-9]{64}$/.test(input.hash))
            throw appError(APP_ERROR_CODE, "The evidence changed. Refresh the lot panel before continuing.");
          if (name === "signRelease") await requireApprover();
          const { lotId, held, approved } = await dependencies.containment[name === "holdLot" ? "hold" : "sign"](
            site, source.issueId, lot.record.data.id, input.hash, actor, authorizeTarget, revision, access, started,
          );
          return { ok: true, value: { lotId, held, approved } };
        }
        if (readOnly) {
          const previewInput = { ...investigationInput };
          delete previewInput.issueId;
          const revision = previewInput.revision;
          delete previewInput.revision;
          if (
            name === "whatIf" &&
            (typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision))
          )
            throw appError(APP_ERROR_CODE,
              "The lab changed or its revision is missing. Refresh before previewing.",
            );
          const graphIssueIds = previewInput.graphIssueIds;
          if (
            name === "onsetCandidates" &&
            graphIssueIds !== undefined &&
            (!Array.isArray(graphIssueIds) ||
              graphIssueIds.length > 200 ||
              new Set(graphIssueIds).size !== graphIssueIds.length ||
              !graphIssueIds.every(
                (id) => typeof id === "string" && /^\d+$/.test(id),
              ))
          )
            throw appError(APP_ERROR_CODE, "Reload the linked context.");
          const graphSources = previewInput.graphIssueSources;
          if (
            name === "onsetCandidates" &&
            graphSources !== undefined &&
            (graphSources === null ||
              typeof graphSources !== "object" ||
              Array.isArray(graphSources) ||
              !Array.isArray(graphIssueIds) ||
              Object.entries(graphSources).some(
                ([id, source]) =>
                  !/^\d+$/.test(id) ||
                  !(graphIssueIds as unknown[]).includes(id) ||
                  (source !== "linked" &&
                    source !== "same-parent" &&
                    source !== "two-hops"),
              ))
          )
            throw appError(APP_ERROR_CODE, "Reload the linked context.");
          const value =
            name === "whatIf"
              ? await dependencies.readService.whatIf(
                  site,
                  panelIssueId!,
                  previewInput,
                  async (snapshot) => {
                    await verifySnapshot(snapshot);
                    if (snapshot.revision !== revision)
                      throw appError(APP_ERROR_CODE,
                        "The lab changed or its revision is missing. Refresh before previewing.",
                      );
                  },
                )
              : await dependencies.readService.investigationContext(
                  site,
                  panelIssueId!,
                  (id) => dependencies.user.issue(id),
                  verifySnapshot,
                  graphIssueIds as string[] | undefined,
                  graphSources as Partial<Record<string, GraphRelation>> | undefined,
                );
          return { ok: true, value };
        }
        if (name === "acceptCheckProposal") {
          const input = payloadObject(payload);
          if (
            Object.keys(input).some(
              (key) =>
                ![
                  "issueId",
                  "instrumentIssueId",
                  "revision",
                  "proposalHash",
                  "checkStability",
                ].includes(key),
            ) ||
            typeof input.instrumentIssueId !== "string" ||
            !/^\d+$/.test(input.instrumentIssueId) ||
            typeof input.revision !== "string" ||
            !/^[a-f0-9]{64}$/.test(input.revision) ||
            typeof input.proposalHash !== "string" ||
            !/^[a-f0-9]{64}$/.test(input.proposalHash) ||
            (input.checkStability !== undefined &&
              input.checkStability !== "since-calibration")
          )
            throw appError(APP_ERROR_CODE, "Reload the current proposal before accepting it.");
          const instrument = records.find(
            (entry) =>
              entry.issueId === input.instrumentIssueId &&
              entry.record.kind === "instrument",
          );
          if (!instrument)
            throw appError(APP_ERROR_CODE, "Choose a mapped instrument proposal.");
          const authorize = async (id: string) => {
            await readIssue(id);
            await dependencies.user.requirePermission(
              settings.projectId,
              "EDIT_ISSUES",
              id,
            );
          };
          await authorize(panelIssueId!);
          await authorize(input.instrumentIssueId);
          const value = await dependencies.service.acceptCheckProposal(
            site,
            panelIssueId!,
            input.instrumentIssueId,
            input.revision,
            input.proposalHash,
            input.checkStability,
            authorize,
            verifySnapshot,
            started,
          );
          return { ok: true, value };
        }
        if (isOnset) {
          const input = payloadObject(payload);
          const revision = input.revision;
          if (
            Object.keys(input).some(
              (key) =>
                !(name === "proposeOnset"
                  ? ["issueId", "revision", "issueKey", "rationale", "restore", "fingerprint"]
                  : ["issueId", "revision", "generation"]
                ).includes(key),
            ) ||
            typeof revision !== "string" ||
            !/^[a-f0-9]{64}$/.test(revision)
          )
            throw appError(APP_ERROR_CODE, "Reload the Look-back panel before changing the onset.");
          // Both people need the calibration's edit and comment permissions.
          await authorizeTarget(panelIssueId!, "edit");
          const { proposeOnset, approveOnset } = dependencies.containment;
          if (!proposeOnset || !approveOnset)
            throw appError(APP_ERROR_CODE, "Saved onsets are unavailable.");
          if (name === "proposeOnset") {
            if (input.restore === true && input.issueKey !== undefined)
              throw appError(APP_ERROR_CODE, "Propose restoration from the calibration panel without a source ticket.");
            if (
              input.restore !== true &&
              (typeof input.issueKey !== "string" ||
              !/^[A-Z][A-Z0-9_]{1,31}-\d{1,9}$/.test(input.issueKey))
            )
              throw appError(APP_ERROR_CODE, "Choose a linked onset ticket from the panel.");
            if (input.restore !== undefined && input.restore !== true)
              throw appError(APP_ERROR_CODE, "Choose whether to restore the unpinned assessment from the panel.");
            if (typeof input.rationale !== "string" || !input.rationale.trim() || input.rationale.trim().length > 500)
              throw appError(APP_ERROR_CODE, "Enter a written reason of 1 to 500 characters.");
            if (input.restore === true ? input.fingerprint !== undefined :
                typeof input.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(input.fingerprint))
              throw appError(APP_ERROR_CODE, "Refresh the linked event before proposing an onset.");
            const value = await proposeOnset.call(
              dependencies.containment,
              site,
              panelIssueId!,
              typeof input.issueKey === "string" ? input.issueKey : undefined,
              actor,
              revision,
              access,
              input.rationale.trim(),
              input.restore,
              typeof input.fingerprint === "string" ? input.fingerprint : undefined,
              started,
            );
            return { ok: true, value };
          }
          if (
            typeof input.generation !== "string" ||
            !/^[0-9a-f-]{36}$/.test(input.generation)
          )
            throw appError(APP_ERROR_CODE, "Reload the Look-back panel before approving the onset.");
          await requireApprover();
          const value = await approveOnset.call(
            dependencies.containment,
            site,
            panelIssueId!,
            input.generation,
            actor,
            authorizeTarget,
            revision,
            access,
            settings.approverGroup,
            started,
          );
          return { ok: true, value };
        }
        if (isContainment) {
          const input = payloadObject(payload);
          if (typeof input.lotId !== "string")
            throw appError(APP_ERROR_CODE,
              "Choose a lot from the current look-back and refresh its evidence.",
            );
          const lot = records.find(
            (entry) =>
              entry.record.kind === "lot" &&
              entry.record.data.id === input.lotId,
          );
          if (!lot?.issueId)
            throw appError(APP_ERROR_CODE, "Choose a mapped lot from the current look-back.");
          if (name !== "withdrawNotice") await authorizeTarget(lot.issueId, "edit");
          const revision = input.revision;
          if (typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision))
            throw appError(APP_ERROR_CODE,
              "The evidence revision is missing or invalid. Refresh the Look-back panel before continuing.",
            );
          if (name === "recoverNotice") {
            const value = await dependencies.containment.recoverNotice(
              site,
              panelIssueId!,
              input.lotId,
              revision,
              authorizeTarget,
              access,
              started,
            );
            return { ok: true, value };
          }
          if (typeof input.hash !== "string" || !/^[a-f0-9]{64}$/.test(input.hash))
            throw appError(APP_ERROR_CODE,
              "Choose a lot from the current look-back and refresh its evidence.",
            );
          if (name === "withdrawNotice") {
            if (typeof input.noticeIssueId !== "string" || !/^\d+$/.test(input.noticeIssueId))
              throw appError(APP_ERROR_CODE, "Choose the obsolete draft from the current Look-back panel.");
            const resumeRevision = input.resumeRevision;
            if (resumeRevision !== undefined && (typeof resumeRevision !== "string" || !/^[a-f0-9]{64}$/.test(resumeRevision)))
              throw appError(APP_ERROR_CODE, "Reload the Look-back panel before resuming the withdrawal.");
            if (!dependencies.containment.withdrawNotice)
              throw appError(APP_ERROR_CODE, "Draft withdrawal is unavailable.");
            const value = await dependencies.containment.withdrawNotice(
              site, panelIssueId!, input.lotId, input.noticeIssueId, input.hash, revision,
              async (id) => {
                await readIssue(id);
                await dependencies.user.requirePermission(settings.projectId, "EDIT_ISSUES", id);
              },
              access,
              resumeRevision,
              started,
            );
            return { ok: true, value };
          }
          if (name === "draftNotice")
            await dependencies.user.requirePermission(
              settings.projectId,
              "CREATE_ISSUES",
            );
          if (name === "signRelease") await requireApprover();
          const operation =
            name === "holdLot"
              ? "hold"
              : name === "signRelease"
                ? "sign"
                : "draftNotice";
          const value = await dependencies.containment[operation](
            site,
            panelIssueId!,
            input.lotId,
            input.hash,
            actor,
            authorizeTarget,
            revision,
            access,
            started,
          );
          if (value.noticeIssueId)
            await authorizeTarget(value.noticeIssueId, "edit");
          return { ok: true, value };
        }
        if (name === "storedEvidence") {
          const input = payloadObject(payload);
          if (
            typeof input.hash !== "string" ||
            !/^[a-f0-9]{64}$/.test(input.hash) ||
            (input.receipt !== undefined &&
              (typeof input.receipt !== "string" ||
                !/^[a-f0-9]{64}$/.test(input.receipt)))
          )
            throw appError(APP_ERROR_CODE, "Choose stored evidence from the current panel.");
          const value: FullEvidence =
            input.receipt === undefined
              ? {
                  computed: await dependencies.service.storedComputed(
                    site,
                    panelIssueId!,
                    input.hash,
                    evidence,
                  ),
                }
              : await dependencies.service.storedInput(
                  site,
                  panelIssueId!,
                  input.hash,
                  input.receipt,
                  evidence,
                );
          return { ok: true, value };
        }
        if (name === "labSnapshot" || name === "panelSnapshot") {
          const cursor = name === "panelSnapshot" && payload != null
            ? payloadObject(payload).evidenceCursor
            : undefined;
          if (cursor !== undefined && (typeof cursor !== "string" || !/^\d{1,9}\.[0-9a-f]{64}$/.test(cursor)))
            throw appError(APP_ERROR_CODE, "Refresh the panel before continuing stored evidence.");
          if (cursor) {
            const page = await dependencies.service.panel(site, panelIssueId!, evidence, cursor);
            await verifySnapshot(page);
            return { ok: true, value: { evidence: page.evidence, evidenceCursor: page.evidenceCursor } };
          }
          const value =
            name === "labSnapshot"
              ? await dependencies.service.snapshot(site, access, true, true)
              : await dependencies.service.panel(site, panelIssueId!, evidence, undefined, undefined, true);
          await verifySnapshot(value);
          const protection = name === "panelSnapshot" && "report" in value &&
            (value.report || ("lotContext" in value && value.lotContext))
            ? await dependencies.containment.workflowProtection?.(site, settings, value.records)
            : undefined;
          if (
            name === "panelSnapshot" &&
            "report" in value &&
            (value.report ||
              records.some(
                (entry) =>
                  entry.issueId === panelIssueId && entry.record.kind === "calibration",
              ))
          ) {
            const snapshot = await dependencies.containment.snapshot(
              site,
              panelIssueId!,
              actor,
              value.revision,
              access,
              started,
            );
            for (const hold of snapshot.holds) {
              if (!hold.noticeIssueId) continue;
              await readIssue(hold.noticeIssueId);
            }
            const reason = await panelApproverReason(
              snapshot.holds.some((hold) => hold.maySign) ||
                !!snapshot.onset?.proposal?.maySign,
            );
            const { onset } = snapshot;
            const containment = reason ? {
              ...snapshot,
              holds: snapshot.holds.map((hold) =>
                hold.maySign ? { ...hold, maySign: false, reason } : hold,
              ),
              ...(onset?.proposal?.maySign
                ? { onset: { ...onset, proposal: { ...onset.proposal, maySign: false, reason } } }
                : {}),
            } : snapshot;
            return {
              ok: true,
              value: { ...value, containment, ...(protection ? { protection } : {}) },
            };
          }
          return {
            ok: true,
            value:
              name === "labSnapshot"
                ? labView(value)
                : protection ? { ...value, protection } : value,
          };
        }
        const input = payloadObject(payload);
        if (
          typeof input.revision !== "string" ||
          !/^[a-f0-9]{64}$/.test(input.revision)
        )
          throw appError(APP_ERROR_CODE, "Reload the lab before saving your edit.");
        await dependencies.user.requirePermission(
          settings.projectId,
          "EDIT_ISSUES",
        );
        let editedIssues: string[];
        if (name === "saveRecord") {
          const record = parseRecord(input.record);
          if (
            settings.recordsMode === "forge-storage" &&
            record.kind === "calibration" &&
            record.data.result === "fail" &&
            records.some(
              (entry) =>
                entry.record.kind === record.kind &&
                entry.record.data.id === record.data.id &&
                !entry.issueId,
            )
          )
            await dependencies.user.requirePermission(
              settings.projectId,
              "CREATE_ISSUES",
            );
          editedIssues = records.flatMap((entry) =>
            entry.issueId &&
            entry.record.kind === record.kind &&
            entry.record.data.id === record.data.id
              ? [entry.issueId]
              : [],
          );
        } else {
          if (
            !Array.isArray(input.rows) ||
            input.rows.length === 0 ||
            input.rows.length > 1000
          )
            throw appError(APP_ERROR_CODE,
              "Import at least one measurement and at most 1000 rows per batch.",
            );
          const rows = input.rows.map(parseMeasurement);
          editedIssues = records.flatMap((entry) =>
            entry.issueId &&
            entry.record.kind === "lot" &&
            rows.some((row) => row.lot === entry.record.data.id)
              ? [entry.issueId]
              : [],
          );
        }
        await Promise.all(
          [...new Set(editedIssues)].map((issueId) =>
            dependencies.user.requirePermission(
              settings.projectId,
              "EDIT_ISSUES",
              issueId,
            ),
          ),
        );
        const value =
          name === "saveRecord"
            ? await dependencies.service.saveRecord(
                site,
                input.revision,
                input.record,
                async (issueId) => {
                  await readIssue(issueId);
                  await dependencies.user.requirePermission(
                    settings.projectId,
                    "EDIT_ISSUES",
                    issueId,
                  );
                },
                verifySnapshot,
                started,
              )
            : await dependencies.service.saveMeasurements(
                site,
                input.revision,
                input.rows,
                verifySnapshot,
                started,
              );
        return {
          ok: true,
          value: "measurementSave" in value ? value : labView(value),
        };
      } catch (error: unknown) {
        return failureReply(error);
      }
    };
  }
  const prepareStorage = dependencies.prepareStorage;
  if (prepareStorage)
    handlers.prepareStorage = async ({ context }) => {
      try {
        trustedSite(context, readAppContext(dependencies.appContext));
        const actor = context.accountId;
        if (
          typeof actor !== "string" ||
          !/^[A-Za-z0-9:-]{1,128}$/.test(actor) ||
          ["unknown", FIXTURE_HOLDER, "asfound-erased-holder"].includes(actor)
        )
          throw new EvidenceUnavailable();
        await prepareStorage();
        return { ok: true, value: {} };
      } catch (error: unknown) {
        return failureReply(error);
      }
    };
  if (dependencies.previewAmendment)
    handlers.previewAmendment = dependencies.previewAmendment;
  Object.assign(handlers, dependencies.caseHandlers);
  return makeResolver(sanitizeHandlerReplies(handlers));
}

const invocationId = () => runtimeContext().invocationId;
const db = new Database(undefined, undefined, { deferSchema: true, invocationId });
// Scheduled jobs only: the fast schema check would add a statement to cold panel and Lab reads.
const jobDb = new Database(undefined, undefined, {
  deferSchema: true,
  invocationId,
  fastSchema: true,
  codeVersion: () => {
    const version = codeVersionOf(runtimeContext().appVersion);
    if (!loggedCodeVersion) {
      loggedCodeVersion = true;
      console.log(`asfound reconcile code version ${version}`);
    }
    return version;
  },
});
const storagePreparation = new Database(undefined, undefined, { invocationId });
const jira = new Jira(
  (path, options) => sdkCall(() => api.asApp().requestJira(assumeTrustedRoute(path), options)),
  () => runtimeContext().installationAri.toString(),
);
const user = new Jira((path, options) =>
  sdkCall(() => api.asUser().requestJira(assumeTrustedRoute(path), options)),
);
const service = new LabService(db, jira);
const privacy = createPrivacyHandler({
  database: jobDb, jira, prepareStorage: () => storagePreparation.ensureSchema("privacy"),
});
const releaseIntake = db.releaseGuardIntake();
const containment = new ContainmentService(db, jira, service, releaseIntake);
const jobService = new LabService(jobDb, jira);
const jobContainment = new ContainmentService(
  jobDb, jira, jobService, jobDb.releaseGuardIntake(),
);
const workflows = new WorkflowSetup((path, options) =>
  sdkCall(() => api.asUser().requestJira(assumeTrustedRoute(path), options)),
);
export function workflowInput(settings: SiteSettings, runtime = runtimeContext()): WorkflowSetupInput {
  return {
    projectId: settings.projectId,
    issueTypeId: settings.issueTypeId,
    releaseStatus: settings.releaseStatus ?? LEGACY_RELEASE_STATUS,
    additionalReleaseStatuses: settings.additionalReleaseStatuses,
    ...(settings.releaseStatusIds === undefined
      ? {}
      : { releaseStatusIds: settings.releaseStatusIds }),
    appId: runtime.appAri.appId,
    environmentId: runtime.environmentAri.environmentId,
    moduleKey: "asfound-release-gate",
  };
}

const setup = new SetupSelfTest(
  db, jira,
  (settings) => workflows.inspect(workflowInput(settings)),
  undefined,
  (site, settings, records) => containment.workflowProtection(site, settings, records),
  async (site, issueId) => {
    const value = await agentActions("run_lookback", { issueId }, site);
    if (!("report" in value) || !("issueKey" in value) || typeof value.issueKey !== "string")
      throw appError(APP_ERROR_CODE, "The handler returned no look-back evidence.");
    return { issueKey: value.issueKey, results: value.report.results.length, hash: value.report.hash };
  },
);

export const handler = createAdminResolver({
  db,
  jira: user,
  user,
  service,
  freshSpace: { db, jira: user },
  appContext: runtimeContext,
  recordsMode:
    process.env.ASFOUND_RECORDS === "forge-storage" ? "forge-storage" : "jira",
  selectable: SELECTABLE_SAMPLES,
  prepareStorage: () => storagePreparation.ensureSchema(),
  preflightWorkflow: (settings) => workflows.preflight(workflowInput(settings)),
  selfTest: (site, verifyMappings) => setup.run(site, verifyMappings),
  legacyLotCustomer: (site, issueId, authorize, resolution, started) => service.legacyLotCustomer(site, issueId, authorize, resolution, started),
  async verifyGate(site, access, target) {
    return containment.verifyWorkflowProtection(
      site, target, access,
      (settings) => workflows.inspect(workflowInput(settings)),
      (settings, issueId, coverage, beforePost) => workflows.observeReleaseRefusal(
        workflowInput(settings), issueId, coverage, beforePost,
      ),
    );
  },
  async resetItemRetired(id) {
    try {
      await jira.issue(id);
      return false;
    } catch (error: unknown) {
      if (error instanceof JiraError && error.status === 429) throw error;
      return error instanceof JiraError && error.status === 404;
    }
  },
  installGate: (site, settings) => workflows.install(workflowInput(settings), async (update) => {
    const owner = randomUUID();
    if (!(await db.acquireLease(site, "sample", owner, WRITE_LEASE_SECONDS)))
      throw appError(APP_ERROR_CODE, "Another lab operation is running. Retry shortly.");
    try {
      if (settingsVersion(settings) !== settingsVersion(await db.getSettings(site)))
        throw appError(APP_ERROR_CODE, SETTINGS_CHANGED);
      return await update();
    } finally {
      await db.releaseLease(site, "sample", owner);
    }
  }),
});

export const labHandler = createLabResolver({
  db,
  readDb: db.readOnly(),
  readService: new LabService(db.readOnly(), user),
  user,
  service,
  appContext: runtimeContext,
  containment,
  prepareStorage: () => storagePreparation.ensureSchema(),
  caseHandlers: createCaseHandlers({
    readDb: db.readOnly(),
    db,
    user,
    reviewJira: user,
    labPath,
    appContext: runtimeContext,
  }),
  previewAmendment: createAmendmentPreview({
    readDb: db.readOnly(),
    readService: new LabService(db.readOnly(), user),
    user,
    appContext: runtimeContext,
  }),
});

const agentJira = new Jira(
  readOnlyJira((path, options) =>
    sdkCall(() => api.asUser().requestJira(assumeTrustedRoute(path), options)),
  ),
);
const agentActions = createAgentActions({
  db: db.readOnly(),
  user: agentJira,
  service: new LabService(db.readOnly(), agentJira),
  now: () => new Date().toISOString(),
});
export const agentCheckFitForUse = createAgentHandler(
  "check_fit_for_use",
  agentActions,
  runtimeContext,
);
export const agentRunLookback = createAgentHandler(
  "run_lookback",
  agentActions,
  runtimeContext,
);
export const agentListOpenInvestigations = createAgentHandler(
  "list_open_investigations",
  agentActions,
  runtimeContext,
);
export const agentListSuspectResults = createAgentHandler(
  "list_suspect_results",
  agentActions,
  runtimeContext,
);
export const agentExplainVerdict = createAgentHandler(
  "explain_verdict",
  agentActions,
  runtimeContext,
);

export function createReleaseValidator(dependencies: {
  appContext(): InstallationContext;
  jira: Pick<Jira, "status">;
  containment: Pick<ContainmentService, "validateRelease">;
}) {
  return async (
    event: unknown,
  ): Promise<{ result: boolean; errorMessage?: string }> => {
    const started = Date.now();
    let step = "payload";
    try {
      const input = payloadObject(event);
      step = "site";
      const site = trustedSite(input.context, readAppContext(dependencies.appContext));
      step = "ids";
      const { issueId, targetId } = releaseValidatorIds(input);
      step = "status";
      const target = await dependencies.jira.status(targetId);
      step = "validate";
      let setupRefusal: string | undefined;
      let reviewRefusal: string | undefined;
      const result = await dependencies.containment.validateRelease(
        site,
        issueId,
        target.name,
        (reason, context) => {
          if (context === "setup-check") setupRefusal = reason;
          else reviewRefusal = caseReviewRefusalMessage(context);
        },
        targetId,
        started,
      );
      return result
        ? { result: true }
        : {
            result: false,
            errorMessage: setupRefusal ?? reviewRefusal ?? RELEASE_APPROVAL_REQUIRED,
          };
    } catch (error: unknown) {
      const keys = (value: unknown) => {
        if (!value || typeof value !== "object" || Array.isArray(value))
          return "";
        return Object.keys(value).join(", ");
      };
      const record =
        event && typeof event === "object" && !Array.isArray(event)
          ? (event as Context)
          : {};
      const transition =
        record.transition && typeof record.transition === "object" &&
            !Array.isArray(record.transition)
          ? (record.transition as Context)
          : {};
      const summary = `${
        error instanceof Error ? error.name : typeof error
      }: ${validatorErrorDetail(error)}`;
      console.error(
        `release validator failed at ${step}: ${summary} [event keys: ${keys(event)}; issue keys: ${keys(record.issue)}; transition keys: ${keys(record.transition)}; transition.to keys: ${keys(transition.to)}]`,
      );
      return {
        result: false,
        errorMessage:
          "The release gate could not verify current evidence. Retry after checking lab setup, permissions and the second-person approval.",
      };
    }
  };
}

export const releaseValidator = createReleaseValidator({
  appContext: runtimeContext,
  jira,
  containment,
});

/**
 * A status change in an `avi:jira:updated:issue` event: the Jira change id
 * when present, the previous status id and the new status name. The
 * changelog may be an object with `items` or a bare list. The app's own events
 * are skipped; the guard's state checks also stop a loop without this.
 */
function changelogItems(input: Context): unknown[] {
  const changelog = input.changelog;
  return Array.isArray(changelog)
    ? changelog
    : changelog &&
        typeof changelog === "object" &&
        Array.isArray((changelog as Context).items)
      ? ((changelog as Context).items as unknown[])
      : [];
}

function statusChange(
  event: unknown,
): { id?: string; from: string; to: string; toId?: string } | undefined {
  if (!event || typeof event !== "object") return undefined;
  const input = event as Context;
  if (input.selfGenerated === true) return undefined;
  const changelog = input.changelog;
  const items = changelogItems(input);
  const id =
    changelog && typeof changelog === "object" && !Array.isArray(changelog)
      ? (changelog as Context).id
      : undefined;
  const item = items.find(
    (entry): entry is Context =>
      !!entry &&
      typeof entry === "object" &&
      ((entry as Context).field === "status" ||
        (entry as Context).fieldId === "status"),
  );
  const to =
    item && Object.hasOwn(item, "toString") ? item.toString : undefined;
  if (
    !item ||
    typeof item.from !== "string" ||
    !item.from ||
    item.from.length > 128 ||
    typeof to !== "string"
  )
    return undefined;
  const toValue = Object.hasOwn(item, "to") ? item.to : undefined;
  const toId =
    typeof toValue === "string" && toValue.length > 0 && toValue.length <= 128
      ? toValue
      : typeof toValue === "number" &&
          Number.isSafeInteger(toValue) &&
          toValue > 0
        ? String(toValue)
        : undefined;
  return {
    ...((typeof id === "string" && id && id.length <= 128) ||
    typeof id === "number"
      ? { id: String(id) }
      : {}),
    ...(toId === undefined ? {} : { toId }),
    from: item.from,
    to,
  };
}

/**
 * Whether an issue update can change what the look-back reads. The app's own
 * writes and updates to fields the look-back never reads take no lease.
 */
function lookBackUpdate(event: unknown): boolean {
  if (!event || typeof event !== "object") return false;
  const input = event as Context;
  if (input.selfGenerated === true) return false;
  return changelogItems(input).some((entry) => {
    if (!entry || typeof entry !== "object") return false;
    const item = entry as Context;
    return [item.field, item.fieldId].some((value) => {
      if (typeof value !== "string") return false;
      const field = value.trim().toLowerCase();
      return (
        field === "status" ||
        field === "project" ||
        field === "issuelink" ||
        field === "issuelinks" ||
        field === "link"
      );
    });
  });
}

function eventProjectId(event: unknown): string | undefined {
  const issue = (
    event as { issue?: { fields?: { project?: { id?: unknown } } } }
  ).issue;
  const id = issue?.fields?.project?.id;
  return typeof id === "string" ? id : undefined;
}

export function createIssueUpdated(dependencies: {
  appContext(): InstallationContext;
  releaseIntake: Pick<Database, "getSettings">;
  prepareStorage(): Promise<void>;
  service: Pick<LabService, "run">;
  containment: Pick<ContainmentService, "queueReleaseGuard" | "revertRelease">;
  labPath(projectKey: string): string;
  pause(ms: number): Promise<void>;
}) {
  return async (event: unknown, context: unknown): Promise<void> => {
    const issueId = eventIssueId(event);
    if (!issueId) return;
    const site = trustedSite(context, readAppContext(dependencies.appContext));
    const change = statusChange(event);
    if (change) {
      const settings = await dependencies.releaseIntake.getSettings(site);
      const project = eventProjectId(event);
      const guard = {
        ...(change.id === undefined ? {} : { id: change.id }),
        from: change.from,
      };
      // Queue before waiting for full schema readiness. Reconcile can settle
      // the same guard if the upgrade outlasts this invocation.
      if (
        settings &&
        (project === undefined || project === settings.projectId) &&
        isReleaseStatus(settings, change.to, change.toId) &&
        (await dependencies.containment.queueReleaseGuard(site, issueId, guard))
      )
        for (let attempt = 1; ; attempt++) {
          try {
            await dependencies.containment.revertRelease(
              site,
              issueId,
              guard,
              dependencies.labPath,
            );
            break;
          } catch (error: unknown) {
            if (error instanceof StoragePendingError) {
              if (attempt !== 1) return;
              try {
                await dependencies.prepareStorage();
              } catch (preparationError: unknown) {
                if (preparationError instanceof StoragePendingError) return;
                throw preparationError;
              }
              continue;
            }
            if (attempt === 3) throw error;
            await dependencies.pause(2000);
          }
        }
    }
    if (!lookBackUpdate(event)) return;
    try {
      await dependencies.service.run(site, issueId, undefined, true);
    } catch (error: unknown) {
      if (!(error instanceof StoragePendingError)) throw error;
    }
  };
}

function labPath(projectKey: string): string {
  const runtime = runtimeContext();
  return `/jira/software/projects/${encodeURIComponent(projectKey)}/apps/${runtime.appAri.appId}/${runtime.environmentAri.environmentId}`;
}

export const issueUpdated = createIssueUpdated({
  appContext: runtimeContext,
  releaseIntake,
  prepareStorage: () => storagePreparation.ensureSchema("core"),
  service,
  containment,
  labPath,
  pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});

export async function reportPrivacy(_event: unknown, context: unknown): Promise<void> {
  const started = Date.now();
  const site = trustedSite(context, runtimeContext());
  await privacy(site, started);
}

export function createReconcile(dependencies: {
  appContext(): InstallationContext;
  db: Pick<Database, "ensureSchema"> & ReleaseSweepStore;
  prepareStorage(feature: "core" | "cases"): Promise<void>;
  containment: Pick<ContainmentService, "reconcileReleases">;
  jira: ReleaseSweepJira;
  service: Pick<LabService, "reconcile">;
  labPath(projectKey: string): string;
}) {
  return async (
    _event: unknown,
    context: unknown,
  ): Promise<{ statusCode: number }> => {
    const started = Date.now();
    const site = trustedSite(context, dependencies.appContext());
    try {
      await dependencies.db.ensureSchema();
    } catch (error: unknown) {
      if (!(error instanceof StoragePendingError)) throw error;
      try {
        await dependencies.prepareStorage("core");
      } catch (preparationError: unknown) {
        if (preparationError instanceof StoragePendingError)
          return { statusCode: 204 };
        throw preparationError;
      }
    }
    const failures: unknown[] = [];
    // Guards always run first and report whether the calibration reconcile has
    // work; a guard failure keeps it on. The sweep always runs, and runs last so
    // its own 8 s slice never starves the other steps. Each step is isolated: a
    // failure in one never skips the next.
    let moreWork = true;
    try {
      moreWork =
        (await dependencies.containment.reconcileReleases(site, dependencies.labPath)) !== false;
    } catch (error: unknown) {
      failures.push(error);
    }
    try {
      if (moreWork) await dependencies.service.reconcile(site, started);
    } catch (error: unknown) {
      failures.push(error);
    }
    try {
      await sweepReleasedLots({
        db: dependencies.db,
        jira: dependencies.jira,
        site,
        started,
      });
    } catch (error: unknown) {
      failures.push(error);
    }
    if (failures.length) throw failures[0];
    try {
      await dependencies.db.ensureSchema("cases");
    } catch (error: unknown) {
      if (!(error instanceof StoragePendingError)) throw error;
      try {
        await dependencies.prepareStorage("cases");
      } catch (preparationError: unknown) {
        if (!(preparationError instanceof StoragePendingError)) throw preparationError;
      }
    }
    return { statusCode: 204 };
  };
}

export const reconcile = createReconcile({
  appContext: getAppContext,
  db: jobDb,
  prepareStorage: (feature) => storagePreparation.ensureSchema(feature),
  containment: jobContainment,
  jira,
  service: jobService,
  labPath,
});
