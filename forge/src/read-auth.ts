import { appError } from "./app-error.ts";
import { UnexpectedReplyError, sanitizeKnownError } from "./reply-sanitizer.ts";
export { UnexpectedReplyError, sanitizeReply, sanitizeReplyMessage } from "./reply-sanitizer.ts";
import { FetchError, HttpError, type AppContext } from "@forge/api";
import { ForgeSQLAPIError } from "@forge/sql";
import type { Database } from "./database.ts";
import { CalibrationError } from "../../shared/engine.ts";
import { JiraError, type Jira, type JiraIssue } from "./jira.ts";
import type { OnsetCalibration, SiteSettings } from "./records.ts";
import type { LabSnapshot } from "./service.ts";

export type InstallationContext = Pick<AppContext, "installation">;

export class EvidenceUnavailable extends Error {
  constructor(cause?: unknown) {
    super("The requested evidence is unavailable.", { cause });
  }
}

const PLATFORM_ERROR_NAMES = new Set([
  "FUNCTION_ERR",
  "REQUEST_EGRESS_ALLOWLIST_ERR",
  "FUNCTION_FETCH_ERR",
  "NEEDS_AUTHENTICATION_ERR",
  "INVALID_REMOTE_ERR",
  "INVALID_CONTAINER_SERVICE_ERR",
  "PROXY_ERR",
  "SEND_EMAIL_ERR",
  "API_NOT_READY_ERR",
]);

function unexpectedReplyClass(error: Error): string | undefined {
  if (error instanceof TypeError) return "TypeError";
  if (error instanceof SyntaxError) return "SyntaxError";
  if (error instanceof RangeError) return "RangeError";
  if (error instanceof ReferenceError) return "ReferenceError";
  if (error instanceof EvalError) return "EvalError";
  if (error instanceof URIError) return "URIError";
  if (error instanceof AggregateError) return "AggregateError";
  if (error instanceof DOMException) return "DOMException";
  if (error instanceof ForgeSQLAPIError) return "ForgeSQLAPIError";
  if (error.name === "ForgeSQLError") return "ForgeSQLError";
  if (error instanceof FetchError || error instanceof HttpError)
    return error.constructor.name;
  if (PLATFORM_ERROR_NAMES.has(error.name))
    return error.constructor.name === "Error" ? error.name : error.constructor.name;
  return undefined;
}

/** A plain Error raised by the @forge/api SDK itself, such as a missing runtime. */
export function sdkFailure(error: unknown): unknown {
  if (
    error instanceof Error &&
    error.constructor === Error &&
    error.name === "Error"
  )
    return new UnexpectedReplyError("ForgeRuntimeError");
  return error;
}

/** Normalizes a context provider failure at the SDK boundary. */
export function readAppContext<T>(appContext: () => T): T {
  try {
    return appContext();
  } catch (error: unknown) {
    throw sdkFailure(error);
  }
}

/** Normalizes synchronous throws and rejections crossing a @forge/api call. */
export function sdkCall<T>(operation: () => T | Promise<T>): Promise<T> {
  try {
    return Promise.resolve(operation()).catch((error: unknown) => {
      throw sdkFailure(error);
    });
  } catch (error: unknown) {
    return Promise.reject(sdkFailure(error));
  }
}

export function evidenceError(error: unknown): unknown {
  if (error instanceof JiraError)
    return error.status === 429 ? error : new EvidenceUnavailable();
  if (error instanceof EvidenceUnavailable || error instanceof UnexpectedReplyError)
    return error;
  if (error instanceof Error) {
    if (error instanceof CalibrationError)
      return error;
    const kind = unexpectedReplyClass(error);
    if (kind) return new UnexpectedReplyError(kind);
  }
  return sanitizeKnownError(error);
}

export async function requireEvidenceBrowse(
  user: Pick<Jira, "requirePermission">,
  projectId: string,
) {
  try {
    await user.requirePermission(projectId, "BROWSE_PROJECTS");
  } catch (error: unknown) {
    if (error instanceof JiraError && error.status === 429) throw error;
    throw new EvidenceUnavailable();
  }
}

export async function readEvidenceIssue(
  user: Pick<Jira, "issue">,
  projectId: string,
  id: string,
): Promise<JiraIssue> {
  try {
    const issue = await user.issue(id);
    if (issue.id === id && issue.fields.project.id === projectId) return issue;
  } catch (error: unknown) {
    if (error instanceof JiraError && error.status === 429) throw error;
    throw new EvidenceUnavailable(error);
  }
  throw new EvidenceUnavailable();
}

export async function verifyOnsetSources(
  lab: Pick<LabSnapshot["lab"], "calibrations">,
  readIssue: (id: string) => Promise<JiraIssue>,
) {
  const ids = [...new Set((lab.calibrations as OnsetCalibration[]).flatMap(
    ({ savedOnset }) => savedOnset ? [savedOnset.issueId] : [],
  ))];
  const concurrency = 5;
  for (let offset = 0; offset < ids.length; offset += concurrency)
    await Promise.all(ids.slice(offset, offset + concurrency).map(readIssue));
}

