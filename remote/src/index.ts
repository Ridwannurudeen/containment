import * as jose from "jose";
import { FORGE_JWKS_URL, loadConfig } from "./config.js";
import { jsonLinesLogger, logRuntimeDiagnostics } from "./log.js";
import { createApp } from "./server.js";
import { LabStore } from "./store.js";

const config = loadConfig(process.env);
const log = jsonLinesLogger(config.logFile);
logRuntimeDiagnostics(log);
const { app } = createApp({
  appAri: config.appAri,
  keys: jose.createRemoteJWKSet(new URL(FORGE_JWKS_URL)),
  log,
  store: new LabStore(config.dbFile),
  policy: config.policy,
  writeBackMode: config.writeBackMode,
});

app.listen(config.port, config.host, () => {
  log({
    event: "server.listening",
    host: config.host,
    port: config.port,
    appAri: config.appAri,
    dbFile: config.dbFile,
    policy: config.policy,
    writeBackMode: config.writeBackMode,
  });
});
