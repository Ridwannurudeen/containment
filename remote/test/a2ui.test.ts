import assert from "node:assert/strict";
import { test } from "node:test";
import { Role } from "@a2a-js/sdk";
import { invocationData } from "../src/agent.js";
import { readNotebook } from "../src/notebook.js";
import {
  chatReply,
  FAILED_REF,
  pinNotebook,
  startHarness,
  type Harness,
  type JsonRpcEnvelope,
} from "./helpers.js";
import { notebookFixture } from "./notebook-fixture.js";

const URI = "https://a2ui.org/a2a-extension/a2ui/v0.9";
const CATALOG = "com.atlassian.agentic-jira/v0_9/v1";
const MEDIA = "application/json+a2ui";
const DECLARED = { "a2a-version": "1.0", "A2A-Extensions": URI };
const TWO_FAILURES =
  "BAL-01 failed calibration on 2026-10-05, as-found +0.20 mg ± 0.10 mg; REF-100G failed calibration on 2026-10-07, as-found +0.80 mg ± 0.10 mg";

type Envelope = JsonRpcEnvelope & { headers: Headers };
const call = async (
  harness: Harness,
  body: object,
  headers: Record<string, string> = { "a2a-version": "1.0" },
): Promise<Envelope> => {
  const response = await harness.rpc(body, headers);
  assert.equal(response.status, 200);
  return {
    ...((await response.json()) as JsonRpcEnvelope),
    headers: response.headers,
  };
};
const status = (response: Envelope) => response.result?.task.status;
const parts = (response: Envelope): Record<string, any>[] =>
  status(response).message.parts;
const surfaceOf = (response: Envelope): string =>
  parts(response)[1].data.createSurface.surfaceId;
const root = (response: Envelope) =>
  parts(response)[2].data.updateComponents.components[0];

function withMetadata<T extends { params: { message: object } }>(
  request: T,
  metadata: object,
): T {
  Object.assign(request.params.message, { metadata });
  return request;
}

/** A renderer's reply: only the A2UI action data part, no text. */
function click(
  contextId: string,
  surfaceId: string,
  name: string,
  context: object,
  options: { media?: string; bare?: boolean; extra?: object[] } = {},
) {
  const media = options.media ?? MEDIA;
  const action = {
    version: "v0.9",
    action: {
      name,
      surfaceId,
      sourceComponentId: "root",
      timestamp: new Date().toISOString(),
      context,
    },
  };
  return {
    jsonrpc: "2.0",
    id: crypto.randomUUID(),
    method: "SendMessage",
    params: {
      message: {
        role: "ROLE_USER",
        contextId,
        messageId: crypto.randomUUID(),
        parts: [
          {
            data: options.bare ? action : [action],
            mediaType: media,
            metadata: { mimeType: media },
          },
          ...(options.extra ?? []),
        ],
      },
    },
  };
}

async function confirmQuestion(
  harness: Harness,
  headers: Record<string, string> = DECLARED,
) {
  return call(
    harness,
    chatReply("SendMessage", undefined, FAILED_REF),
    headers,
  );
}

test("no card unless the client declares the A2UI extension", async () => {
  const harness = await startHarness();
  try {
    const plain = await confirmQuestion(harness, { "a2a-version": "1.0" });
    assert.equal(status(plain).state, "TASK_STATE_INPUT_REQUIRED");
    assert.equal(parts(plain).length, 1);
    assert.equal(plain.headers.get("a2a-extensions"), null);
    const declared = await confirmQuestion(harness);
    assert.equal(parts(declared)[0].text, parts(plain)[0].text);
    assert.equal(parts(declared).length, 3);
    assert.match(String(declared.headers.get("a2a-extensions")), /a2ui/);
  } finally {
    await harness.close();
  }
});

