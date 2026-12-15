import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import * as jose from "jose";
import { AGENT_NAME } from "../src/brand.js";
import { createFitVerifier, FitError } from "../src/fit.js";
import { RPC_PATH } from "../src/server.js";
import {
  APP_ARI,
  assignmentRequest,
  type Harness,
  KID,
  makeKeys,
  pinNotebook,
  signFit,
  startHarness,
  type TestKeys,
  unsignedToken,
} from "./helpers.js";

const TWIN_ARI =
  "ari:cloud:ecosystem::app/66666666-7777-4888-8999-aaaaaaaaaaaa";
const UNKNOWN_ARI =
  "ari:cloud:ecosystem::app/99999999-9999-4999-8999-999999999999";

describe("Forge Invocation Token verification", () => {
  let keys: TestKeys;
  before(async () => {
    keys = await makeKeys();
  });

  test("accepts a valid token and returns its claims", async () => {
    const verify = createFitVerifier(APP_ARI, keys.jwks);
    const claims = await verify(`Bearer ${await signFit(keys.privateKey)}`);
    assert.equal(claims.iss, "forge/invocation-token");
    assert.equal(claims.app?.id, APP_ARI);
    assert.equal(claims.app?.environment?.type, "PRODUCTION");
  });

  test("rejects an expired token", async () => {
    const verify = createFitVerifier(APP_ARI, keys.jwks);
    const past = Math.floor(Date.now() / 1000) - 600;
    const token = await signFit(keys.privateKey, {
      issuedAt: past,
      expiresIn: past + 25,
    });
    await assert.rejects(
      verify(`Bearer ${token}`),
      (error) => error instanceof FitError && /exp/.test(error.message),
    );
  });

  test("rejects a token for another app (wrong audience)", async () => {
    const verify = createFitVerifier(APP_ARI, keys.jwks);
    const other =
      "ari:cloud:ecosystem::app/99999999-9999-4999-8999-999999999999";
    const token = await signFit(keys.privateKey, {
      audience: other,
      appId: other,
    });
    await assert.rejects(
      verify(`Bearer ${token}`),
      (error) => error instanceof FitError && /aud/.test(error.message),
    );
  });

  test("rejects a token whose app.id claim differs from the audience", async () => {
    const verify = createFitVerifier(APP_ARI, keys.jwks);
    const token = await signFit(keys.privateKey, {
      appId: "ari:cloud:ecosystem::app/99999999-9999-4999-8999-999999999999",
    });
    await assert.rejects(verify(`Bearer ${token}`), FitError);
  });

  test("accepts either allowed app with its matching audience", async () => {
    const verify = createFitVerifier([APP_ARI, TWIN_ARI], keys.jwks);
    for (const appId of [APP_ARI, TWIN_ARI]) {
      const token = await signFit(keys.privateKey, { appId, audience: appId });
      assert.equal((await verify(`Bearer ${token}`)).app?.id, appId);
    }
  });

  test("rejects crossing app.id and audience between two allowed apps", async () => {
    const verify = createFitVerifier([APP_ARI, TWIN_ARI], keys.jwks);
    for (const [appId, audience] of [
      [APP_ARI, TWIN_ARI],
      [TWIN_ARI, APP_ARI],
    ]) {
      const token = await signFit(keys.privateKey, { appId, audience });
      await assert.rejects(verify(`Bearer ${token}`), FitError);
    }
  });

  test("rejects an unknown app even with an allowed audience", async () => {
    const verify = createFitVerifier([APP_ARI, TWIN_ARI], keys.jwks);
    const token = await signFit(keys.privateKey, { appId: UNKNOWN_ARI });
    await assert.rejects(verify(`Bearer ${token}`), FitError);
  });

  test("matches app.id exactly", async () => {
    const verify = createFitVerifier([APP_ARI, TWIN_ARI], keys.jwks);
    const token = await signFit(keys.privateKey, {
      appId: `${TWIN_ARI}/extra`,
      audience: TWIN_ARI,
    });
    await assert.rejects(verify(`Bearer ${token}`), FitError);
  });

  test("accepts an audience array only when it contains the allowed app.id", async () => {
    const verify = createFitVerifier([APP_ARI, TWIN_ARI], keys.jwks);
    const sign = (audience: string[], appId: string) =>
      new jose.SignJWT({ app: { id: appId } })
        .setProtectedHeader({ alg: "RS256", kid: KID })
        .setIssuer("forge/invocation-token")
        .setAudience(audience)
        .setExpirationTime("25s")
        .sign(keys.privateKey);
    assert.equal(
      (await verify(`Bearer ${await sign([APP_ARI, TWIN_ARI], TWIN_ARI)}`)).app
        ?.id,
      TWIN_ARI,
    );
    await assert.rejects(
      verify(`Bearer ${await sign([APP_ARI, UNKNOWN_ARI], TWIN_ARI)}`),
      FitError,
    );
  });

  test("rejects an unsigned (alg none) token", async () => {
    const verify = createFitVerifier(APP_ARI, keys.jwks);
    await assert.rejects(verify(`Bearer ${unsignedToken()}`), FitError);
  });

  test("rejects a token signed by a key that is not in the JWKS", async () => {
    const verify = createFitVerifier(APP_ARI, keys.jwks);
    const stranger = await makeKeys();
    await assert.rejects(
      verify(`Bearer ${await signFit(stranger.privateKey)}`),
      FitError,
    );
  });

  test("rejects a missing or non-bearer Authorization header", async () => {
    const verify = createFitVerifier(APP_ARI, keys.jwks);
    await assert.rejects(verify(undefined), FitError);
    await assert.rejects(verify("Basic abc"), FitError);
  });
});

