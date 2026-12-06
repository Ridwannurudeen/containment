import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import Ajv from "ajv-draft-04";
import {
  assertValidEvidenceBody,
  type AdfNode,
  commentText,
  evidenceHash,
  mergeEvidenceBodies,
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

test("quoted earlier report markers do not identify the primary evidence", () => {
  const body = renderEvidenceComment({
    headline: "Linear evidence",
    evidence: `Policy: linear.\n## Relevant Context for This Task\nEarlier report:\nlook-back ${STEP}\nEnd earlier report.\nlook-back ${LINEAR}`,
  });
  assert.equal(evidenceHash(body), LINEAR);
});

test("merging retains distinct confirmers, instructions and complete citation URLs", () => {
  const primary = confirmed(
    "Review the first procedure.",
    "https://example.invalid/procedure",
    "alice",
  );
  const donor = confirmed(
    "Review the second procedure, and record its approval.",
    "https://example.invalid/procedure-v2",
    "bob",
  );
  const result = mergeEvidenceBodies(primary, [donor]);
  const serialized = JSON.stringify(result);
  const text = commentText(result);
  assert.match(serialized, /"id":"alice"/);
  assert.match(serialized, /"id":"bob"/);
  assert.match(text, /Review the first procedure\./);
  assert.match(text, /Review the second procedure, and record its approval\./);
  assert.deepEqual(
    [...text.matchAll(/https?:\/\/[^\s]+/g)].map((match) => match[0]).sort(),
    [
      "https://example.invalid/procedure",
      "https://example.invalid/procedure-v2",
    ],
  );
  assert.equal(text.split(`look-back ${STEP}`).length - 1, 1);
});

test("repeating a merge after an interrupted donor deletion is idempotent", () => {
  const primary = confirmed(
    "Review the first procedure.",
    "https://example.invalid/procedure",
    "alice",
  );
  const donor = confirmed(
    "Review the second procedure.",
    "https://example.invalid/procedure-v2",
    "bob",
  );
  const once = mergeEvidenceBodies(primary, [donor]);
  assert.deepEqual(mergeEvidenceBodies(once, [primary, donor, donor]), once);
  assert.equal(evidenceHash(once), STEP);
  assert.match(JSON.stringify(once), /"id":"alice"/);
  assert.match(JSON.stringify(once), /"id":"bob"/);
});

test("a citation URL is not covered by a longer URL with the same prefix", () => {
  const result = mergeEvidenceBodies(
    confirmed(
      "Review the procedure.",
      "https://example.invalid/procedure-v2",
      "alice",
    ),
    [
      confirmed(
        "Review the procedure.",
        "https://example.invalid/procedure",
        "alice",
      ),
    ],
  );
  assert.deepEqual(
    [...commentText(result).matchAll(/https?:\/\/[^\s]+/g)]
      .map((match) => match[0])
      .sort(),
    [
      "https://example.invalid/procedure",
      "https://example.invalid/procedure-v2",
    ],
  );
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

test("legacy markers must be terminal top-level paragraphs and survive supplemental merges", () => {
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
  const donor = confirmed(
    "Review the procedure.",
    "https://example.invalid/procedure",
    "alice",
  );
  const merged = mergeEvidenceBodies(primary, [donor]);
  assert.equal(evidenceHash(merged), STEP);
  assert.deepEqual(merged.content?.at(-1), primary.content?.at(-1));
  assert.deepEqual(mergeEvidenceBodies(merged, [primary, donor]), merged);
  assert.equal(commentText(merged).split(`look-back ${STEP}`).length - 1, 1);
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

test("donor links and confirmer nodes retain their structure without mutating either input", () => {
  const primary = renderEvidenceComment({
    headline: "Step evidence",
    evidence: `Policy: step.\nlook-back ${STEP}`,
  });
  const donor: AdfNode = {
    type: "doc",
    version: 1,
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "Additional evidence" }],
      },
      {
        type: "codeBlock",
        content: [
          { type: "text", text: "Review both cited procedures." },
          { type: "hardBreak" },
          { type: "text", text: "look-back " },
          { type: "text", text: STEP },
        ],
      },
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "Procedure",
            marks: [
              {
                type: "link",
                attrs: { href: "https://example.invalid/procedure" },
              },
            ],
          },
          {
            type: "text",
            text: "Procedure v2",
            marks: [
              {
                type: "link",
                attrs: { href: "https://example.invalid/procedure-v2" },
              },
            ],
          },
        ],
      },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Confirmed by " },
          { type: "mention", attrs: { id: "alice", text: "Alice" } },
          { type: "text", text: " and " },
          { type: "mention", attrs: { id: "bob", text: "Bob" } },
        ],
      },
    ],
  };
  const before = structuredClone({ primary, donor });
  const merged = mergeEvidenceBodies(primary, [donor, donor]);
  assert.deepEqual({ primary, donor }, before);
  assert.deepEqual(
    merged.content?.slice(0, primary.content.length),
    primary.content,
  );
  const supplemental = merged.content?.at(-1);
  assert.equal(supplemental?.type, "blockquote");
  assert.deepEqual(supplemental.content?.slice(-2), donor.content?.slice(-2));
  assert.match(commentText(merged), /Review both cited procedures\./);
  assert.equal(commentText(merged).split(`look-back ${STEP}`).length - 1, 1);
  assert.equal(evidenceHash(merged), STEP);
  assert.deepEqual(mergeEvidenceBodies(merged, [donor]), merged);
});