test("capabilities metadata declares cards only with the Jira catalog", async () => {
  const harness = await startHarness();
  try {
    const listed = await call(
      harness,
      withMetadata(chatReply("SendMessage", undefined, FAILED_REF), {
        a2uiClientCapabilities: { "v0.9": { supportedCatalogIds: [CATALOG] } },
      }),
    );
    assert.equal(parts(listed).length, 3);
    const other = await call(
      harness,
      withMetadata(chatReply("SendMessage", undefined, FAILED_REF), {
        a2uiClientCapabilities: {
          "v0.9": { supportedCatalogIds: ["https://example.invalid/c.json"] },
        },
      }),
      DECLARED,
    );
    assert.equal(parts(other).length, 1);
    const legacy = await confirmQuestion(harness, {
      "a2a-version": "1.0",
      "X-A2A-Extensions": URI,
    });
    assert.equal(parts(legacy).length, 3);
  } finally {
    await harness.close();
  }
});

test("the look-back question carries a ToolApproval card after its text", async () => {
  const harness = await startHarness();
  try {
    const response = await confirmQuestion(harness);
    const [text, create, update] = parts(response);
    assert.match(text.text, /Run the look-back .*\(yes\/no\)$/);
    for (const part of [create, update]) {
      assert.equal(part.mediaType, MEDIA);
      assert.deepEqual(part.metadata, { mimeType: MEDIA, extensionUri: URI });
    }
    assert.deepEqual(create.data, {
      version: "v0.9",
      createSurface: { surfaceId: surfaceOf(response), catalogId: CATALOG },
    });
    assert.equal(update.data.version, "v0.9");
    assert.equal(update.data.updateComponents.surfaceId, surfaceOf(response));
    const card = root(response);
    assert.equal(card.id, "root");
    assert.equal(card.component, "ToolApproval");
    assert.deepEqual(
      card.tools.map((tool: { id: string }) => tool.id),
      ["run-look-back"],
    );
    assert.deepEqual(card.value, { path: "/tools/decisions" });
    assert.deepEqual(card.onSubmit, {
      event: {
        name: "toolsDecided",
        context: { decisions: { path: "/tools/decisions" } },
      },
    });
    assert.doesNotMatch(
      JSON.stringify(parts(response).slice(1)),
      /compliant|certified|validated|safe|signed/i,
    );
  } finally {
    await harness.close();
  }
});

test("Allow on the card runs the look-back; Reject stops it", async () => {
  const harness = await startHarness();
  try {
    const first = await confirmQuestion(harness);
    const done = await call(
      harness,
      click(first.result?.task.contextId, surfaceOf(first), "toolsDecided", {
        decisions: { "run-look-back": "ALLOW" },
      }),
      DECLARED,
    );
    assert.equal(status(done).state, "TASK_STATE_COMPLETED");
    assert.match(parts(done)[0].text, /^REF-100G look-back: /);
    assert.equal(parts(done).length, 1);

    const second = await call(
      harness,
      chatReply("SendMessage", undefined, "reset lab"),
      DECLARED,
    );
    assert.equal(root(second).component, "ToolApproval");
    assert.deepEqual(
      root(second).tools.map((tool: { id: string }) => tool.id),
      ["reset-sample-lab"],
    );
    const stopped = await call(
      harness,
      click(
        second.result?.task.contextId,
        surfaceOf(second),
        "toolsDecided",
        { decisions: { "reset-sample-lab": "REJECT" } },
        { media: "application/a2ui+json", bare: true },
      ),
      DECLARED,
    );
    assert.equal(status(stopped).state, "TASK_STATE_COMPLETED");
    assert.equal(parts(stopped)[0].text, "Lab not reset.");
  } finally {
    await harness.close();
  }
});

