import api, { assumeTrustedRoute, type RequestInit } from "@forge/api";
import { randomUUID } from "node:crypto";
import type { Database, PrivacyAccount } from "./database.ts";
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
    api.asApp().requestAtlassian(assumeTrustedRoute(path), options),
): Promise<PrivacyReport> {
  if (!accounts.length || accounts.length > 90)
    throw new Error("A personal-data report requires 1 to 90 accounts.");
  const response = await request("/app/report-accounts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accounts }),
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
    throw new Error(`Personal-data reporting returned ${response.status}.`);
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
      throw new Error(
        "Personal-data reporting returned an invalid cycle period.",
      );
  }
  if (response.status === 204) return { updates: [], cycleSeconds };
  const body: unknown = JSON.parse(await response.text());
  if (
    !body ||
    typeof body !== "object" ||
    !("accounts" in body) ||
    !Array.isArray(body.accounts)
  )
    throw new Error(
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
      throw new Error(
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
}) {
  const { database, jira } = dependencies;
  const now = dependencies.now ?? Date.now;
  const report = dependencies.report ?? reportPersonalData;
  return async (
    site: string,
  ): Promise<{ reported: number; erased: number }> => {
    const owner = randomUUID();
    if (!(await database.acquireLease(site, "sample", owner, 300)))
      return { reported: 0, erased: 0 };
    const deadline = now() + 45000;
    let reported = 0;
    let erased = 0;
    let failure: unknown;
    try {
      await database.ensureSchema("privacy");
      const issues = await database.privacyIssueIds(site);
      const settings = await database.getSettings(site);
      const reconcile = async () => {
        if (settings) {
          const records = await database.listRecords(site);
          const complete = await database.privacyCleanupCompleted(site);
          for (const issueId of issues) {
            if (complete.has(issueId)) continue;
            if (now() >= deadline) {
              if (failure) throw failure;
              return;
            }
            try {
              const mapped = records.find(
                (entry) =>
                  entry.issueId === issueId && entry.record.kind === "lot",
              );
              if (mapped) {
                const issue = await jira.issue(issueId);
                const record = parseRecord(issue.properties?.asfound);
                if (
                  issue.id !== issueId ||
                  issue.fields.project.id !== settings.projectId ||
                  !issue.fields.labels.includes(SAMPLE_LABEL) ||
                  record.kind !== "lot" ||
                  record.data.id !== mapped.record.data.id
                )
                  throw new Error(
                    "Privacy cleanup requires the original mapped lot identity.",
                  );
                if (record.data.customer !== PRIVATE_LOT_CUSTOMER) {
                  await jira.setRecord(
                    issueId,
                    settings.recordsMode === "jira" ? record : mapped.record,
                  );
                }
              }
              await jira.reconcilePrivateProperties(
                issueId,
                settings.projectId,
              );
              await database.registerHistoricalAccounts(
                site,
                await jira.userMentionAccounts(issueId),
              );
              await database.completePrivacyCleanup(site, issueId);
            } catch (error: unknown) {
              failure ??= error;
              if (error instanceof JiraError && error.status === 429) break;
            }
          }
        }
      };
      const erase = async (account: PrivacyAccount): Promise<boolean> => {
        await database.erasePersonalData(site, account.accountId, true);
        for (const issueId of issues) {
          if (account.eraseCursor && issueId <= account.eraseCursor) continue;
          if (now() >= deadline) return false;
          await jira.eraseUserMentions(issueId, account.accountId);
          await database.advancePrivacyErasure(
            site,
            account.accountId,
            issueId,
          );
        }
        await database.erasePersonalData(site, account.accountId);
        erased++;
        return true;
      };
      let accounts = await database.privacyAccounts(site);
      for (const account of accounts.filter(({ action }) => action)) {
        try {
          if (!(await erase(account))) {
            if (failure) throw failure;
            return { reported, erased };
          }
        } catch (error: unknown) {
          failure ??= error;
        }
      }
      accounts = (await database.privacyAccounts(site)).filter(
        ({ nextReportAt, action }) => !action && nextReportAt <= now(),
      );
      const batch = accounts.slice(0, 90);
      if (
        !batch.length ||
        now() >= deadline ||
        (await database.leaseSecondsRemaining(site, "privacy-rate-limit")) > 0
      ) {
        await reconcile();
        if (failure) throw failure;
        return { reported, erased };
      }
      let result: PrivacyReport;
      try {
        result = await report(
          batch.map(({ accountId, updatedAt }) => ({ accountId, updatedAt })),
        );
      } catch (error: unknown) {
        if (error instanceof JiraError && error.status === 429)
          await database.acquireLease(
            site,
            "privacy-rate-limit",
            "reporting",
            error.retryAfterSeconds ?? 3600,
          );
        throw error;
      }
      await database.recordPrivacyReports(
        site,
        batch.map(({ accountId }) => ({
          accountId,
          nextReportAt: now() + result.cycleSeconds * 1000,
          action: result.updates.find(
            (update) => update.accountId === accountId,
          )?.status,
        })),
      );
      reported += batch.length;
      for (const account of batch) {
        if (now() >= deadline) break;
        const action = result.updates.find(
          ({ accountId }) => accountId === account.accountId,
        )?.status;
        if (action) {
          try {
            if (!(await erase({ ...account, action }))) break;
          } catch (error: unknown) {
            failure ??= error;
          }
        }
      }
      await reconcile();
      if (failure) throw failure;
      return { reported, erased };
    } finally {
      await database.releaseLease(site, "sample", owner);
    }
  };
}