describe("notebook trust endpoint authentication", () => {
  let harness: Harness;
  before(async () => {
    harness = await startHarness();
  });
  after(() => harness.close());

  test("accepts signed Lab UI resolver updates and the existing notebook functions", async () => {
    for (const moduleKey of [
      "lab-ui-resolver",
      "lab-resolver",
      "lab-issue-updated",
      "lab-reconcile",
    ]) {
      assert.equal(
        (await pinNotebook(harness, "a".repeat(64), moduleKey)).status,
        204,
        moduleKey,
      );
      assert.equal(
        (await pinNotebook(harness, null, moduleKey)).status,
        204,
        `${moduleKey} can revoke notebook trust`,
      );
    }
  });

  test("rejects signed unknown modules and the ordinary A2A connector on notebook trust", async () => {
    for (const moduleKey of [
      "unknown-module",
      "lab-ui-resolver-extra",
      "a2a-json-rpc",
    ]) {
      const response = await pinNotebook(harness, "a".repeat(64), moduleKey);
      assert.equal(response.status, 403, moduleKey);
      assert.deepEqual(await response.json(), {
        error: "Forge notebook function required",
      });
    }
  });

  test("rejects missing and unsigned FITs on notebook trust", async () => {
    for (const authorization of [undefined, `Bearer ${unsignedToken()}`]) {
      const response = await fetch(`${harness.url}/notebook-trust`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(authorization ? { authorization } : {}),
        },
        body: JSON.stringify({ projectId: "10", revision: null }),
      });
      assert.equal(response.status, 401);
    }
  });

  test("continues to accept the ordinary signed A2A connector on JSON-RPC", async () => {
    const response = await harness.rpc({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method: "ListTasks",
      params: {},
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(body.result);
    assert.equal(body.error, undefined);
  });
});

describe("multi-app endpoint authentication", () => {
  let harness: Harness;
  before(async () => {
    harness = await startHarness({ appAris: [APP_ARI, TWIN_ARI] });
  });
  after(() => harness.close());

  const post = async (appId: string, audience = appId) =>
    fetch(`${harness.url}${RPC_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${await signFit(harness.keys.privateKey, {
          appId,
          audience,
        })}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: crypto.randomUUID(),
        method: "ListTasks",
        params: {},
      }),
    });

  test("accepts the Marketplace twin on the same endpoint", async () => {
    const response = await post(TWIN_ARI);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(body.result);
    assert.equal(body.error, undefined);
  });

  test("returns 401 for an unknown app", async () => {
    assert.equal((await post(UNKNOWN_ARI)).status, 401);
  });

  test("returns 401 when two allowed app claims do not match", async () => {
    assert.equal((await post(TWIN_ARI, APP_ARI)).status, 401);
  });
});

describe("JSON-RPC endpoint authentication (T3)", () => {
  let harness: Harness;
  before(async () => {
    harness = await startHarness();
  });
  after(() => harness.close());

  const post = (authorization?: string) =>
    fetch(`${harness.url}${RPC_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(authorization ? { authorization } : {}),
      },
      body: JSON.stringify(assignmentRequest("SendMessage")),
    });

  test("returns 401 with no Authorization header", async () => {
    assert.equal((await post()).status, 401);
  });

  test("returns 401 for an unsigned token", async () => {
    assert.equal((await post(`Bearer ${unsignedToken()}`)).status, 401);
  });

  test("returns 401 for a tampered token", async () => {
    const token = await signFit(harness.keys.privateKey);
    const [header, payload, signature] = token.split(".");
    const claims = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    claims.app.installationId = "ari:cloud:ecosystem::installation/attacker";
    const tampered = `${header}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.${signature}`;
    assert.equal((await post(`Bearer ${tampered}`)).status, 401);
  });

  test("logs every rejection and never reaches the agent", async () => {
    const rejected = harness.logs.filter(
      (record) => record.event === "auth.rejected",
    );
    assert.ok(rejected.length >= 3);
    assert.equal(
      harness.logs.filter((record) => record.event === "invocation").length,
      0,
    );
  });

  test("requires a signed health check and leaves the agent card public", async () => {
    assert.equal((await fetch(`${harness.url}/healthz`)).status, 401);
    const card = await (
      await fetch(`${harness.url}/.well-known/agent-card.json`)
    ).json();
    assert.equal(card.name, AGENT_NAME);
    assert.equal(card.capabilities.streaming, true);
    assert.equal(card.supportedInterfaces[0].protocolVersion, "1.0");
    assert.equal(
      card.supportedInterfaces[0].url,
      "https://asfound.gudman.xyz/a2a/json-rpc",
    );
  });
});