test("R8-D review: re-merging an already merged source never nests blockquotes", () => {
  const primary = confirmed("Alpha.", "https://example.invalid/a", "alice");
  const merged = mergeEvidenceBodies(
    confirmed("Beta.", "https://example.invalid/b", "bob"),
    [confirmed("Gamma.", "https://example.invalid/c", "carol")],
  );
  const result = mergeEvidenceBodies(primary, [merged]);
  assert.doesNotThrow(() => assertValidEvidenceBody(result));
  const text = JSON.stringify(result);
  for (const expected of ["Alpha.", "Beta.", "Gamma.", "bob", "carol"])
    assert.ok(text.includes(expected), expected);
  assert.throws(
    () =>
      assertValidEvidenceBody({
        type: "doc",
        version: 1,
        content: [
          {
            type: "blockquote",
            content: [{ type: "blockquote", content: [{ type: "paragraph" }] }],
          },
        ],
      }),
    /invalid/i,
  );
});

test("R8-D: centred donor paragraphs lose block marks inside quotes, preserving inline content", () => {
  const primary = confirmed("Alpha.", "https://example.invalid/a", "alice");
  const donor: AdfNode = confirmed("Beta.", "https://example.invalid/b", "bob");
  donor.content![0].marks = [{ type: "alignment", attrs: { align: "center" } }];
  donor.content![0].content![0].marks = [
    { type: "strong" },
    { type: "link", attrs: { href: "https://example.invalid/b" } },
  ];
  const before = structuredClone({ primary, donor });
  assert.equal(validateAdf(primary), true);
  assert.equal(validateAdf(donor), true);
  const merged = mergeEvidenceBodies(primary, [donor]);
  const quoted = merged.content!.at(-1)!.content![0];
  assert.equal(quoted.marks, undefined);
  assert.deepEqual(quoted.content, donor.content![0].content);
  assert.deepEqual({ primary, donor }, before);
  assert.equal(evidenceHash(merged), STEP);
  assert.match(JSON.stringify(merged), /"id":"bob"/);
  assert.deepEqual(mergeEvidenceBodies(merged, [donor]), merged);
});

test("R8-D: merged formatted comments validate against the installed Atlassian JSON schema", () => {
  const primary: AdfNode = confirmed(
    "Alpha.",
    "https://example.invalid/a",
    "alice",
  );
  primary.content![0].marks = [
    { type: "alignment", attrs: { align: "center" } },
  ];
  for (const type of ["paragraph", "heading"]) {
    const donor: AdfNode = confirmed(
      "Beta.",
      "https://example.invalid/b",
      "bob",
    );
    donor.content![0] = {
      type,
      ...(type === "heading" ? { attrs: { level: 2 } } : {}),
      marks: [{ type: "alignment", attrs: { align: "center" } }],
      content: [{ type: "text", text: "Review this centred evidence." }],
    };
    assert.equal(validateAdf(donor), true);
    const merged = mergeEvidenceBodies(primary, [donor]);
    assert.equal(validateAdf(merged), true, JSON.stringify(validateAdf.errors));
    assert.deepEqual(merged.content![0], primary.content![0]);
    assert.doesNotThrow(() => assertValidEvidenceBody(merged));
  }
});

test("R8-D review: donor blocks a quote cannot hold (rule, panel) merge validly and keep their formatting", () => {
  const primary = confirmed("Alpha.", "https://example.invalid/a", "alice");
  const donor: AdfNode = confirmed("Beta.", "https://example.invalid/b", "bob");
  const panel: AdfNode = {
    type: "panel",
    attrs: { panelType: "info" },
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Panel note." }] },
    ],
  };
  donor.content!.splice(1, 0, { type: "rule" }, panel);
  assert.equal(validateAdf(donor), true);
  const merged = mergeEvidenceBodies(primary, [donor]);
  assert.equal(validateAdf(merged), true, JSON.stringify(validateAdf.errors));
  assert.equal(evidenceHash(merged), STEP);
  const types = merged.content!.map((node) => node.type);
  assert.ok(types.includes("rule"));
  assert.ok(types.includes("panel"));
  assert.ok(types.includes("blockquote"));
  assert.match(JSON.stringify(merged), /"id":"bob"/);
  assert.deepEqual(mergeEvidenceBodies(merged, [donor]), merged);
});

test("R8-D: the local validator rejects schema-invalid documents, including unchanged merges", () => {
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
    assert.throws(() => mergeEvidenceBodies(body, []), /invalid/i);
  }
});

test("the retired remote terminal marker identifies a comment and is stripped from supplements", () => {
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
  const merged = mergeEvidenceBodies(legacy("One", "1"), [legacy("Two", "2")]);
  assert.equal(evidenceHash(merged), STEP);
  assert.ok(JSON.stringify(merged).includes("Two"));
  assert.equal(commentText(merged).split("asfound-agent").length - 1, 1);
});
