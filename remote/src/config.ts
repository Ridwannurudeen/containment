export const FORGE_JWKS_URL =
  "https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json";
export const FIT_ISSUER = "forge/invocation-token";
export const PUBLIC_BASE_URL = "https://asfound.gudman.xyz";

export type WriteBackMode = "user" | "system" | "both" | "none";
export type PolicyModel = "step" | "linear";

export interface Config {
  appAri: string;
  port: number;
  host: string;
  logFile: string;
  dbFile: string;
  writeBackMode: WriteBackMode;
  policy: PolicyModel;
}

const APP_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function appAriFrom(appId: string): string {
  const uuid = appId.replace(/^ari:cloud:ecosystem::app\//, "");
  if (!APP_UUID.test(uuid)) {
    throw new Error(
      `FORGE_APP_ID must be the app UUID or its ARI, got "${appId}"`,
    );
  }
  return `ari:cloud:ecosystem::app/${uuid}`;
}

function positiveNumber(
  name: string,
  raw: string | undefined,
  fallback: number,
): number {
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number, got "${raw}"`);
  }
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  if (!env.FORGE_APP_ID) {
    throw new Error(
      "FORGE_APP_ID is required (the app id that `forge register` writes into forge/manifest.yml)",
    );
  }
  const writeBackMode = (env.WRITE_BACK_MODE ?? "user") as WriteBackMode;
  if (!["user", "system", "both", "none"].includes(writeBackMode)) {
    throw new Error(
      `WRITE_BACK_MODE must be user, system, both or none, got "${writeBackMode}"`,
    );
  }
  const policy = (env.POLICY_MODEL ?? "step") as PolicyModel;
  if (!["step", "linear"].includes(policy)) {
    throw new Error(`POLICY_MODEL must be step or linear, got "${policy}"`);
  }
  return {
    appAri: appAriFrom(env.FORGE_APP_ID),
    port: positiveNumber("PORT", env.PORT, 8791),
    host: env.HOST ?? "127.0.0.1",
    logFile: env.LOG_FILE ?? "logs/invocations.jsonl",
    dbFile: env.DB_FILE ?? "data/asfound.db",
    writeBackMode,
    policy,
  };
}
