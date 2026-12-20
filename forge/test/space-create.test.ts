import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { NeedsAuthenticationError, ProxyRequestError } from "@forge/api";
import { SELECTABLE_SAMPLES } from "../../shared/sample-lab.ts";
import { createAdminResolver } from "../src/index.ts";
import { Jira } from "../src/jira.ts";
import { LabService } from "../src/service.ts";
import { adminReplies } from "../ui/src/admin-replies.ts";
import { decodeReply, type Contract } from "../ui/src/platform-reply.ts";
import {
  createWorld, LINK_TYPE_ID, PROJECT_ID, response, SITE, TASK_ISSUE_TYPE_ID,
  type ResolverReply,
} from "./setup-world.ts";

const method = "createProject";
const template = "com.pyxis.greenhopper.jira:gh-simplified-agility-kanban";
type Created = { id: string; key: string; name: string };
type ProjectRequest = {
  key: string; name: string; description: string;
  projectTypeKey: string; projectTemplateKey: string; leadAccountId: string;
};

function fixture(t: TestContext, createdId = "14000") {
  const world = createWorld({
    fixture: "team-managed-workflow.json", projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID, projectShape: "standard",
    linkShape: "standard", releaseStatus: "Done", payloadShape: "string",
  });
  t.after(() => world.close());
  const posts: ProjectRequest[] = [];
  const deleted: string[] = [];
  const inventory = new Map<string, ProjectRequest & { id: string }>();
  const preReads: string[] = [];
  let denied = false;
  let proxyError: Error | undefined;
  let redirectReceipt = false;
  let rateLimit = false;
  let denyRead: "lead" | "key" | "proof" | undefined;
  let proofLimited = false;
  let searchLag = false;
  let savedProjectReply: { id: string; projectTypeKey: string } | 403 | undefined;
  let admin = true;
  let collide = false;
  let lost: "before" | "after" | undefined;
  let pause: (() => Promise<void>) | undefined;

  const jira = new Jira(async (path, options) => {
    if (path === "/rest/api/3/mypermissions?permissions=ADMINISTER")
      return response(200, { permissions: { ADMINISTER: { havePermission: admin } } });
    if (path === "/rest/api/3/myself")
      return denyRead === "lead" ? response(403) : response(200, { accountId: "account-admin" });
    if (searchLag && path.startsWith("/rest/api/3/project/search?"))
      return response(200, { isLast: true, values: [] });
    if (savedProjectReply !== undefined && path === `/rest/api/3/project/${PROJECT_ID}`)
      return savedProjectReply === 403 ? response(403) : response(200, { ...savedProjectReply, key: "WRONG", name: "Private wrong project" });
    if (path === "/rest/api/3/project" && options.method === "POST") {
      const body = JSON.parse(options.body!) as ProjectRequest;
      posts.push(body);
      await pause?.();
      if (proxyError) throw proxyError;
      if (denied) return response(403, { errorMessages: ["private denied details"] });
      if (rateLimit) return { ...response(429), headers: new Headers({ "Retry-After": "2" }) };
      if (lost === "before") throw Error("The write outcome is unknown");
      if (inventory.has(body.key)) return response(400);
      const id = String(Number(createdId) + inventory.size);
      inventory.set(body.key, { ...body, id });
      if (lost === "after") throw Error("Lost POST acknowledgement");
      if (redirectReceipt) {
        inventory.set("OTHER", { ...body, key: "OTHER", description: "", id: "98765" });
        return response(201, { id: 98765, key: body.key });
      }
      return response(201, { id: Number(id), key: body.key });
    }
    const key = /^\/rest\/api\/3\/project\/([^/?]+)$/.exec(path)?.[1];
    if (key !== undefined && (key !== PROJECT_ID ||
        [...inventory.values()].some((project) => project.id === key))) {
      if (options.method === "DELETE") {
        deleted.push(key);
        return response(204);
      }
      preReads.push(key);
      if (denyRead === (posts.length ? "proof" : "key"))
        throw new ProxyRequestError(403, "private read details");
      if (proofLimited && posts.length) return response(429);
      if (collide && preReads.length === 1) {
        inventory.set(key, {
          id: "98765", key, name: "Existing space", description: "Owned elsewhere",
          projectTypeKey: "software", projectTemplateKey: template, leadAccountId: "other",
        });
      }
      const project = inventory.get(key) ?? [...inventory.values()].find((entry) => entry.id === key);
      return project
        ? response(200, { ...project, simplified: true, style: "next-gen" })
        : response(404);
    }
    return world.userTransport(path, options);
  });
  const service = new LabService(world.db, jira, undefined, undefined, 0);
  const capabilities = { freshSpace: { db: world.db, jira } };
  const handler = createAdminResolver({
    ...capabilities, db: world.db, jira, user: jira, service,
    appContext: () => ({}), recordsMode: "jira", selectable: SELECTABLE_SAMPLES,
    prepareStorage: async () => { await world.invokeAdmin("prepareStorage"); },
    preflightWorkflow: async () => assert.fail("Unexpected preflight"),
    installGate: async () => assert.fail("Unexpected gate install"),
    selfTest: async () => assert.fail("Unexpected self-test"),
  });
  const invoke = async (functionKey = method, payload: unknown = {}): Promise<ResolverReply> =>
    handler({ call: { functionKey, payload }, context: { cloudId: SITE } }) as Promise<ResolverReply>;

  return {
    ...world, invoke, posts, preReads, inventory, deleted,
    async prepare() {
      for (let i = 0; i < 10; i++) {
        const ready = await world.invokeAdmin("prepareStorage");
        if (ready.ok) return;
      }
      assert.fail("Storage did not become ready");
    },
    deny(value: boolean) { denied = value; },
    proxyError(error: Error | undefined) { proxyError = error; },
    redirectReceipt() { redirectReceipt = true; },
    limitPost(value: boolean) { rateLimit = value; },
    limitProof(value: boolean) { proofLimited = value; },
    denyRead(value?: "lead" | "key" | "proof") { denyRead = value; },
    delaySearch() { searchLag = true; },
    overrideSavedProject(value?: { id: string; projectTypeKey: string } | 403) { savedProjectReply = value; },
    allowAdmin(value: boolean) { admin = value; },
    collide() { collide = true; },
    lose(value: "before" | "after") { lost = value; },
    pause(pending: () => Promise<void>) { pause = pending; },
  };
}

