import { NeedsAuthenticationError, NotAllowedError, ProxyRequestError } from "@forge/api";
import { randomUUID } from "node:crypto";
import { APP_ERROR_CODE, appError } from "./app-error.ts";
import type { Database } from "./database.ts";
import { JiraError, type Jira } from "./jira.ts";
import { WRITE_LEASE_SECONDS } from "./service.ts";

export interface FreshSpaceDependencies {
  db: Pick<Database,
    "acquireLease" | "releaseLease" | "getSettings" | "listRecords" |
    "getFreshSpaceClaim" | "reserveFreshSpace" | "confirmFreshSpace" | "discardFreshSpaceClaim"
  >;
  jira: Pick<Jira, "freshSpaceLead" | "freshSpaceProject" | "createSoftwareSpace">;
}

const claimShape = /^([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})(?::([1-9]\d{0,19}))?$/;
const projectKey = (token: string) => `AF${token.slice(0, 8).toUpperCase()}`;
const marker = (token: string) => `Created by Containment Configure. Setup reference: ${token}`;
const pending = (key: string) => appError(APP_ERROR_CODE,
  `Jira has not confirmed software space ${key}. Retry to check for it, or choose an existing space.`,
);

async function confirmedSpace(
  { db, jira }: FreshSpaceDependencies,
  site: string,
  token: string,
  projectId?: string,
  receivedId?: string,
) {
  const key = projectKey(token);
  const project = await jira.freshSpaceProject(projectId ?? key);
  if (!project) throw pending(key);
  const expectedId = projectId ?? receivedId;
  if (
    !/^[1-9]\d{0,19}$/.test(project.id) ||
    project.key !== key || project.description !== marker(token) ||
    (expectedId !== undefined && project.id !== expectedId)
  )
    throw appError(APP_ERROR_CODE,
      `Jira could not confirm ownership of software space ${key}. Choose an existing space.`,
    );
  if (project.projectTypeKey !== "software" || project.style !== "next-gen")
    throw appError(APP_ERROR_CODE,
      `Jira has not confirmed ${key} as a team-managed software space. Retry or choose an existing space.`,
    );
  if (!projectId) await db.confirmFreshSpace(site, token, project.id);
  return { id: project.id, key: project.key, name: project.name };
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
      return await confirmedSpace(dependencies, site, match[1], match[2]);
    }

    const leadAccountId = await jira.freshSpaceLead();
    for (let attempt = 0; attempt < 3; attempt++) {
      const token = randomUUID();
      const key = projectKey(token);
      if (await jira.freshSpaceProject(key)) continue;
      if (!(await db.reserveFreshSpace(site, token))) throw pending(key);

      let id: string;
      try {
        id = await jira.createSoftwareSpace({
          key, name: `As-Found Lab ${key}`, description: marker(token), leadAccountId,
        });
      } catch (error: unknown) {
        const invalid = error instanceof JiraError && error.status === 400;
        const denied = error instanceof NeedsAuthenticationError || error instanceof NotAllowedError ||
          ((error instanceof JiraError || error instanceof ProxyRequestError) && [401, 403].includes(error.status));
        if (invalid || denied) {
          await db.discardFreshSpaceClaim(site, token);
          throw appError(APP_ERROR_CODE, invalid
            ? "Jira rejected the new software space. The key or name may be in use. Retry or choose an existing space."
            : "Jira denied permission to create a software space. Check the app consent and your Jira administrator permissions, or choose an existing space.");
        }
        if (error instanceof JiraError && error.status === 429)
          throw appError(APP_ERROR_CODE, `${error.message} Retry checks for ${key}, or choose an existing space.`);
        // An ambiguous POST can still complete. A missing lookup never authorizes another POST.
        throw pending(key);
      }
      return await confirmedSpace(dependencies, site, token, undefined, id);
    }
    throw appError(APP_ERROR_CODE,
      "The generated software space keys are already in use. Retry or choose an existing space.",
    );
  } finally {
    await db.releaseLease(site, "sample", owner);
  }
}
