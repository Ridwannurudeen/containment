import * as jose from "jose";
import { FORGE_JWKS_URL, loadConfig } from "./config.js";
import { jsonLinesLogger, logRuntimeDiagnostics } from "./log.js";
import { createApp } from "./server.js";
import { LabStore } from "./store.js";
import { healthSecretFrom } from "./health.js";
import { benchSecretFrom } from "./bench.js";

const config = loadConfig(process.env);
const healthSecret = healthSecretFrom(process.env);
const log = jsonLinesLogger(config.logFile);
logRuntimeDiagnostics(log);
const { app } = createApp({
  appAri: config.appAri,
  appAris: config.appAris,
  healthSecret,
  benchSecret: benchSecretFrom(process.env),
  keys: jose.createRemoteJWKSet(new URL(FORGE_JWKS_URL)),
  log,
  logFile: config.logFile,
  retention: config.retention,
  store: new LabStore(config.dbFile, { seedSample: false }),
});

app.listen(config.port, config.host, () => {
  log({
    event: "server.listening",
    host: config.host,
    port: config.port,
    appAris: config.appAris,
    dbFile: config.dbFile,
  });
});
