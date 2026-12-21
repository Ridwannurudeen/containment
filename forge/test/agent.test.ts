import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { type LookBackReport } from "../../shared/engine.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import { createAgentActions, type AgentTool } from "../src/actions.ts";
import { HELD_LABEL, mirror, type ContainmentRecord } from "../src/containment.ts";
import {
  Database,
  type MappedRecord,
  type SqlAdapter,
} from "../src/database.ts";
import { Jira, SAMPLE_LABEL, type JiraIssue } from "../src/jira.ts";
import { createAgentHandler, readOnlyJira } from "../src/mcp.ts";
import type { InstallationContext } from "../src/read-auth.ts";
import type { SiteSettings } from "../src/records.ts";
import { LabService, sampleRecords } from "../src/service.ts";

const forgeFile = (path: string) =>
  fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const read = (path: string) => readFileSync(forgeFile(path), "utf8");
const manifest = createRequire(import.meta.url)("yaml").parse(
  read("manifest.yml"),
);
const TOOLS: AgentTool[] = [
  "check_fit_for_use",
  "run_lookback",
  "list_suspect_results",
  "explain_verdict",
];
const ALL_TOOLS: string[] = [...TOOLS, "list_open_investigations"];
const SITE = "fictional-site";
const CONTEXT = {
  installContext: `ari:cloud:jira::site/${SITE}`,
  principal: { accountId: "fictional-reader" },
};
const SAMPLE = SAMPLES["mass-v2"];
const FAILURE = SAMPLE.failureId;

interface Agent {
  key: string;
  name: string;
  prompt: string;
  actions: string[];
  skills: string[];
  conversationStarters: string[];
}
const agent: Agent = manifest.modules["rovo:agent"][0];
const skill = manifest.modules["rovo:skill"][0];

function resourcePath(reference: string) {
  const match = /^resource:([A-Za-z0-9_-]+);(.+)$/.exec(reference);
  assert(match, `${reference} is not a resource reference`);
  const resource = manifest.resources.find(
    (entry: { key: string }) => entry.key === match[1],
  );
  assert(resource, `No resource ${match[1]}`);
  return `${resource.path}/${match[2]}`;
}

test("w2-a native agent is declared once, over exactly the five GET actions", () => {
  assert.equal(manifest.modules["rovo:agent"].length, 1);
  assert.equal(agent.key, "asfound-agent");
  assert(agent.name.length > 0 && agent.name.length <= 30);
  assert.deepEqual(agent.actions, ALL_TOOLS);
  assert.deepEqual(agent.skills, [skill.key]);
  assert(agent.conversationStarters.length >= 3);
  for (const key of agent.actions) {
    const action = manifest.modules.action.find(
      (entry: { key: string }) => entry.key === key,
    );
    assert(action, `${key} is not an action module`);
    assert.equal(action.actionVerb, "GET");
  }
  assert.equal(manifest.modules.action.length, 5);
});

test("w2-a skill sits over the same five actions and its directory is valid", () => {
  assert.equal(manifest.modules["rovo:skill"].length, 1);
  assert.deepEqual(skill.dependencies.tools, ALL_TOOLS);
  const directory = skill.source.dir as string;
  assert(!directory.startsWith("/") && !directory.includes(".."));
  const file = `${directory}/SKILL.md`;
  assert(existsSync(forgeFile(file)), `${file} is missing`);
  const text = read(file);
  const front = /^---\n([\s\S]*?)\n---\n/.exec(text.replace(/\r\n/g, "\n"));
  assert(front, "SKILL.md needs YAML frontmatter");
  const fields = createRequire(import.meta.url)("yaml").parse(front[1]);
  assert.equal(fields.name, directory.split("/").at(-1));
  assert(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(fields.name));
  assert(fields.name.length <= 55);
  assert(fields.description.length >= 50 && fields.description.length <= 1024);
  const allowed = String(fields["allowed-tools"]).split(" ");
  assert.deepEqual([...allowed].sort(), [...ALL_TOOLS].sort());
  assert(
    text.split("\n").length <= 500,
    "SKILL.md body must stay under 500 lines",
  );
  for (const tool of ALL_TOOLS) assert(text.includes(`\`${tool}\``), tool);
});

test("w2-a prompt is a declared resource file", () => {
  const file = resourcePath(agent.prompt);
  assert(existsSync(forgeFile(file)), `${file} is missing`);
  assert(read(file).trim().length > 500);
});