test("a stale surface, unknown event or unoffered value answers nothing", async () => {
  const harness = await startHarness();
  try {
    const first = await confirmQuestion(harness);
    const contextId = first.result?.task.contextId;
    for (const request of [
      click(contextId, "another-surface", "toolsDecided", {
        decisions: { "run-look-back": "ALLOW" },
      }),
      click(contextId, surfaceOf(first), "somethingElse", {
        decisions: { "run-look-back": "ALLOW" },
      }),
      click(contextId, surfaceOf(first), "toolsDecided", {
        decisions: { "reset-sample-lab": "ALLOW" },
      }),
      click(contextId, surfaceOf(first), "toolsDecided", {
        decisions: { "run-look-back": "MAYBE" },
      }),
    ]) {
      const again = await call(harness, request, DECLARED);
      assert.equal(status(again).state, "TASK_STATE_INPUT_REQUIRED");
      assert.match(parts(again)[0].text, /\(yes\/no\)$/);
      assert.notEqual(surfaceOf(again), surfaceOf(first));
    }
    assert.equal(harness.jira.comments.length, 0);
  } finally {
    await harness.close();
  }
});

test("typed replies still work while cards are shown", async () => {
  const harness = await startHarness();
  try {
    const first = await confirmQuestion(harness);
    const done = await call(
      harness,
      chatReply("SendMessage", first.result?.task.contextId, "yes"),
      DECLARED,
    );
    assert.equal(status(done).state, "TASK_STATE_COMPLETED");
    assert.match(parts(done)[0].text, /^REF-100G look-back: /);
  } finally {
    await harness.close();
  }
});

test("ambiguous instrument offers a MultipleChoice; a click selects it", async () => {
  const harness = await startHarness();
  try {
    const first = await call(
      harness,
      chatReply("SendMessage", undefined, TWO_FAILURES),
      DECLARED,
    );
    assert.match(parts(first)[0].text, /Which instrument failed\?/);
    const card = root(first);
    assert.equal(card.component, "MultipleChoice");
    assert.deepEqual(
      card.options.map((o: { value: string }) => o.value),
      ["BAL-01", "REF-100G", "no"],
    );
    assert.deepEqual(card.value, { path: "/choice/selection" });
    assert.deepEqual(card.onChange, {
      event: {
        name: "choiceSelected",
        context: { selection: { path: "/choice/selection" } },
      },
    });
    assert.deepEqual(parts(first)[3].data, {
      version: "v0.9",
      updateDataModel: {
        surfaceId: surfaceOf(first),
        path: "/choice/selection",
        value: [],
      },
    });
    const contextId = first.result?.task.contextId;
    const wrong = await call(
      harness,
      click(contextId, surfaceOf(first), "choiceSelected", {
        selection: ["REF-999"],
      }),
      DECLARED,
    );
    assert.match(parts(wrong)[0].text, /Which instrument failed\?/);
    const chosen = await call(
      harness,
      click(contextId, surfaceOf(wrong), "choiceSelected", {
        selection: ["REF-100G"],
      }),
      DECLARED,
    );
    assert.match(
      parts(chosen)[0].text,
      /^REF-100G failed calibration on 2026-10-07.*as-found \+0\.8 mg/,
    );
    assert.equal(root(chosen).component, "ToolApproval");
  } finally {
    await harness.close();
  }
});

test("a turn without the declaration gets plain text again", async () => {
  const harness = await startHarness();
  try {
    const first = await call(
      harness,
      chatReply("SendMessage", undefined, TWO_FAILURES),
      DECLARED,
    );
    const chosen = await call(
      harness,
      chatReply("SendMessage", first.result?.task.contextId, "REF-100G"),
    );
    assert.equal(status(chosen).state, "TASK_STATE_INPUT_REQUIRED");
    assert.equal(parts(chosen).length, 1);
  } finally {
    await harness.close();
  }
});

test("another failure on record offers replace, add or stop", async () => {
  const harness = await startHarness();
  const failure = "BAL-02 failed calibration, as-found +0.5 mg ± 0.1 mg";
  try {
    const earlier = await call(
      harness,
      chatReply("SendMessage", undefined, failure),
    );
    await call(
      harness,
      chatReply("SendMessage", earlier.result?.task.contextId, "yes"),
    );
    const first = await call(
      harness,
      chatReply("SendMessage", undefined, failure),
      DECLARED,
    );
    assert.match(parts(first)[0].text, /already has a failure recorded/);
    assert.deepEqual(
      root(first).options.map((o: { value: string }) => o.value),
      ["replace", "add", "no"],
    );
    const done = await call(
      harness,
      click(first.result?.task.contextId, surfaceOf(first), "choiceSelected", {
        selection: "add",
      }),
      DECLARED,
    );
    assert.equal(status(done).state, "TASK_STATE_COMPLETED");
    assert.match(parts(done)[0].text, /^BAL-02 look-back: /);
  } finally {
    await harness.close();
  }
});

