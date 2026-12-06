import assert from "node:assert/strict";
import { test } from "node:test";
import { putEvidenceHandoff } from "../../remote/src/jira.ts";
import { renderEvidenceComment } from "../src/evidence-comment.ts";
import {
  assembleHandoff,
  handoffChunkCount,
  handoffProperties,
  handoffProperty,
  handoffReceipt,
  MAX_HANDOFF_BYTES,
  parseHandoff,
  type EvidenceHandoff,
} from "../src/evidence-handoff.ts";

const HASH = "a".repeat(64);

function large(size: number): EvidenceHandoff {
  const line = 'measurement "x" \\ � ?? ? 0.123456789\n';
  return {
    version: 1,
    issueId: "100",
    hash: HASH,
    revision: "b".repeat(64),
    body: renderEvidenceComment({
      headline: "Computed",
      evidence: `${line.repeat(Math.ceil(size / line.length))}look-back ${HASH}`,
    }),
  };
}

test("an oversized handoff travels in authenticated chunks that each fit a Jira property", () => {
  const payload = large(90000);
  assert.throws(() => parseHandoff(payload), /Invalid evidence handoff/);
  const receipt = handoffReceipt(payload);
  const properties = handoffProperties(payload);
  assert.ok(properties.length >= 4);
  assert.equal(properties.at(-1)!.key, handoffProperty(receipt));
  for (const { value } of properties)
    assert.ok(Buffer.byteLength(JSON.stringify(value)) <= 32768);
  const count = handoffChunkCount(receipt, properties.at(-1)!.value);
  assert.equal(count, properties.length - 1);
  const chunks = properties.slice(0, -1).map((entry) => entry.value);
  assert.deepEqual(assembleHandoff(receipt, chunks), payload);
  const altered = structuredClone(chunks) as { data: string }[];
  altered[1].data = altered[1].data.replace("x", "y");
  assert.throws(() => assembleHandoff(receipt, altered), /receipt|Invalid/);
  assert.throws(
    () => assembleHandoff(receipt, [...chunks].reverse()),
    /Invalid/,
  );
  assert.throws(
    () => assembleHandoff(handoffReceipt(large(91000)), chunks),
    /Invalid/,
  );
});

test("a handoff above the overall bound is refused and a small one stays a single property", () => {
  assert.throws(() => handoffProperties(large(MAX_HANDOFF_BYTES)), /Invalid/);
  const small = large(1000);
  const properties = handoffProperties(small);
  assert.equal(properties.length, 1);
  assert.deepEqual(properties[0].value, small);
});

test("the remote writer puts chunks before the receipt manifest", async () => {
  const payload = large(70000);
  const puts: string[] = [];
  await putEvidenceHandoff(
    async (input, init) => {
      assert.equal(init?.method, "PUT");
      puts.push(String(input).split("/properties/")[1]);
      return new Response("", { status: 201 });
    },
    "https://fictional.invalid",
    "token",
    payload,
  );
  assert.ok(puts.length >= 3);
  assert.equal(puts.at(-1), handoffProperty(handoffReceipt(payload)));
});
