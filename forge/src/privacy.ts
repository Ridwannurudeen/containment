import { APP_ERROR_CODE, appError, responseText } from "./app-error.ts";
import api, { assumeTrustedRoute, type RequestInit } from "@forge/api";
import { sdkCall } from "./read-auth.ts";
import { randomUUID } from "node:crypto";
import { StoragePendingError, type Database, type PrivacyProgress } from "./database.ts";
import {
  Jira,
  JiraError,
  PRIVATE_LOT_CUSTOMER,
  SAMPLE_LABEL,
  type JiraResponse,
} from "./jira.ts";
import { parseRecord } from "./records.ts";

interface ReportAccount {
  accountId: string;
  updatedAt: string;
}
interface AccountUpdate {
  accountId: string;
  status: "updated" | "closed";
}
interface PrivacyReport {
  updates: AccountUpdate[];
  cycleSeconds: number;
}

type PrivacyTransport = (
  path: string,
  options?: RequestInit,
) => Promise<JiraResponse>;

export async function reportPersonalData(
  accounts: ReportAccount[],
  request: PrivacyTransport = (path, options) =>
    sdkCall(() => api.asApp().requestAtlassian(assumeTrustedRoute(path), options)),
  signal?: AbortSignal,
): Promise<PrivacyReport> {
  if (!accounts.length || accounts.length > 90)
    throw appError(APP_ERROR_CODE, "A personal-data report requires 1 to 90 accounts.");
  const response = await request("/app/report-accounts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accounts }),
    ...(signal ? { signal } : {}),
  });
  if (response.status === 429) {
    const delay = Number(response.headers?.get("Retry-After"));
    throw new JiraError(
      429,
      "Personal-data reporting is rate limited.",
      Number.isSafeInteger(delay) && delay > 0 ? delay : 3600,
    );
  }
  if (response.status !== 200 && response.status !== 204)
    throw appError(APP_ERROR_CODE, `Personal-data reporting returned ${response.status}.`);
  const cycle = response.headers?.get("Cycle-Period")?.trim();
  let cycleSeconds = 604800;
  if (cycle) {
    const duration = /^(\d+)(?:\s*(second|minute|hour|day|week)s?)?$/i.exec(
      cycle,
    );
    const iso = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
      cycle,
    );
    cycleSeconds = duration
      ? Number(duration[1]) *
        ({ second: 1, minute: 60, hour: 3600, day: 86400, week: 604800 }[
          duration[2]?.toLowerCase() ?? "second"
        ] ?? 1)
      : iso
        ? Number(iso[1] ?? 0) * 86400 +
          Number(iso[2] ?? 0) * 3600 +
          Number(iso[3] ?? 0) * 60 +
          Number(iso[4] ?? 0)
        : NaN;
    if (!Number.isSafeInteger(cycleSeconds) || cycleSeconds <= 0)
      throw appError(APP_ERROR_CODE,
        "Personal-data reporting returned an invalid cycle period.",
      );
  }
  if (response.status === 204) return { updates: [], cycleSeconds };
  const body: unknown = JSON.parse(await responseText(response));
  if (
    !body ||
    typeof body !== "object" ||
    !("accounts" in body) ||
    !Array.isArray(body.accounts)
  )
    throw appError(APP_ERROR_CODE,
      "Personal-data reporting returned invalid account updates.",
    );
  const reported = new Set(accounts.map(({ accountId }) => accountId));
  const updates: AccountUpdate[] = body.accounts.map((value: unknown) => {
    if (
      !value ||
      typeof value !== "object" ||
      !("accountId" in value) ||
      typeof value.accountId !== "string" ||
      !reported.has(value.accountId) ||
      !("status" in value) ||
      (value.status !== "updated" && value.status !== "closed")
    )
      throw appError(APP_ERROR_CODE,
        "Personal-data reporting returned invalid account updates.",
      );
    return { accountId: value.accountId, status: value.status };
  });
  return { updates, cycleSeconds };
}