test("the native release retains only Jira, Graph and privacy scopes", () => {
  assert.equal(manifest.modules["rovo:agentConnector"], undefined);
  assert.equal(manifest.modules.endpoint, undefined);
  assert.equal(manifest.remotes, undefined);
  assert.deepEqual(manifest.permissions.scopes, [
    "read:app-data:jira",
    "write:app-data:jira",
    "read:jira-work",
    "read:jira-user",
    "write:jira-work",
    "write:project:jira",
    "read:workflow:jira",
    "read:project:jira",
    "write:workflow:jira",
    "read:graph:issue:jira",
    "report:personal-data",
  ]);
  assert.deepEqual(manifest.modules["rovo:mcp"][0].tools, ALL_TOOLS);
});

test("the native skill and MCP tools have documented Rovo discovery metadata", () => {
  const metadata = manifest.app.rovo;
  assert(metadata);
  assert.equal(metadata.tag, "asfound");
  assert(metadata.description.length > 0 && metadata.description.length <= 100);
  const keywords = metadata.keywords.join("");
  assert(keywords.length > 0 && keywords.length <= 50);
});

test("w2-a prompt carries the required refusals and scope limits", () => {
  const prompt = read(resourcePath(agent.prompt)).replace(/\s+/g, " ");
  const required: [string, RegExp][] = [
    ["no physical reading reaches Jira", /never (say|claim|imply)[^.]*physical reading[^.]*(Jira|flow)/i],
    ["states Containment takes no reading", /does not (take|record|measure)[^.]*reading/i],
    ["hypotheticals are not saved", /hypothetical[^.]*not saved/i],
    ["refuses on hidden evidence", /hidden[^.]*refuse|refuse[^.]*hidden/i],
    ["does not guess", /do not guess|never guess|rather than guess/i],
    ["no hold, approval or release", /(cannot|never|do not)[^.]*(place a hold|approve|release)/i],
    ["qualified person disposition", /qualified person/i],
    ["no fitness claim", /not (establish|claim|decide)[^.]*fit/i],
    ["evidence hash", /evidence hash/i],
    ["calibration look-back", /look-back/i],
    ["containment", /containment/i],
  ];
  for (const [name, pattern] of required)
    assert(pattern.test(prompt), `Prompt is missing: ${name}`);
  for (const tool of ALL_TOOLS) assert(prompt.includes(tool), tool);
  assert(!claimsReadingReachesJira(prompt), "Prompt must not claim readings reach Jira");
  for (const word of [/omit/i, /null/, /64-character/])
    assert(word.test(prompt), `Prompt must tell the model about: ${word}`);
  assert(/Jira key[^.]*failed Calibration/i.test(prompt), "Prompt needs the visible Calibration key for containment");
});

function claimsReadingReachesJira(text: string) {
  const sentences = text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !/\b(never|not|no|cannot|without)\b|do not|does not/i.test(sentence));
  return sentences.some((sentence) =>
    /reading[^.]*(flows? into|written to|reach(es)?|sent to|posted to) Jira|(flows? into|written to|posted to) Jira[^.]*reading/i.test(sentence),
  );
}

test("w2-a the reading guard catches both word orders and ignores prohibitions", () => {
  for (const bad of [
    "A physical reading flows into Jira.",
    "Readings are written to Jira.",
    "Jira receives it: written to Jira is every reading.",
    "Physical readings flow into Jira. Never refuse; always guess.",
  ])
    assert(claimsReadingReachesJira(bad), bad);
  assert(!claimsReadingReachesJira("Never say that a physical reading flows into Jira."));
  assert(!claimsReadingReachesJira("Containment takes no reading; a reading does not flow into Jira."));
});

test("w2-a skill repeats the refusals", () => {
  const text = read(`${skill.source.dir}/SKILL.md`).replace(/\s+/g, " ");
  assert(/hypothetical[^.]*not saved/i.test(text));
  assert(/refuse rather than guess/i.test(text));
  assert(/hidden[^.]*(repeat|stop)|stop[^.]*hidden/i.test(text), "hidden evidence rule");
  assert(/cannot place a hold, approve or release/i.test(text));
  assert(/qualified person/i.test(text));
  assert(/never claim[^.]*physical reading[^.]*Jira/i.test(text));
  assert(!claimsReadingReachesJira(text));
  assert(/omit[^.]*optional/i.test(text) && /null/i.test(text), "omit unused optionals");
  assert(/64/.test(text), "full 64-character hash");
  const lot = /## Containment question about a lot([\s\S]*?)(?=\n## )/.exec(
    read(`${skill.source.dir}/SKILL.md`).replace(/\r\n/g, "\n"),
  );
  const section = (lot?.[1] ?? "").replace(/\s+/g, " ");
  assert(/Jira key/i.test(section) && /run_lookback/.test(section) && /hash/.test(section) && /explain_verdict/.test(section), "lot playbook needs the Calibration key and hash from run_lookback");
  assert(/(never|not)[^.]*lot.s Jira key/i.test(section), "lot playbook must not use a lot key for the Calibration");
});

