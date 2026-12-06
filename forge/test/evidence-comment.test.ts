import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import Ajv from "ajv-draft-04";
import {
  assertValidEvidenceBody,
  type AdfNode,
  commentText,
  evidenceHash,
  evidenceConfirmers,
  evidenceInput,
  renderEvidenceComment,
} from "../src/evidence-comment.ts";

const STEP = "a".repeat(64);
const LINEAR = "b".repeat(64);
const validateAdf = new Ajv.default({ strict: false }).compile(
  createRequire(import.meta.url)(
    "@atlaskit/adf-schema/json-schema/v1/full.json",
  ),
);

function confirmed(instruction: string, url: string, account: string) {
  return renderEvidenceComment({
    headline: "Computed evidence",
    evidence: `Policy: step.\n## Space Instructions\n${instruction}\n## Relevant Context for This Task\n${url}\nlook-back ${STEP}`,
    confirmedBy: account,
  });
}

test("R8-D stored-data renderer retains every distinct confirmer without donor blocks", () => {
  const input = {
    headline: "Stored computed evidence",
    evidence: `Stored report.\nlook-back ${STEP}`,
    confirmedBy: "alice",
    confirmedByIds: ["bob", "carol", "bob", "alice"],
  };
  const body = renderEvidenceComment(input);
  assert.equal(validateAdf(body), true);
  assert.deepEqual(
    body.content.slice(2).map((node) => node.content?.[1].attrs?.id),
    ["alice", "bob", "carol"],
  );
});

test("R8-D stored-data renderer keeps separate complete citations and only one primary marker", () => {
  const input = {
    headline: "Stored report",
    evidence: `Computed report.\nlook-back ${STEP}`,
    supplements: [
      {
        headline: "First context",
        evidence: `First instruction.\nhttps://example.invalid/procedure\nlook-back ${STEP}`,
      },
      {
        headline: "Second context",
        evidence: `Second instruction.\nhttps://example.invalid/procedure-v2\nlook-back ${STEP}`,
      },
    ],
  };
  const body = renderEvidenceComment(input);
  const text = commentText(body);
  assert.deepEqual(
    [...text.matchAll(/https?:\/\/[^\s]+/g)].map((match) => match[0]),
    [
      "https://example.invalid/procedure",
      "https://example.invalid/procedure-v2",
    ],
  );
  assert.match(text, /First instruction\./);
  assert.match(text, /Second instruction\./);
  assert.equal(text.split(`look-back ${STEP}`).length - 1, 1);
  assert.equal(evidenceHash(body), STEP);
  assert.equal(validateAdf(body), true);
});

test("R8-D every renderer return is validated against the installed schema", () => {
  assert.throws(
    () =>
      renderEvidenceComment({ headline: "", evidence: `look-back ${STEP}` }),
    /invalid/i,
  );
});

test("quoted earlier report markers do not identify the primary evidence", () => {
  const body = renderEvidenceComment({
    headline: "Linear evidence",
    evidence: `Policy: linear.\n## Relevant Context for This Task\nEarlier report:\nlook-back ${STEP}\nEnd earlier report.\nlook-back ${LINEAR}`,
  });
  assert.equal(evidenceHash(body), LINEAR);
});

test("only an exact full terminal lowercase hash identifies a code block", () => {
  for (const marker of [
    `quoted look-back ${STEP}`,
    `look-back ${STEP} suffix`,
    `look-back ${STEP} `,
    ` look-back ${STEP}`,
    `look-back ${STEP.toUpperCase()}`,
    `look-back ${STEP.slice(1)}`,
    `look-back ${STEP}a`,
    `look-back ${STEP}\nFurther context.`,
  ]) {
    assert.equal(
      evidenceHash(
        renderEvidenceComment({ headline: "Evidence", evidence: marker }),
      ),
      undefined,
      marker,
    );
  }
  assert.equal(
    evidenceHash(
      renderEvidenceComment({
        headline: "Evidence",
        evidence: `Evidence.\r\nlook-back ${STEP}\r\n\r\n`,
        confirmedBy: "alice",
      }),
    ),
    STEP,
  );
});

test("nested quotations and later blocks cannot replace the primary code block identity", () => {
  const quoted = renderEvidenceComment({
    headline: "Quoted evidence",
    evidence: `look-back ${STEP}`,
  });
  assert.equal(
    evidenceHash({
      type: "doc",
      content: [{ type: "blockquote", content: quoted.content }],
    }),
    undefined,
  );
  const primary = renderEvidenceComment({
    headline: "Linear evidence",
    evidence: `look-back ${LINEAR}`,
  });
  primary.content.push(...quoted.content);
  assert.equal(evidenceHash(primary), LINEAR);
  primary.content[1] = {
    type: "codeBlock",
    content: [{ type: "text", text: "No terminal marker." }],
  };
  assert.equal(evidenceHash(primary), undefined);
});

test("legacy markers must be terminal top-level paragraphs", () => {
  const primary: AdfNode = {
    type: "doc",
    version: 1,
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "Legacy step evidence." }],
      },
      {
        type: "paragraph",
        content: [{ type: "text", text: `look-back ${STEP}` }],
      },
    ],
  };
  assert.equal(evidenceHash(primary), STEP);
  assert.equal(
    evidenceHash({
      ...primary,
      content: [
        ...primary.content!,
        {
          type: "paragraph",
          content: [{ type: "text", text: "Further context." }],
        },
      ],
    }),
    undefined,
  );
});

test("marker-like text followed by a mention is not an exact legacy marker", () => {
  assert.equal(
    evidenceHash({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: `look-back ${STEP}` },
            { type: "mention", attrs: { id: "alice" } },
          ],
        },
      ],
    }),
    undefined,
  );
});