export async function unavailableOnsets(
  snapshot: Pick<LabSnapshot, "lab" | "settings">,
  readIssue: (id: string) => Promise<JiraIssue>,
): Promise<string[]> {
  const unavailable: string[] = [];
  for (const { id, savedOnset } of snapshot.lab.calibrations as OnsetCalibration[]) {
    if (!savedOnset) continue;
    try {
      const source = await readIssue(savedOnset.issueId);
      if (source?.id === savedOnset.issueId &&
          source.fields.project.id === snapshot.settings.projectId) continue;
    } catch (error: unknown) {
      if (!(error instanceof EvidenceUnavailable) &&
          !(error instanceof JiraError && [401, 403, 404].includes(error.status)))
        throw error;
    }
    unavailable.push(id);
  }
  return unavailable;
}

export function trustedSite(
  context: unknown,
  runtime: InstallationContext,
): string {
  const trusted =
    context !== null && typeof context === "object"
      ? (context as Record<string, unknown>)
      : {};
  const supplied = trusted.cloudId;
  const installationSite =
    typeof trusted.installContext === "string"
      ? /^ari:cloud:jira::site\/([A-Za-z0-9-]+)$/.exec(
          trusted.installContext,
        )?.[1]
      : undefined;
  const installed = [
    ...new Set(
      runtime.installation?.contexts.flatMap((entry) =>
        entry.cloudId ? [entry.cloudId] : [],
      ) ?? [],
    ),
  ];
  const site =
    typeof supplied === "string"
      ? supplied
      : (installationSite ??
        (installed.length === 1 ? installed[0] : undefined));
  if (
    !site ||
    !/^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/.test(site) ||
    (installationSite && installationSite !== site) ||
    (installed.length > 0 && !installed.includes(site))
  )
    throw appError(
      "The Jira installation context could not be verified. Reload the page and retry.",
    );
  return site;
}

const ISSUE_READ_CONCURRENCY = 6;

/** Runs each read with at most six in flight; the first failure stops new reads. */
async function pooled(ids: string[], read: (id: string) => Promise<unknown>) {
  let next = 0;
  let failed = false;
  await Promise.all(
    Array.from({ length: Math.min(ISSUE_READ_CONCURRENCY, ids.length) }, async () => {
      while (!failed && next < ids.length)
        await read(ids[next++]).catch((error: unknown) => {
          failed = true;
          throw error;
        });
    }),
  );
}

export async function authorizeLabRead(
  database: Pick<Database, "listRecords">,
  user: Pick<Jira, "issue" | "requirePermission">,
  site: string,
  settings: Pick<SiteSettings, "projectId">,
  issueId?: string,
  calibration = false,
  resetItemRetired?: (id: string) => Promise<boolean>,
  allowLotProjection = false,
) {
  const issues = new Map<string, JiraIssue>();
  const read = async (id: string) => {
    const issue = await readEvidenceIssue(user, settings.projectId, id);
    issues.set(id, issue);
    return issue;
  };
  await requireEvidenceBrowse(user, settings.projectId);
  if (issueId) await read(issueId);
  const mappedRecords = await database.listRecords(site);
  if (
    issueId &&
    !mappedRecords.some(
      (entry) =>
        entry.issueId === issueId &&
        (!calibration || entry.record.kind === "calibration"),
    )
  )
    throw new EvidenceUnavailable();
  const lotOnly = allowLotProjection && !calibration && !!issueId &&
    mappedRecords.some((entry) => entry.issueId === issueId && entry.record.kind === "lot");
  await pooled(
    lotOnly ? [] : [
      ...new Set(
        mappedRecords.flatMap((entry) => (entry.issueId ? [entry.issueId] : [])),
      ),
    ]
      .filter((id) => id !== issueId),
    async (id) => {
      try {
        await read(id);
      } catch (error: unknown) {
        if (
          !(error instanceof EvidenceUnavailable) ||
          !(error.cause instanceof JiraError) ||
          error.cause.status !== 404 ||
          !(await resetItemRetired?.(id))
        )
          throw error;
      }
    },
  );
  const records = resetItemRetired
    ? mappedRecords.filter((entry) => !entry.issueId || issues.has(entry.issueId))
    : mappedRecords;
  const verifyRecords = async (value: typeof records) => {
    await pooled(
      [...new Set(value.flatMap((entry) => entry.issueId ? [entry.issueId] : []))]
        .filter((id) => !issues.has(id)),
      read,
    );
  };
  const verifyMappedSnapshot = async (value: LabSnapshot) => {
    if (value.settings.projectId !== settings.projectId)
      throw new EvidenceUnavailable();
    await verifyRecords(value.records);
  };
  return {
    lotOnly,
    records,
    mappedRecords,
    issues,
    readIssue: read,
    verifyRecords,
    verifyMappedSnapshot,
    async verifySnapshot(value: LabSnapshot) {
      await verifyMappedSnapshot(value);
      await verifyOnsetSources(value.lab, read);
    },
  };
}