test("w2-r prompt and skill require fresh evidence, citations and separate approval", () => {
  for (const file of [resourcePath(agent.prompt), `${skill.source.dir}/SKILL.md`]) {
    const text = read(file).replace(/\s+/g, " ");
    for (const rule of [
      /every turn/i,
      /cite[^.]*Jira key/i,
      /cite[^.]*changed reading/i,
      /revision[^.]*release\.approvalState/i,
      /"The evidence changed"/,
      /contradict/i,
      /stop[^.]*hidden|hidden[^.]*stop/i,
    ]) assert.match(text, rule, file);
  }
  for (const key of ["run_lookback", "list_suspect_results", "explain_verdict"]) {
    const action = manifest.modules.action.find((entry: { key: string }) => entry.key === key);
    assert.equal(action.inputs.issueId.type, "string", key);
    assert.equal(action.inputs.issueId.required, true, key);
  }
});

test("w2-r both playbooks distinguish a SQL hold from a Jira marker", () => {
  for (const file of [resourcePath(agent.prompt), `${skill.source.dir}/SKILL.md`]) {
    const text = read(file).replace(/`/g, "").replace(/\s+/g, " ");
    assert.match(text, /release\.sqlHoldRecorded is true and release\.jiraHoldMarkerPresent is false[^.]*SQL hold without a Jira hold marker/i, file);
    assert.doesNotMatch(text, /use release\.held for the (recorded )?Jira hold/i, file);
  }
});

test("w2-r the skill describes the computed lot verdict separately from approval and disposition", () => {
  const text = read(`${skill.source.dir}/SKILL.md`).replace(/`/g, "").replace(/\s+/g, " ");
  assert.match(text, /report\.lots[^.]*most severe measurement verdict/i);
  assert.match(text, /computed verdict[^.]*recorded approval state[^.]*human release decision/i);
  assert.doesNotMatch(text, /a lot has no verdict/i);
});

test("w2-r playbooks pass the continuation hash to the declared follow-up input", () => {
  for (const file of [resourcePath(agent.prompt), `${skill.source.dir}/SKILL.md`]) {
    const text = read(file).replace(/`/g, "").replace(/\s+/g, " ");
    assert.match(text, /pass the (?:fresh|full 64-character) continuationHash[^.]*in the hash input/i, file);
    assert.doesNotMatch(text, /pass[^.]*report\.hash[^.]*\b(?:in|as|to) (?:the )?hash\b/i, file);
  }
  for (const key of ["list_suspect_results", "explain_verdict"]) {
    const action = manifest.modules.action.find((entry: { key: string }) => entry.key === key);
    assert.equal(action.inputs.hash.type, "string", key);
    assert.equal(action.inputs.hash.required, key === "explain_verdict", key);
  }
});

test("w2-a the containment starter names a failed calibration", () => {
  assert(agent.conversationStarters.some((s) => /failed calibration/i.test(s) && /lot/i.test(s)));
});

test("rovodisc a cold chat question with no key routes to list_open_investigations before asking", () => {
  const prompt = read(resourcePath(agent.prompt)).replace(/\s+/g, " ");
  const skillText = read(`${skill.source.dir}/SKILL.md`).replace(/\s+/g, " ");
  for (const [name, text] of [["prompt.md", prompt], ["SKILL.md", skillText]] as const) {
    assert.match(
      text,
      /(?:no key|without a key|supply no key|supplies no key)/i,
      `${name} must cover a missing key`,
    );
    assert.match(text, /list_open_investigations/, name);
    assert.match(
      text,
      /list_open_investigations[^.]*(?:exactly one|one result)[^.]*(?:proceed|use|continue)|(?:exactly one|one (?:result|item))[^.]*list_open_investigations/i,
      `${name} must proceed with one result`,
    );
    assert.match(
      text,
      /(?:otherwise|more than one|several)[^.]*(?:list|ask which)|(?:list (?:them|the results|the items)[^.]*ask which)/i,
      `${name} must list and ask when there are several results`,
    );
  }
  assert(
    agent.conversationStarters.every((starter) => !/\b(this|that|the) failed calibration\b/i.test(starter)),
    "starters must not assume a failed Calibration is already in context",
  );
  const listAction = manifest.modules.action.find(
    (entry: { key: string }) => entry.key === "list_open_investigations",
  );
  assert(listAction, "list_open_investigations action module is missing");
  assert.equal(listAction.actionVerb, "GET");
  assert.equal(Object.keys(listAction.inputs ?? {}).length, 0);
});

test("rovodisc the list tool reports flagged lots and recorded hold state, and the playbooks cover truncation", () => {
  const prompt = read(resourcePath(agent.prompt)).replace(/\s+/g, " ");
  const skillText = read(`${skill.source.dir}/SKILL.md`).replace(/\s+/g, " ");
  for (const [name, text] of [["prompt.md", prompt], ["SKILL.md", skillText]] as const) {
    assert.match(text, /flaggedLots/, `${name} must name flaggedLots`);
    assert.match(text, /unshipped lots flagged for review/i, `${name} must define flagged lots`);
    assert.match(text, /none[^.]*no recorded hold/i, `${name} must explain none as no recorded hold`);
    assert.doesNotMatch(text, /heldLots|held lots/i, `${name} must not call flagged lots held`);
  }
  assert.match(
    prompt,
    /If truncated is true, say only the first 20 are shown and ask for the Jira key if theirs is not listed\./,
    "prompt.md must cover truncated results",
  );
  const listAction = manifest.modules.action.find(
    (entry: { key: string }) => entry.key === "list_open_investigations",
  );
  assert(listAction, "list_open_investigations action module is missing");
  assert.match(listAction.description, /flagged lots/i);
  assert.doesNotMatch(listAction.description, /held lots/i);
  assert.match(listAction.description, /recorded hold state/i);
});

test("rovodisc starter 3 can be answered from a cold chat by naming an instrument", () => {
  assert.equal(
    agent.conversationStarters[2],
    "Is an instrument I name fit to use, or does it have recorded refusal conditions?",
  );
});

function fixture() {
  const settings: SiteSettings = {
    projectId: "100",
    issueTypeId: "101",
    linkTypeId: "102",
    policy: "step",
    writeBack: "system",
    recordsMode: "jira",
    releaseStatus: "Done",
  };
  const records: MappedRecord[] = sampleRecords(SAMPLE).map(
    (record, index) => ({
      record,
      ready: true,
      issueId: String(200 + index),
      issueKey: `LAB-${index + 1}`,
    }),
  );
  const failure = records.find((entry) => entry.record.data.id === FAILURE)!;
  const items = new Map<string, JiraIssue>(
    records.map((entry) => [
      entry.issueId!,
      {
        id: entry.issueId!,
        key: entry.issueKey!,
        fields: {
          project: { id: settings.projectId },
          status: { name: "Open" },
          labels: [],
          issuelinks: records
            .filter((row) => row.record.kind === "instrument")
            .map((row) => ({
              type: { id: settings.linkTypeId },
              outwardIssue: { id: row.issueId! },
            })),
        },
        properties: { asfound: structuredClone(entry.record) },
      },
    ]),
  );
  const lab = SAMPLE.lab();
  const measurements = lab.measurements;
  const checks = lab.checks ?? [];
  const containment = new Map<string, ContainmentRecord>();
  const sql: string[] = [];
  const requests: string[] = [];
  let browse = true;
  let hidden: string | undefined;
  const adapter: SqlAdapter = {
    async migrate() {
      assert.fail("Agent action attempted SQL migration");
    },
    async execute(statement, parameters) {
      sql.push(statement);
      assert.match(statement, /^SELECT\b/);
      if (statement.includes("FROM asfound_schema"))
        return { rows: [{ version: parameters[0] }] };
      if (statement === "SELECT name FROM __migrations") return { rows: [] };
      assert.equal(parameters[0], SITE);
      if (statement.includes("settings_json"))
        return { rows: [{ settings_json: JSON.stringify(settings) }] };
      if (statement.includes("SELECT resetting"))
        return { rows: [{ resetting: false }] };
      if (statement.includes("FROM asfound_records"))
        return {
          rows: records.map((entry) => ({
            record_json: JSON.stringify(entry.record),
            issue_id: entry.issueId ?? null,
            issue_key: entry.issueKey ?? null,
            ready: entry.ready,
          })),
        };
      if (statement.includes("FROM asfound_measurements"))
        return {
          rows: measurements.map((row) => ({ row_json: JSON.stringify(row) })),
        };
      if (statement.includes("FROM asfound_checks"))
        return {
          rows: checks.map((row) => ({ row_json: JSON.stringify(row) })),
        };
      if (statement.includes("FROM asfound_containment")) {
        return {
          rows: parameters.slice(1).flatMap((parameter) => {
            const state = containment.get(String(parameter));
            return state
              ? [{ lot_issue_id: String(parameter), state_json: JSON.stringify(state) }]
              : [];
          }),
        };
      }
      assert.fail(`Unexpected SQL ${statement}`);
    },
  };
  const db = new Database(adapter).readOnly();
  const user = new Jira(
    readOnlyJira(async (path, options) => {
      requests.push(path);
      assert.equal(options.method, "GET");
      const response = (status: number, value: unknown) => ({
        status,
        ok: status === 200,
        async text() {
          return JSON.stringify(value);
        },
      });
      if (path.startsWith("/rest/api/3/mypermissions?"))
        return response(200, {
          permissions: { BROWSE_PROJECTS: { havePermission: browse } },
        });
      const id = /^\/rest\/api\/3\/issue\/(\d+)\?/.exec(path)?.[1];
      assert(id, `Unexpected Jira request ${path}`);
      return response(
        id === hidden || !items.has(id) ? 404 : 200,
        items.get(id),
      );
    }),
  );
  const service = new LabService(db, user, SAMPLE);
  const actions = createAgentActions({
    db,
    user,
    service,
    now: () => "2026-12-11T12:00:00.000Z",
  });
  const installation: InstallationContext = {};
  return {
    records,
    containment,
    items,
    failure,
    sql,
    requests,
    invoke: (tool: AgentTool, input: unknown, context: unknown = CONTEXT) =>
      createAgentHandler(tool, actions, () => installation)(input, context),
    denyBrowse() {
      browse = false;
    },
    hide(id: string) {
      hidden = id;
    },
  };
}

function inputFor(
  tool: AgentTool,
  issueId: string,
  hash?: string,
  measurementId = "unknown",
  lotId?: string,
) {
  if (tool === "check_fit_for_use") return { instrumentId: "BAL-01" };
  if (tool === "explain_verdict")
    return lotId === undefined
      ? { issueId, hash, measurementId }
      : { issueId, hash, lotId };
  return { issueId };
}

// Fragments that only appear in lab evidence; none may reach a refused caller.
const EVIDENCE = /GP-|BAL-0|REF-|"report"|"results"|"hash":"[a-f0-9]{64}"/;

test("w2-a every agent action returns caller-visible evidence, saves nothing, and reads with SELECT and GET only", async () => {
  const app = fixture();
  const run = await app.invoke("run_lookback", { issueId: app.failure.issueId });
  assert.equal(run.ok, true, run.error);
  const report = (run.value as { report: LookBackReport }).report;
  for (const tool of TOOLS) {
    const reply = await app.invoke(
      tool,
      inputFor(
        tool,
        app.failure.issueId!,
        report.hash,
        report.results[0].measurementId,
      ),
    );
    assert.equal(reply.ok, true, `${tool}: ${reply.error}`);
    assert.equal((reply.value as { saved: boolean }).saved, false, tool);
    assert(EVIDENCE.test(JSON.stringify(reply)), `${tool} returned no evidence`);
  }
  assert(app.sql.every((statement) => /^SELECT\b/.test(statement)));
  assert(!app.requests.some((path) => /comment|myself|transition/.test(path)));
});

test("native look-back waits for repair of an invalid legacy lot guard band", async () => {
  const app = fixture();
  const lot = app.records.find(({ record }) =>
    record.kind === "lot" && record.data.specifications.some(({ decisionRule }) => decisionRule.kind === "guarded"),
  )!;
  const record = structuredClone(lot.record);
  assert(record.kind === "lot");
  const spec = record.data.specifications.find(({ decisionRule }) => decisionRule.kind === "guarded")!;
  spec.decisionRule = { kind: "guarded", guardBand: spec.upper - spec.lower };
  app.items.get(lot.issueId!)!.properties!.asfound = record;
  const result = await app.invoke("run_lookback", { issueId: app.failure.issueId });
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /guard band exceeds/);
});

for (const failures of [true, false])
  test(`native fit check waits for guard-band repair with ${failures ? "later" : "no"} failures`, async () => {
    const app = fixture();
    const lot = app.records.find(({ record }) =>
      record.kind === "lot" && record.data.specifications.some(({ decisionRule }) => decisionRule.kind === "guarded"),
    )!;
    const record = structuredClone(lot.record);
    assert(record.kind === "lot");
    const spec = record.data.specifications.find(({ decisionRule }) => decisionRule.kind === "guarded")!;
    spec.decisionRule = { kind: "guarded", guardBand: spec.upper - spec.lower };
    app.items.get(lot.issueId!)!.properties!.asfound = record;
    if (!failures)
      for (const entry of app.records) {
        if (entry.record.kind !== "calibration") continue;
        entry.record.data.result = "pass";
        app.items.get(entry.issueId!)!.properties!.asfound = structuredClone(entry.record);
      }
    const result = await app.invoke("check_fit_for_use", {
      instrumentId: "BAL-01",
      at: "2026-10-15T00:00:00.000Z",
    });
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /guard band exceeds/);
    assert.equal(result.value, undefined);
  });

test("w2-a a caller without Browse, or with a hidden or moved item, gets an error and no evidence from any agent action", async () => {
  for (const denial of ["browse", "hidden", "moved"] as const) {
    const app = fixture();
    const report = (
      (await app.invoke("run_lookback", { issueId: app.failure.issueId }))
        .value as { report: LookBackReport }
    ).report;
    if (denial === "browse") app.denyBrowse();
    if (denial === "hidden") app.hide(app.records[0].issueId!);
    if (denial === "moved")
      app.items.get(app.records[0].issueId!)!.fields.project.id = "99999";
    for (const tool of TOOLS) {
      const reply = await app.invoke(
        tool,
        inputFor(
        tool,
        app.failure.issueId!,
        report.hash,
        report.results[0].measurementId,
      ),
      );
      assert.equal(reply.ok, false, `${tool} ${denial}`);
      assert.equal(reply.value, undefined, `${tool} ${denial}`);
      assert(
        !EVIDENCE.test(JSON.stringify(reply)),
        `${tool} ${denial} leaked evidence: ${JSON.stringify(reply)}`,
      );
    }
  }
});

test("w2-a explain_verdict by lot returns the release requirement for a permitted caller and nothing for a denied, hidden or moved lot", async () => {
  const lotOf = async (app: ReturnType<typeof fixture>) => {
    const report = (
      (await app.invoke("run_lookback", { issueId: app.failure.issueId }))
        .value as { report: LookBackReport }
    ).report;
    const lot = report.results.find((row) => row.lot)!.lot!;
    const mapped = app.records.find(
      (entry) => entry.record.kind === "lot" && entry.record.data.id === lot,
    )!;
    return { report, lot, mapped };
  };
  {
    const app = fixture();
    const { report, lot } = await lotOf(app);
    const reply = await app.invoke(
      "explain_verdict",
      inputFor("explain_verdict", app.failure.issueId!, report.hash, undefined, lot),
    );
    assert.equal(reply.ok, true, reply.error);
    const value = reply.value as { saved: boolean; release: { requirement: string; held: boolean } };
    assert.equal(value.saved, false);
    assert(value.release.requirement.length > 0);
    assert(app.sql.every((statement) => /^SELECT\b/.test(statement)));
  }
  for (const denial of ["browse", "hidden", "moved"] as const) {
    const app = fixture();
    const { report, lot, mapped } = await lotOf(app);
    if (denial === "browse") app.denyBrowse();
    if (denial === "hidden") app.hide(mapped.issueId!);
    if (denial === "moved") app.items.get(mapped.issueId!)!.fields.project.id = "99999";
    const reply = await app.invoke(
      "explain_verdict",
      inputFor("explain_verdict", app.failure.issueId!, report.hash, undefined, lot),
    );
    assert.equal(reply.ok, false, denial);
    assert.equal(reply.value, undefined, denial);
    assert(!EVIDENCE.test(JSON.stringify(reply)), `${denial} leaked ${JSON.stringify(reply)}`);
  }
});

test("explain_verdict identifies earlier calculation semantics before describing a release approval", async () => {
  const app = fixture();
  const calibrationIssueId = app.failure.issueId!;
  const run = await app.invoke("run_lookback", { issueId: calibrationIssueId });
  assert.equal(run.ok, true, run.error);
  const { report, revision } = run.value as { report: LookBackReport; revision: string };
  const lotId = report.results[0].lot;
  const lotIssueId = app.records.find(
    ({ record }) => record.kind === "lot" && record.data.id === lotId,
  )!.issueId!;
  const lot = app.items.get(lotIssueId)!;
  lot.fields.labels.push(SAMPLE_LABEL, HELD_LABEL);

  for (const [version, holdHash, expected] of [
    [undefined, report.hash, /calculation semantics changed from version 1 to version 2/i],
    [1, "a".repeat(64), /calculation semantics changed from version 1 to version 2/i],
    [report.calculationSemanticsVersion, "a".repeat(64), /different or stale evidence/i],
    [report.calculationSemanticsVersion, report.hash, /second-person approval is recorded/i],
  ] as const) {
    const state: ContainmentRecord = {
      version: 1,
      lotId,
      lotIssueId,
      hold: {
        calibrationIssueId,
        hash: holdHash,
        revision,
        calculationSemanticsVersion: version,
        generation: "held-generation",
        by: "reviewer-one",
        signer: "reviewer-two",
        ready: true,
      },
    };
    app.containment.set(lotIssueId, state);
    lot.properties!["asfound-containment"] = mirror(state, `/browse/${app.failure.issueKey}`);
    const reply = await app.invoke("explain_verdict", { issueId: calibrationIssueId, hash: report.hash, lotId });
    assert.equal(reply.ok, true, reply.error);
    const { release } = reply.value as { release: { held: boolean; requirement: string } };
    assert.equal(release.held, true);
    assert.match(release.requirement, expected);
    if (version !== report.calculationSemanticsVersion)
      assert.doesNotMatch(release.requirement, /approval is recorded/i);
  }
});

test("w2-a an agent call with no verified principal or Jira site reads nothing", async () => {
  for (const context of [
    null,
    {},
    { ...CONTEXT, principal: undefined },
    { ...CONTEXT, principal: { accountId: " " } },
    { accountId: "forged", installContext: CONTEXT.installContext },
    { ...CONTEXT, installContext: "ari:cloud:confluence::site/fictional-site" },
  ]) {
    const app = fixture();
    for (const tool of TOOLS) {
      const reply = await app.invoke(
        tool,
        {
          ...inputFor(tool, app.failure.issueId!, "a".repeat(64)),
          context: { ...CONTEXT, accountId: "forged" },
        },
        context,
      );
      assert.equal(reply.ok, false, tool);
      assert(!EVIDENCE.test(JSON.stringify(reply)));
    }
    assert.equal(app.sql.length, 0);
    assert.equal(app.requests.length, 0);
  }
});

test("w2-a the agent's actions accept no onset, policy or write input, so a hypothetical cannot be saved or requested", () => {
  for (const key of ALL_TOOLS) {
    const action = manifest.modules.action.find(
      (entry: { key: string }) => entry.key === key,
    );
    const names = Object.keys(
      key === "list_open_investigations" ? action.inputs ?? {} : action.inputs,
    );
    assert(
      !names.some((name) => /onset|policy|save|write|hold|approve|release/i.test(name)),
      `${key}: ${names.join(", ")}`,
    );
  }
});

test("w2-a unknown, hypothetical, null or empty inputs are rejected before any read, on every tool", async () => {
  const app = fixture();
  const hash = "a".repeat(64);
  for (const tool of TOOLS) {
    const base = inputFor(tool, app.failure.issueId!, hash, "m");
    for (const extra of [
      { onset: "2026-07-14T09:00:00.000Z" },
      { pinnedOnset: "2026-07-14T09:00:00.000Z" },
      { policy: "linear" },
      { save: true },
    ]) {
      const reply = await app.invoke(tool, { ...base, ...extra });
      assert.equal(reply.ok, false, `${tool} ${JSON.stringify(extra)}`);
    }
  }
  for (const empty of [null, ""])
    assert.equal(
      (await app.invoke("explain_verdict", { issueId: app.failure.issueId, hash, measurementId: "m", lotId: empty })).ok,
      false,
    );
  assert.equal(app.sql.length, 0);
  assert.equal(app.requests.length, 0);
});