describe("notebook trust anchor contract", () => {
  let harness: Harness;
  before(async () => {
    harness = await startHarness();
  });
  after(() => harness.close());

  const send = async (body: object) =>
    fetch(`${harness.url}/notebook-trust`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${await signFit(harness.keys.privateKey, { moduleKey: "lab-resolver" })}`,
      },
      body: JSON.stringify(body),
    });

  test("accepts a numeric anchor or null alongside a revision or null", async () => {
    for (const body of [
      { projectId: "10", revision: "a".repeat(64), anchorIssueId: "10042" },
      { projectId: "10", revision: null, anchorIssueId: "10042" },
      { projectId: "10", revision: "a".repeat(64), anchorIssueId: null },
      { projectId: "10", revision: null, anchorIssueId: null },
    ])
      assert.equal((await send(body)).status, 204, JSON.stringify(body));
  });

  test("refuses a missing, non-numeric or oversized anchor", async () => {
    for (const body of [
      { projectId: "10", revision: null },
      { projectId: "10", revision: null, anchorIssueId: 42 },
      { projectId: "10", revision: null, anchorIssueId: "LAB-1" },
      { projectId: "10", revision: null, anchorIssueId: "" },
      { projectId: "10", revision: null, anchorIssueId: "1".repeat(21) },
    ])
      assert.equal((await send(body)).status, 400, JSON.stringify(body));
  });

  test("accepts a larger saved-onset registration and rejects malformed or reset metadata", async () => {
    const savedOnsets = Array.from({ length: 8 }, (_, index) => ({
      calibrationId: `CAL-${index + 1}`,
      onset: {
        date: "2026-07-14T09:00:00.000Z",
        issueId: String(10042 + index),
        issueKey: `LAB-${42 + index}`,
        proposedBy: "fictional-proposer",
        approvedBy: "fictional-approver",
      },
    }));
    const body = {
      projectId: "10",
      revision: "a".repeat(64),
      anchorIssueId: "10042",
      savedOnsets,
    };
    assert.ok(Buffer.byteLength(JSON.stringify(body)) > 1024);
    const registered = await send(body);
    assert.equal(registered.status, 204);
    assert.equal(registered.headers.get("X-AsFound-Notebook-Onsets"), "2");
    assert.equal(await registered.text(), "");
    for (const input of [
      { ...body, revision: null },
      { ...body, savedOnsets: "not a list" },
      { ...body, savedOnsets: [savedOnsets[0], savedOnsets[0]] },
      {
        ...body,
        savedOnsets: [{
          ...savedOnsets[0],
          onset: {
            ...savedOnsets[0].onset,
            approvedBy: savedOnsets[0].onset.proposedBy,
          },
        }],
      },
    ]) {
      const response = await send(input);
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { error: "invalid notebook saved onsets" });
    }
    assert.equal((await send({ ...body, revision: null, savedOnsets: [] })).status, 204);
    assert.doesNotMatch(
      JSON.stringify(harness.logs),
      /fictional-(proposer|approver)|2026-07-14T09:00:00\.000Z/,
    );
  });
});