function created(reply: ResolverReply): Created {
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.ok(reply.value);
  return reply.value.project as Created;
}

test("the project scope is explicitly present and configuration management is absent", async () => {
  const manifest = await readFile("manifest.yml", "utf8");
  assert.equal(/^    - write:project:jira\r?$/m.test(manifest), true);
  assert.match(manifest, /^    - read:project:jira\r?$/m);
  assert.doesNotMatch(manifest, /^    - manage:jira-configuration\r?$/m);
  assert.doesNotMatch(manifest, /^    - manage:jira-project\r?$/m);
});

test("only a Jira administrator reaches the create operation", async (t) => {
  const app = fixture(t);
  app.allowAdmin(false);
  assert.deepEqual(await app.invoke(), {
    ok: false, error: "Jira administrator permission is required.",
  });
  assert.equal(app.posts.length, 0);
  assert.equal(app.preReads.length, 0);
});

test("creates the selected team-managed template, then returns the same project on retry", async (t) => {
  const app = fixture(t);
  await app.prepare();
  const project = created(await app.invoke());
  assert.deepEqual(created(await app.invoke()), project);
  assert.equal(await app.db.getSettings(SITE), undefined);
  assert.equal(app.posts.length, 1);
  assert.deepEqual(app.posts[0], {
    key: project.key, name: project.name, description: app.posts[0].description,
    projectTypeKey: "software", projectTemplateKey: template, leadAccountId: "account-admin",
  });
  assert.match(app.posts[0].description, /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/);
});

test("concurrent Create clicks and a competing settings save cannot send another project request", async (t) => {
  const app = fixture(t);
  await app.prepare();
  let postStarted!: () => void;
  let finishPost!: () => void;
  const started = new Promise<void>((resolve) => { postStarted = resolve; });
  const finish = new Promise<void>((resolve) => { finishPost = resolve; });
  app.pause(() => { postStarted(); return finish; });
  const first = app.invoke();
  const firstPost = await Promise.race([started.then(() => true), first.then(() => false, () => false)]);
  assert.ok(firstPost, "first invocation should reach the POST");
  try {
    assert.match((await app.invoke()).error!, /already|running|progress/i);
    const saving = await app.invoke("saveSettings", {
      projectId: PROJECT_ID, issueTypeId: TASK_ISSUE_TYPE_ID, linkTypeId: LINK_TYPE_ID,
      policy: "bounded", writeBack: "none", settingsVersion: null,
    });
    assert.match(saving.error!, /already|running|progress/i);
    assert.equal(await app.db.getSettings(SITE), undefined);
    assert.equal(app.posts.length, 1);
  } finally {
    finishPost();
  }
  const project = created(await first);
  assert.deepEqual(created(await app.invoke()), project);
});