export function createPrivacyHandler(dependencies: {
  database: Database;
  jira: Jira;
  now?: () => number;
  report?: typeof reportPersonalData;
  prepareStorage?: () => Promise<void>;
}) {
  const { database, jira } = dependencies;
  const now = dependencies.now ?? Date.now;
  const report = dependencies.report ?? reportPersonalData;
  return async (
    site: string,
    started = now(),
  ): Promise<{ reported: number; erased: number }> => {
    const deadline = started + 22000;
    let reported = 0;
    let erased = 0;
    if (now() >= deadline) return { reported, erased };
    try {
      await database.ensureSchema("privacy");
    } catch (error: unknown) {
      if (!(error instanceof StoragePendingError) || !dependencies.prepareStorage) throw error;
      if (now() < deadline) {
        try {
          await dependencies.prepareStorage();
        } catch (preparationError: unknown) {
          if (!(preparationError instanceof StoragePendingError)) throw preparationError;
        }
      }
      return { reported, erased };
    }
    if (now() >= deadline || !(await database.privacyWorkPending(site, now())))
      return { reported, erased };
    const owner = randomUUID();
    if (now() >= deadline || !(await database.acquireLease(site, "sample", owner, 30)))
      return { reported, erased };
    const failures: unknown[] = [];
    const remember = (error: unknown) => {
      if (!(error instanceof DOMException && error.name === "TimeoutError")) failures.push(error);
    };
    const oldestAttempt = (progress: Map<string, PrivacyProgress>, a: string, b: string) =>
      (progress.get(a)?.attemptedAt ?? 0) - (progress.get(b)?.attemptedAt ?? 0);
    const unreadable = (error: unknown) =>
      error instanceof JiraError && (error.status === 403 || error.status === 404);
    try {
      try {
        const batch = await database.duePrivacyAccounts(site, now());
        const cooldown = batch.length && await database.leaseSecondsRemaining(site, "privacy-rate-limit");
        const remaining = Math.min(4000, deadline - 12000 - now());
        if (batch.length && !cooldown && remaining > 0) {
          const result = await report(
            batch, undefined, AbortSignal.timeout(remaining),
          );
          await database.recordPrivacyReports(site, batch.map(({ accountId }) => ({
            accountId, nextReportAt: now() + result.cycleSeconds * 1000,
            action: result.updates.find((update) => update.accountId === accountId)?.status,
          })));
          reported = batch.length;
        }
      } catch (error: unknown) {
        failures.push(error);
        if (error instanceof JiraError && error.status === 429) {
          try {
            await database.acquireLease(site, "privacy-rate-limit", "reporting", error.retryAfterSeconds ?? 3600);
          } catch (cooldownError: unknown) {
            failures.push(cooldownError);
          }
        }
      }

      const caseReviews = await database.privacyCaseReviewTargets(site);
      const issues = await database.privacyIssueIds(site, caseReviews);
      let jiraRateLimited = false;
      const unownedIssues = new Map<string, string>();
      const cleanupDeadline = Math.min(now() + 7000, deadline - 6500);
      if (issues.length && now() < cleanupDeadline) {
        try {
          const cleanupJira = jira.withPrivacyDeadline(cleanupDeadline, now);
          const targets = await database.privacyResetTargets(site);
          const settings = await database.getSettings(site);
          const records = settings ? await database.listRecords(site) : [];
          const lots = new Map(records.filter(({ record }) => record.kind === "lot").map((entry) => [entry.issueId, entry.record]));
          const complete = await database.privacyCleanupCompleted(site);
          const progress = await database.privacyProgress(site, "cleanup", "");
          for (const issueId of [...issues].sort((a, b) => oldestAttempt(progress, a, b))) {
            if (now() >= cleanupDeadline) break;
            const caseReview =
              targets.has(issueId) || lots.has(issueId)
                ? undefined
                : caseReviews.get(issueId);
            const projectId =
              targets.get(issueId) ?? caseReview?.projectId ?? settings?.projectId;
            if (!projectId || complete.has(issueId)) continue;
            try {
              const checkpoint = { ...progress.get(issueId), attemptedAt: now() };
              await database.savePrivacyProgress(site, "cleanup", "", issueId, checkpoint);
              if (!checkpoint.propertiesDone) {
                const issue = await cleanupJira.issue(issueId).catch((error: unknown) => {
                  if (unreadable(error)) unownedIssues.set(issueId, projectId);
                  throw error;
                });
                if (caseReview) {
                  if (
                    issue.id !== issueId ||
                    issue.fields.project.id !== projectId ||
                    !/^asfound-case-review-[0-9a-f-]{36}$/.test(caseReview.label) ||
                    !issue.fields.labels.includes("asfound-case-review") ||
                    !issue.fields.labels.includes(caseReview.label)
                  ) {
                    unownedIssues.set(issueId, projectId);
                    throw appError(APP_ERROR_CODE, "Privacy cleanup requires a verified, owned case-review work item.");
                  }
                } else {
                  if (issue.id !== issueId || issue.fields.project.id !== projectId || !issue.fields.labels.includes(SAMPLE_LABEL)) {
                    unownedIssues.set(issueId, projectId);
                    throw appError(APP_ERROR_CODE, "Privacy cleanup requires a verified, owned sample work item.");
                  }
                  const mapped = lots.get(issueId);
                  if (mapped?.kind === "lot") {
                    const record = parseRecord(issue.properties?.asfound);
                    if (record.kind !== "lot" || record.data.id !== mapped.data.id)
                      throw appError(APP_ERROR_CODE, "Privacy cleanup requires the original mapped lot identity.");
                    if (record.data.customer !== PRIVATE_LOT_CUSTOMER) {
                      if (settings?.recordsMode === "jira" && record.data.customer !== mapped.data.customer)
                        await database.preserveLotCustomerConflict(site, issueId, {
                          projectId, lotId: record.data.id,
                          jiraCustomer: record.data.customer, sqlCustomer: mapped.data.customer,
                        });
                      await cleanupJira.setRecord(issueId, settings?.recordsMode === "jira" ? record : mapped);
                    }
                  } else if (targets.has(issueId) && issue.properties?.asfound !== undefined) {
                    const record = parseRecord(issue.properties.asfound);
                    if (record.kind === "lot" && record.data.customer !== PRIVATE_LOT_CUSTOMER)
                      await cleanupJira.setRecord(issueId, record);
                  }
                  if (!(await cleanupJira.reconcilePrivateProperties(issueId, projectId, issue))) continue;
                }
                checkpoint.propertiesDone = true;
                await database.savePrivacyProgress(site, "cleanup", "", issueId, checkpoint);
              }
              while (now() < cleanupDeadline) {
                const page = await cleanupJira.privacyCommentPage(issueId, checkpoint.offset ?? 0, undefined, checkpoint.previousId);
                await database.registerHistoricalAccounts(site, page.accounts);
                if (page.nextOffset === undefined) {
                  await database.completePrivacyCleanup(site, issueId);
                  break;
                }
                checkpoint.offset = page.nextOffset;
                checkpoint.previousId = page.previousId;
                await database.savePrivacyProgress(site, "cleanup", "", issueId, checkpoint);
              }
            } catch (error: unknown) {
              remember(error);
              if (error instanceof JiraError && error.status === 429) {
                jiraRateLimited = true;
                break;
              }
            }
          }
        } catch (error: unknown) {
          remember(error);
        }
      }

      if (!jiraRateLimited && now() < deadline) {
        const eraseJira = jira.withPrivacyDeadline(deadline, now);
        const attempts = await database.privacyProgress(site, "erase", "");
        const pending = (await database.privacyAccounts(site)).filter(({ action }) => action)
          .sort((a, b) => oldestAttempt(attempts, a.accountId, b.accountId));
        for (const { accountId } of pending) {
          if (now() >= deadline || jiraRateLimited) break;
          await database.savePrivacyProgress(site, "erase", "", accountId, { attemptedAt: now() });
          const progress = await database.privacyProgress(site, "erase", accountId);
          const unreadableUnowned = new Set<string>();
          if (!progress.get("")?.done) {
            if (!(await database.erasePersonalData(site, accountId, true, () => now() < deadline))) break;
            await database.savePrivacyProgress(site, "erase", accountId, "", { done: true });
          }
          for (const issueId of [...issues].sort((a, b) => oldestAttempt(progress, a, b))) {
            if (now() >= deadline) break;
            const checkpoint = { ...progress.get(issueId), attemptedAt: now() };
            if (checkpoint.done) continue;
            try {
              await database.savePrivacyProgress(site, "erase", accountId, issueId, checkpoint);
              while (now() < deadline) {
                const page = await eraseJira.privacyCommentPage(issueId, checkpoint.offset ?? 0, accountId, checkpoint.previousId);
                checkpoint.offset = page.nextOffset;
                checkpoint.previousId = page.previousId;
                checkpoint.done = page.nextOffset === undefined;
                await database.savePrivacyProgress(site, "erase", accountId, issueId, checkpoint);
                if (checkpoint.done) break;
              }
              progress.set(issueId, checkpoint);
            } catch (error: unknown) {
              remember(error);
              let failure = error;
              const unownedProject = unownedIssues.get(issueId);
              if (unownedProject !== undefined && unreadable(error)) {
                try {
                  await eraseJira.requirePermission(unownedProject, "BROWSE_PROJECTS");
                  await eraseJira.privacyCommentPage(issueId, 0).catch((readError: unknown) => {
                    if (!unreadable(readError)) throw readError;
                    unreadableUnowned.add(issueId);
                  });
                } catch (readError: unknown) {
                  remember(readError);
                  failure = readError;
                }
              }
              if (failure instanceof JiraError && failure.status === 429) {
                jiraRateLimited = true;
                break;
              }
            }
          }
          if (
            now() < deadline &&
            issues.every((id) => progress.get(id)?.done || unreadableUnowned.has(id))
          ) {
            await database.completePrivacyErasure(site, accountId);
            erased++;
          }
        }
      }
      if (failures.length) throw failures[0];
      return { reported, erased };
    } finally {
      await database.releaseLease(site, "sample", owner);
    }
  };
}