test("the bench check offers virtual or stop; the signed envelope stays typed", async () => {
  const fixture = notebookFixture();
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: fixture.fetchImpl,
  });
  try {
    await pinNotebook(harness, fixture);
    const ask = await call(
      harness,
      chatReply("SendMessage", undefined, "As-found check BAL-01"),
      DECLARED,
    );
    assert.equal(status(ask).state, "TASK_STATE_INPUT_REQUIRED");
    assert.match(parts(ask)[0].text, /Challenge: /);
    assert.equal(root(ask).component, "MultipleChoice");
    assert.deepEqual(
      root(ask).options.map((o: { value: string }) => o.value),
      ["virtual", "no"],
    );
    const stopped = await call(
      harness,
      click(ask.result?.task.contextId, surfaceOf(ask), "choiceSelected", {
        selection: ["no"],
      }),
      DECLARED,
    );
    assert.equal(status(stopped).state, "TASK_STATE_COMPLETED");
    assert.equal(parts(stopped)[0].text, "Check not proposed.");
  } finally {
    await harness.close();
  }
});

test("invocation data skips A2UI parts", () => {
  const invocation = invocationData({
    messageId: "m",
    contextId: "c",
    taskId: "t",
    role: Role.ROLE_USER,
    parts: [
      {
        content: { $case: "data", value: { userAccountId: "not-this" } },
        mediaType: MEDIA,
        filename: "",
        metadata: { mimeType: MEDIA },
      },
      {
        content: { $case: "data", value: { userAccountId: "22222" } },
        mediaType: "",
        filename: "",
        metadata: {},
      },
    ],
    metadata: {},
    extensions: [],
    referenceTaskIds: [],
  });
  assert.equal(invocation?.userAccountId, "22222");
});

test("the agent card advertises the optional A2UI extension", async () => {
  const harness = await startHarness();
  try {
    const card = (await (
      await fetch(`${harness.url}/.well-known/agent-card.json`)
    ).json()) as {
      capabilities: { extensions: { uri: string; required: boolean }[] };
    };
    assert.deepEqual(
      card.capabilities.extensions.map(({ uri, required }) => ({
        uri,
        required,
      })),
      [{ uri: URI, required: false }],
    );
  } finally {
    await harness.close();
  }
});

test("a clause choice offers numbered clauses; a click picks one", async () => {
  const harness = await startHarness();
  try {
    const first = await call(
      harness,
      chatReply(
        "SendMessage",
        undefined,
        "REF-100G and BAL-01 failed calibration, as-found +0.8 mg ± 0.1 mg. BAL-01 failed calibration, as-found +0.3 mg ± 0.05 mg",
      ),
      DECLARED,
    );
    const contextId = first.result?.task.contextId;
    const clauses = await call(
      harness,
      click(contextId, surfaceOf(first), "choiceSelected", {
        selection: ["BAL-01"],
      }),
      DECLARED,
    );
    assert.match(parts(clauses)[0].text, /Reply with the number/);
    assert.deepEqual(
      root(clauses).options.map((o: { value: string }) => o.value),
      ["1", "2", "no"],
    );
    assert.match(root(clauses).options[1].label, /^2\. BAL-01 .*0\.3 mg/);
    const chosen = await call(
      harness,
      click(contextId, surfaceOf(clauses), "choiceSelected", {
        selection: ["2"],
      }),
      DECLARED,
    );
    assert.match(
      parts(chosen)[0].text,
      /^BAL-01 failed calibration.*\+0\.3 mg/,
    );
    assert.equal(root(chosen).component, "ToolApproval");
  } finally {
    await harness.close();
  }
});