test("a visible key collision is skipped before POST and the foreign project stays intact", async (t) => {
  const app = fixture(t);
  await app.prepare();
  app.collide();
  const project = created(await app.invoke());
  assert.equal(app.posts.length, 1);
  assert.equal(app.inventory.get(app.preReads[0])?.id, "98765");
  assert.notEqual(project.key, app.preReads[0]);
  assert.equal(app.deleted.length, 0);
});

test("a lost response after Jira creates the project is recovered by key and marker", async (t) => {
  const app = fixture(t);
  await app.prepare();
  app.lose("after");
  await app.invoke();
  const project = created(await app.invoke());
  assert.equal(project.id, [...app.inventory.values()][0].id);
  assert.equal(app.posts.length, 1);
});

test("an unknown outcome never sends a second POST or adopts a foreign project", async (t) => {
  const app = fixture(t);
  await app.prepare();
  app.lose("before");
  assert.match((await app.invoke()).error!, /retry|could not confirm/i);
  assert.match((await app.invoke()).error!, /retry|could not confirm/i);
  const original = app.posts[0];
  app.inventory.set(original.key, { ...original, description: "Foreign space", id: "98765" });
  assert.match((await app.invoke()).error!, /collis|already|belongs|could not confirm/i);
  assert.equal(app.posts.length, 1);
});

test("Jira permission denial has a clear message and can be retried after consent", async (t) => {
  const app = fixture(t);
  await app.prepare();
  app.deny(true);
  const reply = await app.invoke();
  assert.equal(reply.ok, false);
  assert.match(reply.error!, /permission|consent/i);
  assert.doesNotMatch(reply.error!, /private denied details/);
  app.deny(false);
  created(await app.invoke());
  assert.equal(app.inventory.size, 1);
});

test("a mismatched create receipt cannot select an unrelated project", async (t) => {
  const app = fixture(t);
  await app.prepare();
  app.redirectReceipt();
  assert.match((await app.invoke()).error!, /could not confirm ownership/i);
  assert.ok((await app.db.getFreshSpaceClaim(SITE))?.endsWith(":98765"));
  assert.match((await app.invoke()).error!, /could not confirm ownership/i);
  assert.match((await app.invoke()).error!, /could not confirm ownership/i);
  const request = app.posts[0];
  app.inventory.delete("OTHER");
  app.inventory.set(request.key, { ...request, id: "98765" });
  assert.equal(created(await app.invoke()).id, "98765");
  assert.equal(app.posts.length, 1);
});

test("a definitive create 429 permits a new explicit attempt only after the cooldown", async (t) => {
  const app = fixture(t);
  await app.prepare();
  app.limitPost(true);
  assert.match((await app.invoke()).error!, /wait at least 2 seconds/i);
  app.limitPost(false);
  assert.match((await app.invoke()).error!, /wait/i);
  assert.equal(app.posts.length, 1);
  assert.equal(app.inventory.size, 0);
  app.advanceSql(3);
  created(await app.invoke());
  assert.equal(app.posts.length, 2);
  assert.equal(app.inventory.size, 1);
});

test("a rate-limited proof after acknowledged creation keeps the claim and never retries POST", async (t) => {
  const app = fixture(t);
  await app.prepare();
  app.limitProof(true);
  assert.match((await app.invoke()).error!, /wait at least 2 seconds/i);
  const project = [...app.inventory.values()][0];
  assert.ok((await app.db.getFreshSpaceClaim(SITE))?.endsWith(`:${project.id}`));
  app.limitProof(false);
  app.advanceSql(30);
  app.inventory.clear();
  assert.match((await app.invoke()).error!, /has not confirmed/i);
  app.inventory.set(project.key, project);
  assert.equal(created(await app.invoke()).id, project.id);
  assert.equal(app.posts.length, 1);
});

