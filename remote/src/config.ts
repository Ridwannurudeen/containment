import { DEFAULT_RETENTION, type RetentionPolicy } from "./retention.js";

export const FORGE_JWKS_URL =
  "https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json";
export const FIT_ISSUER = "forge/invocation-token";
export const PUBLIC_BASE_URL = "https://asfound.gudman.xyz";

export type WriteBackMode = "user" | "system" | "both" | "none";
export type PolicyModel = "step" | "linear";

export interface Config {
  appAri: string;
  appAris: string[];
  port: number;
  host: string;
  logFile: string;
  dbFile: string;
  retention: RetentionPolicy;
}

const APP_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function appAriFrom(appId: string): string {
  const uuid = appId.replace(/^ari:cloud:ecosystem::app\//, "");
  if (!APP_UUID.test(uuid)) {
    throw new Error(`App id must be the app UUID or its ARI, got "${appId}"`);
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
  const allowedAppIds = env.ALLOWED_APP_IDS ?? env.FORGE_APP_ID;
  if (!allowedAppIds) {
    throw new Error(
      "ALLOWED_APP_IDS or FORGE_APP_ID is required (app UUIDs or ARIs from forge/manifest.yml)",
    );
  }
  const appAris = allowedAppIds.split(",").map((id) => appAriFrom(id.trim()));
  return {
    appAri: appAris[0],
    appAris,
    port: positiveNumber("PORT", env.PORT, 8791),
    host: env.HOST ?? "127.0.0.1",
    logFile: env.LOG_FILE ?? "logs/invocations.jsonl",
    dbFile: env.DB_FILE ?? "data/asfound.db",
    retention: {
      taskDays: positiveNumber("TASK_RETENTION_DAYS", env.TASK_RETENTION_DAYS, DEFAULT_RETENTION.taskDays),
      hashDays: positiveNumber("HASH_RETENTION_DAYS", env.HASH_RETENTION_DAYS, DEFAULT_RETENTION.hashDays),
      logDays: positiveNumber("LOG_RETENTION_DAYS", env.LOG_RETENTION_DAYS, DEFAULT_RETENTION.logDays),
      sweepMinutes: positiveNumber("RETENTION_SWEEP_MINUTES", env.RETENTION_SWEEP_MINUTES, DEFAULT_RETENTION.sweepMinutes),
    },
  };
}