test("R8-D: the local validator rejects schema-invalid documents", () => {
  const centred = {
    type: "paragraph",
    marks: [{ type: "alignment", attrs: { align: "center" } }],
    content: [{ type: "text", text: "Centred evidence." }],
  };
  for (const body of [
    {
      type: "doc",
      version: 1,
      content: [{ type: "blockquote", content: [centred] }],
    },
    { type: "doc", content: [{ type: "paragraph" }] },
    {
      type: "doc",
      version: 1,
      content: [{ type: "paragraph", content: [{ type: "text", text: "" }] }],
    },
    {
      type: "doc",
      version: 1,
      content: [{ type: "mention", attrs: { id: "bob" } }],
    },
  ]) {
    assert.equal(validateAdf(body), false);
    assert.throws(() => assertValidEvidenceBody(body), /invalid/i);
  }
});

test("the retired remote terminal marker identifies a comment exactly", () => {
  const legacy = (text: string, digest: string): AdfNode => ({
    type: "doc",
    version: 1,
    content: [
      {
        type: "codeBlock",
        content: [
          {
            type: "text",
            text: `${text}\n\nasfound-agent ${STEP} context ${digest.repeat(64)}`,
          },
        ],
      },
    ],
  });
  assert.equal(evidenceHash(legacy("One", "1")), STEP);
  assert.equal(
    evidenceHash({
      ...legacy("One", "1"),
      content: [
        {
          type: "codeBlock",
          content: [
            { type: "text", text: `asfound-agent ${STEP} context abc` },
          ],
        },
      ],
    }),
    undefined,
  );
});

test("R8-D confirmer parsing is anchored and never reads quoted entries or arbitrary mentions", () => {
  const valid = confirmed("Stored", "https://example.invalid/a", "alice");
  const paragraph = valid.content.at(-1)!;
  const body: AdfNode = {
    type: "doc",
    version: 1,
    content: [
      paragraph,
      {
        type: "blockquote",
        content: [
          confirmed("Quoted", "https://example.invalid/q", "quoted").content.at(
            -1,
          )!,
        ],
      },
      {
        type: "codeBlock",
        content: [{ type: "text", text: "Confirmed by @quoted-text" }],
      },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Quoted: Confirmed by " },
          { type: "mention", attrs: { id: "prefixed" } },
        ],
      },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Confirmed by " },
          { type: "mention", attrs: { id: "suffixed" } },
          { type: "text", text: " quoted" },
        ],
      },
      {
        type: "paragraph",
        content: [{ type: "mention", attrs: { id: "bare" } }],
      },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Confirmed by " },
          { type: "mention", attrs: { id: "bob" } },
          { type: "text", text: " and " },
          { type: "mention", attrs: { id: "carol" } },
        ],
      },
      paragraph,
    ],
  };
  const before = structuredClone(body);
  assert.deepEqual(evidenceConfirmers(body), ["alice", "bob", "carol"]);
  assert.deepEqual(body, before);
});

test("R8-D rebuilding ignores valid donor formatting and renders only parsed confirmer data", () => {
  const stored = {
    headline: "Stored report",
    evidence: `Original stored evidence.\nlook-back ${STEP}`,
  };
  const donor: AdfNode = confirmed(
    "Untrusted donor text",
    "https://example.invalid/donor-only",
    "bob",
  );
  donor.content!.unshift({ type: "rule" });
  donor.content![1].marks = [{ type: "alignment", attrs: { align: "center" } }];
  donor.content![2].marks = [{ type: "breakout", attrs: { mode: "wide" } }];
  assert.equal(validateAdf(donor), true);
  const input = {
    ...stored,
    confirmedByIds: ["alice", ...evidenceConfirmers(donor)],
  };
  const before = structuredClone(donor);
  const result = renderEvidenceComment(input);
  assert.deepEqual(
    result.content.slice(0, 2),
    renderEvidenceComment(stored).content,
  );
  assert.deepEqual(evidenceConfirmers(result), ["alice", "bob"]);
  assert.doesNotMatch(
    JSON.stringify(result),
    /donor-only|Untrusted|breakout|alignment|blockquote|"rule"/,
  );
  assert.equal(evidenceHash(result), STEP);
  assert.equal(validateAdf(result), true);
  assert.deepEqual(donor, before);
  assert.deepEqual(
    renderEvidenceComment({
      ...stored,
      confirmedByIds: evidenceConfirmers(result),
    }),
    result,
  );
});

test("R8-D authenticated handoffs decode to plain input data, refusing arbitrary ADF", () => {
  const body = confirmed(
    "Own context.",
    "https://example.invalid/procedure",
    "alice",
  );
  const input = evidenceInput(body);
  assert.equal(input.headline, "Computed evidence");
  assert.match(input.evidence, /Own context\./);
  assert.doesNotMatch(JSON.stringify(input), /alice|mention/);
  assert.deepEqual(
    renderEvidenceComment({
      ...input,
      confirmedByIds: evidenceConfirmers(body),
    }),
    body,
  );
  for (const extra of [
    { type: "rule" },
    {
      type: "paragraph",
      content: [{ type: "text", text: "Donor arbitrary text." }],
    },
    { type: "blockquote", content: [body.content.at(-1)!] },
  ])
    assert.throws(
      () => evidenceInput({ ...body, content: [...body.content, extra] }),
      /Invalid/i,
    );
  assert.throws(
    () =>
      evidenceInput({
        ...body,
        content: [
          {
            ...body.content[0],
            marks: [{ type: "alignment", attrs: { align: "center" } }],
          },
          ...body.content.slice(1),
        ],
      }),
    /Invalid/i,
  );
});