test("denied lead and key reads give safe permission guidance before any create", async (t) => {
  const app = fixture(t);
  await app.prepare();
  for (const phase of ["lead", "key"] as const) {
    app.denyRead(phase);
    const reply = await app.invoke();
    assert.match(reply.error!, /permission.*consent/i);
    assert.doesNotMatch(reply.error!, /private/);
    assert.equal(app.posts.length, 0);
    assert.equal(await app.db.getFreshSpaceClaim(SITE), undefined);
  }
  app.denyRead();
  created(await app.invoke());
  assert.equal(app.posts.length, 1);
});

test("denied proof names the pending key and restored access recovers without another POST", async (t) => {
  const app = fixture(t);
  await app.prepare();
  app.denyRead("proof");
  const denied = await app.invoke();
  assert.match(denied.error!, /permission.*consent.*retry/i);
  assert.ok(denied.error!.includes(app.posts[0].key));
  assert.doesNotMatch(denied.error!, /private/);
  assert.match((await app.invoke()).error!, /permission/i);
  app.denyRead();
  assert.equal(created(await app.invoke()).id, "14000");
  assert.equal(app.posts.length, 1);
});

test("Configure can reconcile a lost bridge reply by proving the acknowledged receipt without writing", async (t) => {
  const app = fixture(t);
  await app.prepare();
  app.delaySearch();
  const project = created(await app.invoke());
  const receipt = await app.db.getFreshSpaceClaim(SITE);
  assert.equal((await app.invoke("bootstrap")).value?.recoveredProject, undefined);
  app.denyRead("proof");
  const denied = await app.invoke("bootstrap", { recoverFreshSpace: true });
  assert.equal(denied.ok, true, denied.error);
  assert.equal(denied.value?.recoveredProject, undefined);
  app.denyRead();
  const loaded = await app.invoke("bootstrap", { recoverFreshSpace: true });
  assert.equal(loaded.ok, true, loaded.error);
  assert.deepEqual(loaded.value?.recoveredProject, project);
  assert.equal(await app.db.getFreshSpaceClaim(SITE), receipt);
  assert.equal(app.posts.length, 1);
});

test("cold bootstrap resolves a saved software space missing from search and refuses to substitute another", async (t) => {
  const app = fixture(t);
  await app.prepare();
  const saved = await app.invoke("saveSettings", {
    projectId: PROJECT_ID, issueTypeId: TASK_ISSUE_TYPE_ID, linkTypeId: LINK_TYPE_ID,
    policy: "bounded", writeBack: "none", settingsVersion: null,
  });
  assert.equal(saved.ok, true, saved.error);
  const before = await app.invoke("bootstrap");
  assert.equal(before.ok, true, before.error);
  app.delaySearch();
  const lagging = await app.invoke("bootstrap");
  assert.equal(lagging.ok, true, lagging.error);
  assert.deepEqual(lagging.value?.projects, (before.value?.projects as Created[]).map(({ id, key, name }) => ({ id, key, name, projectTypeKey: "software" })));
  for (const project of [
    403,
    { id: "70000", projectTypeKey: "software" },
    { id: PROJECT_ID, projectTypeKey: "business" },
  ] as const) {
    app.overrideSavedProject(project);
    const refused = await app.invoke("bootstrap");
    assert.deepEqual(refused, { ok: false, error: "The requested evidence is unavailable." });
  }
  assert.equal((await app.db.getSettings(SITE))?.projectId, PROJECT_ID);
  assert.equal(app.posts.length, 0);
});

test("Forge proxy authentication and permission denials give the same safe guidance", async (t) => {
  const app = fixture(t);
  await app.prepare();
  for (const error of [
    new NeedsAuthenticationError("private authentication detail", "atlassian-token-service-key"),
    new ProxyRequestError(403, "private permission detail"),
  ]) {
    app.proxyError(error);
    const reply = await app.invoke();
    assert.match(reply.error!, /permission|consent/i);
    assert.doesNotMatch(reply.error!, /private/);
  }
  app.proxyError(undefined);
  created(await app.invoke());
  assert.equal(app.inventory.size, 1);
});

test("manual selection and save work without creating any space and block Create after configuration", async (t) => {
  const app = fixture(t);
  await app.prepare();
  assert.equal((await app.invoke("bootstrap")).ok, true);
  assert.equal((await app.invoke("projectDetails", { projectId: PROJECT_ID })).ok, true);
  const saved = await app.invoke("saveSettings", {
    projectId: PROJECT_ID, issueTypeId: TASK_ISSUE_TYPE_ID, linkTypeId: LINK_TYPE_ID,
    policy: "bounded", writeBack: "none", settingsVersion: null,
  });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal((await app.db.getSettings(SITE))?.projectId, PROJECT_ID);
  assert.match((await app.invoke()).error!, /already|saved|configured/i);
  assert.equal(app.posts.length, 0);
});