test("a valid click wins over an accompanying text label, tagged or not", async () => {
  const harness = await startHarness();
  try {
    const first = await confirmQuestion(harness);
    const request = click(
      first.result?.task.contextId,
      surfaceOf(first),
      "toolsDecided",
      { decisions: { "run-look-back": "ALLOW" } },
      { media: "application/json", extra: [{ text: "Allow" }] },
    );
    const done = await call(harness, request, DECLARED);
    assert.equal(status(done).state, "TASK_STATE_COMPLETED");
    assert.match(parts(done)[0].text, /^REF-100G look-back: /);
  } finally {
    await harness.close();
  }
});

test("an unmatched click re-asks the open question instead of answering it", async () => {
  const harness = await startHarness();
  try {
    const first = await call(
      harness,
      chatReply("SendMessage", undefined, TWO_FAILURES),
      DECLARED,
    );
    const again = await call(
      harness,
      click(first.result?.task.contextId, "old-surface", "choiceSelected", {
        selection: ["REF-100G"],
      }),
      DECLARED,
    );
    assert.equal(status(again).state, "TASK_STATE_INPUT_REQUIRED");
    assert.equal(parts(again)[0].text, parts(first)[0].text);
    assert.notEqual(surfaceOf(again), surfaceOf(first));
  } finally {
    await harness.close();
  }
});

test("a stale click carrying a label text re-asks instead of answering", async () => {
  const harness = await startHarness();
  const failure = "BAL-02 failed calibration, as-found +0.5 mg ± 0.1 mg";
  try {
    const first = await call(
      harness,
      chatReply("SendMessage", undefined, TWO_FAILURES),
      DECLARED,
    );
    const again = await call(
      harness,
      click(
        first.result?.task.contextId,
        "old-surface",
        "choiceSelected",
        { selection: ["REF-100G"] },
        { media: "application/json", extra: [{ text: "REF-100G" }] },
      ),
      DECLARED,
    );
    assert.equal(status(again).state, "TASK_STATE_INPUT_REQUIRED");
    assert.equal(parts(again)[0].text, parts(first)[0].text);

    const earlier = await call(
      harness,
      chatReply("SendMessage", undefined, failure),
    );
    await call(
      harness,
      chatReply("SendMessage", earlier.result?.task.contextId, "yes"),
    );
    const ask = await call(
      harness,
      chatReply("SendMessage", undefined, failure),
      DECLARED,
    );
    const stale = await call(
      harness,
      click(
        ask.result?.task.contextId,
        "old-surface",
        "choiceSelected",
        { selection: ["replace"] },
        { extra: [{ text: "Replace the earlier record" }] },
      ),
      DECLARED,
    );
    assert.equal(status(stale).state, "TASK_STATE_INPUT_REQUIRED");
    assert.equal(parts(stale)[0].text, parts(ask)[0].text);
    assert.equal(harness.jira.comments.length, 0);
  } finally {
    await harness.close();
  }
});

test("request metadata X-A2A-Extensions declares cards", async () => {
  const harness = await startHarness();
  try {
    const request = chatReply("SendMessage", undefined, FAILED_REF);
    Object.assign(request.params, { metadata: { "X-A2A-Extensions": URI } });
    const response = await call(harness, request);
    assert.equal(parts(response).length, 3);
  } finally {
    await harness.close();
  }
});

test("invocation data skips an untagged action part", () => {
  const invocation = invocationData({
    messageId: "m",
    contextId: "c",
    taskId: "t",
    role: Role.ROLE_USER,
    parts: [
      {
        content: {
          $case: "data",
          value: [{ version: "v0.9", action: { name: "choiceSelected" } }],
        },
        mediaType: "application/json",
        filename: "",
        metadata: {},
      },
      {
        content: { $case: "data", value: { userAccountId: "22222" } },
        mediaType: "",
        filename: "",
        metadata: {},
      },
    ],
    metadata: {},
    extensions: [],
    referenceTaskIds: [],
  });
  assert.equal(invocation?.userAccountId, "22222");
});
