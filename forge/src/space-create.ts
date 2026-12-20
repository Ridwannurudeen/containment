import { NeedsAuthenticationError, NotAllowedError, ProxyRequestError } from "@forge/api";
import { randomUUID } from "node:crypto";
import { APP_ERROR_CODE, appError } from "./app-error.ts";
import type { Database } from "./database.ts";
import { JiraError, type Jira } from "./jira.ts";
import { WRITE_LEASE_SECONDS } from "./service.ts";

export interface FreshSpaceDependencies {
  db: Pick<Database,
    "acquireLease" | "releaseLease" | "leaseSecondsRemaining" | "getSettings" | "listRecords" |
    "getFreshSpaceClaim" | "reserveFreshSpace" | "recordFreshSpaceId" | "discardFreshSpaceClaim"
  >;
  jira: Pick<Jira, "freshSpaceLead" | "freshSpaceProject" | "createSoftwareSpace">;
}

const claimShape = /^([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})(?::([1-9]\d{0,19}))?$/;
const cooldownLease = "space-create-rate-limit";
const projectKey = (token: string) => `AF${token.slice(0, 8).toUpperCase()}`;
const marker = (token: string) => `Created by Containment Configure. Setup reference: ${token}`;
const pending = (key: string) => appError(APP_ERROR_CODE,
  `Jira has not confirmed software space ${key}. Retry to check for it, or choose an existing space.`,
);

function permissionDenied(error: unknown): boolean {
  return error instanceof NeedsAuthenticationError || error instanceof NotAllowedError ||
    ((error instanceof JiraError || error instanceof ProxyRequestError) && [401, 403].includes(error.status));
}

async function readSpace<T>(read: () => Promise<T>, pendingKey?: string): Promise<T> {
  try {
    return await read();
  } catch (error: unknown) {
    if (!permissionDenied(error)) throw error;
    throw appError(APP_ERROR_CODE, pendingKey
      ? `Jira denied permission to verify software space ${pendingKey}. Check the app consent and your Jira administrator permissions. Retry to check for it, or choose an existing space.`
      : "Jira denied permission to prepare a fresh software space. Check the app consent and your Jira administrator permissions, or choose an existing space.");
  }
}

async function verifiedSpace(jira: FreshSpaceDependencies["jira"], token: string, projectId?: string) {
  const key = projectKey(token);
  const project = await readSpace(() => jira.freshSpaceProject(projectId ?? key), key);
  if (!project) throw pending(key);
  if (
    !/^[1-9]\d{0,19}$/.test(project.id) ||
    project.key !== key || !project.name.trim() || project.description !== marker(token) ||
    (projectId !== undefined && project.id !== projectId)
  )
    throw appError(APP_ERROR_CODE,
      `Jira could not confirm ownership of software space ${key}. Choose an existing space.`,
    );
  if (project.projectTypeKey !== "software" || project.style !== "next-gen")
    throw appError(APP_ERROR_CODE,
      `Jira has not confirmed ${key} as a team-managed software space. Retry or choose an existing space.`,
    );
  return { id: project.id, key: project.key, name: project.name };
}

export async function recoverFreshSpaceReceipt({ db, jira }: FreshSpaceDependencies, site: string) {
  const claim = await db.getFreshSpaceClaim(site);
  const match = claim === undefined ? null : claimShape.exec(claim);
  if (!match?.[2]) return undefined;
  try {
    return await verifiedSpace(jira, match[1], match[2]);
  } catch {
    // Recovery is optional on Reload. Without proof the manual picker is still available.
    return undefined;
  }
}

export async function createFreshSpace(dependencies: FreshSpaceDependencies, site: string) {
  const { db, jira } = dependencies;
  const owner = randomUUID();
  if (!(await db.acquireLease(site, "sample", owner, WRITE_LEASE_SECONDS)))
    throw appError(APP_ERROR_CODE, "Lab setup is already running. Retry shortly.");
  try {
    if (await db.getSettings(site) || (await db.listRecords(site)).length)
      throw appError(APP_ERROR_CODE,
        "Lab settings or sample records already exist. Use the software space picker to change spaces.",
      );

    const claim = await db.getFreshSpaceClaim(site);
    if (claim !== undefined) {
      const match = claimShape.exec(claim);
      if (!match)
        throw appError(APP_ERROR_CODE, "The software space receipt is invalid. Choose an existing space.");
      const [, token, projectId] = match;
      const project = await verifiedSpace(jira, token, projectId);
      if (!projectId) await db.recordFreshSpaceId(site, token, project.id);
      return project;
    }

    const cooldown = await db.leaseSecondsRemaining(site, cooldownLease);
    if (cooldown > 0)
      throw appError(APP_ERROR_CODE, `Jira reached its rate limit. Wait at least ${cooldown} seconds before retrying.`);

    const leadAccountId = await readSpace(() => jira.freshSpaceLead());
    for (let attempt = 0; attempt < 3; attempt++) {
      const token = randomUUID();
      const key = projectKey(token);
      if (await readSpace(() => jira.freshSpaceProject(key))) continue;
      if (!(await db.reserveFreshSpace(site, token))) throw pending(key);

      let id: string;
      try {
        id = await jira.createSoftwareSpace({
          key, name: `Containment Lab ${key}`, description: marker(token), leadAccountId,
        });
      } catch (error: unknown) {
        const invalid = error instanceof JiraError && error.status === 400;
        if (invalid || permissionDenied(error)) {
          await db.discardFreshSpaceClaim(site, token);
          throw appError(APP_ERROR_CODE, invalid
            ? "Jira rejected the new software space. The key or name may be in use. Retry or choose an existing space."
            : "Jira denied permission to create a software space. Check the app consent and your Jira administrator permissions, or choose an existing space.");
        }
        if (error instanceof JiraError && error.status === 429) {
          const delay = error.retryAfterSeconds ?? 2;
          // SQL counts whole seconds. Store the cooldown before clearing the claim.
          if (delay > 0 && !(await db.acquireLease(site, cooldownLease, token, delay + 1)))
            throw pending(key);
          await db.discardFreshSpaceClaim(site, token);
          throw error;
        }
        // An ambiguous POST can still complete. A missing lookup never authorizes another POST.
        throw pending(key);
      }
      await db.recordFreshSpaceId(site, token, id);
      return await verifiedSpace(jira, token, id);
    }
    throw appError(APP_ERROR_CODE,
      "The generated software space keys are already in use. Retry or choose an existing space.",
    );
  } finally {
    await db.releaseLease(site, "sample", owner);
  }
}