test("the created space uses the Containment product name with its generated key prefix", async (t) => {
  const app = fixture(t);
  await app.prepare();
  const project = created(await app.invoke());
  assert.match(project.key, /^AF[0-9A-F]{8}$/);
  assert.equal(project.name, `Containment Lab ${project.key}`);
  assert.equal(app.posts[0].name, `Containment Lab ${project.key}`);
  assert.match(app.posts[0].description, /^Created by Containment Configure\. Setup reference: /);
});

test("the created space runs the real simulated setup and Reset reruns without project deletion", async (t) => {
  const app = fixture(t, PROJECT_ID);
  await app.prepare();
  const project = created(await app.invoke());
  assert.equal(project.id, app.options.projectId);
  const settings = {
    projectId: project.id, issueTypeId: TASK_ISSUE_TYPE_ID, linkTypeId: LINK_TYPE_ID,
    policy: "step", writeBack: "system", releaseStatus: "Done",
  };
  const requireValue = (reply: ResolverReply) => {
    assert.equal(reply.ok, true, reply.error);
    assert.ok(reply.value);
    return reply.value;
  };
  const issueTypes = requireValue(await app.invoke("projectDetails", { projectId: project.id }));
  assert.ok((issueTypes.issueTypes as { id: string }[]).some(({ id }) => id === TASK_ISSUE_TYPE_ID));
  const preflight = requireValue(await app.invokeAdmin("preflightWorkflow", settings));
  assert.equal(preflight.compatible, true, JSON.stringify(preflight));
  requireValue(await app.invokeAdmin("saveSettings", { ...settings, settingsVersion: null }));
  assert.equal((await app.db.getSettings(SITE))?.projectId, project.id);
  const receipt = await app.db.getFreshSpaceClaim(SITE);
  assert.ok(receipt?.endsWith(`:${project.id}`));

  async function guidedSetup() {
    let progress = requireValue(await app.invokeAdmin("createSample", {
      sample: "mass-v3", projectId: project.id,
    }));
    for (let i = 0; i < 80 && progress.done !== true; i++) {
      assert.equal(typeof progress.operation, "string");
      progress = requireValue(await app.invokeAdmin("createSample", { operation: progress.operation }));
    }
    assert.equal(progress.done, true);
    requireValue(await app.invokeAdmin("installReleaseGate"));
    const bootstrap = requireValue(await app.invokeAdmin("bootstrap"));
    const generation = (bootstrap.sample as { generation: unknown }).generation;
    assert.equal(typeof generation, "string");
    const verified = requireValue(await app.invokeAdmin("verifyReleaseGate", {
      generation, projectId: project.id, issueTypeId: TASK_ISSUE_TYPE_ID, releaseStatus: "Done",
    }));
    assert.equal(verified.verified, true, JSON.stringify(verified));
    return generation;
  }

  const generation = await guidedSetup();
  let reset = requireValue(await app.invokeAdmin("resetSample", { confirmation: "RESET", generation }));
  for (let i = 0; i < 80 && reset.done !== true; i++) {
    assert.equal(typeof reset.operation, "string");
    reset = requireValue(await app.invokeAdmin("resetSample", { operation: reset.operation }));
  }
  assert.equal(reset.done, true);
  assert.deepEqual(await app.db.listRecords(SITE), []);
  assert.equal((await app.db.getSettings(SITE))?.projectId, project.id);
  assert.equal(await app.db.getFreshSpaceClaim(SITE), receipt);
  assert.equal(app.inventory.get(project.key)?.id, project.id);
  await guidedSetup();
  assert.equal(app.posts.length, 1);
  assert.equal(app.deleted.length, 0);
});

test("Configure decodes a complete project receipt and rejects missing or invalid values", () => {
  const project = { id: "14000", key: "AFABCD", name: "Containment Lab AFABCD" };
  const contract: Contract = adminReplies;
  assert.deepEqual(decodeReply(contract, method, { ok: true, value: { project } }, {}), {
    ok: true, value: { project },
  });
  for (const id of ["", "not-a-number", 14000]) {
    assert.throws(() => decodeReply(contract, method, { ok: true, value: { project: { ...project, id } } }, {}));
  }
});
