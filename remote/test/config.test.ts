import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { appAriFrom, loadConfig } from "../src/config.js";
import { APP_ARI } from "./helpers.js";

const TWIN_UUID = "66666666-7777-4888-8999-aaaaaaaaaaaa";
const TWIN_ARI = `ari:cloud:ecosystem::app/${TWIN_UUID}`;

describe("remote runtime configuration", () => {
  test("keeps FORGE_APP_ID as the single-app default", () => {
    assert.deepEqual(loadConfig({ FORGE_APP_ID: APP_ARI }), {
      appAri: APP_ARI,
      appAris: [APP_ARI],
      port: 8791,
      host: "127.0.0.1",
      logFile: "logs/invocations.jsonl",
      dbFile: "data/asfound.db",
      retention: { taskDays: 30, hashDays: 90, logDays: 14, sweepMinutes: 60 },
    });
  });

  test("accepts comma-separated UUIDs and ARIs for multiple apps", () => {
    const config = loadConfig({
      ALLOWED_APP_IDS: ` ${APP_ARI}, ${TWIN_UUID} `,
    });
    assert.deepEqual(config.appAris, [APP_ARI, TWIN_ARI]);
    assert.equal(config.appAri, APP_ARI);
  });

  test("an explicit allow-list replaces the legacy app id", () => {
    const config = loadConfig({
      ALLOWED_APP_IDS: TWIN_UUID,
      FORGE_APP_ID: APP_ARI,
    });
    assert.deepEqual(config.appAris, [TWIN_ARI]);
  });

  test("rejects missing, empty, malformed and partially empty allow-lists", () => {
    for (const env of [
      {},
      { FORGE_APP_ID: "" },
      { ALLOWED_APP_IDS: "", FORGE_APP_ID: APP_ARI },
      { ALLOWED_APP_IDS: " " },
      { ALLOWED_APP_IDS: `${APP_ARI},` },
      { ALLOWED_APP_IDS: `,${APP_ARI}` },
      { ALLOWED_APP_IDS: `${APP_ARI},not-an-app` },
    ]) {
      assert.throws(() => loadConfig(env));
    }
  });

  test("does not configure site policy or write-back from global env", () => {
    const config = loadConfig({
      FORGE_APP_ID: APP_ARI,
      POLICY_MODEL: "linear",
      WRITE_BACK_MODE: "both",
    });
    assert.equal("policy" in config, false);
    assert.equal("writeBackMode" in config, false);
  });

  test("rejects malformed app ids", () => {
    assert.equal(appAriFrom(TWIN_UUID), TWIN_ARI);
    assert.equal(appAriFrom(TWIN_ARI), TWIN_ARI);
    for (const id of ["*", "not-an-app", `${TWIN_ARI}/extra`]) {
      assert.throws(() => appAriFrom(id));
    }
  });
});
