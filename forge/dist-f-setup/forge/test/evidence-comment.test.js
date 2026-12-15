import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import Ajv from "ajv-draft-04";
import { assertCommentWithinLimit, assertValidEvidenceBody, commentText, evidenceHash, evidenceConfirmers, evidenceInput, JIRA_COMMENT_LIMIT, PANEL_POINTER, renderEvidenceComment, renderEvidenceSummary, SUMMARY_LIMIT, } from "../src/evidence-comment.js";
const STEP = "a".repeat(64);
const LINEAR = "b".repeat(64);
const validateAdf = new Ajv.default({ strict: false }).compile(createRequire(import.meta.url)("@atlaskit/adf-schema/json-schema/v1/full.json"));
function confirmed(instruction, url, account) {
    return renderEvidenceComment({
        headline: "Computed evidence",
        evidence: `Policy: step.\n## Space Instructions\n${instruction}\n## Relevant Context for This Task\n${url}\nlook-back ${STEP}`,
        confirmedBy: account,
    });
}
test("R8-D every renderer return is validated against the installed schema", () => {
    assert.throws(() => renderEvidenceComment({ headline: "", evidence: `look-back ${STEP}` }), /invalid/i);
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
        assert.equal(evidenceHash(renderEvidenceComment({ headline: "Evidence", evidence: marker })), undefined, marker);
    }
    assert.equal(evidenceHash(renderEvidenceComment({
        headline: "Evidence",
        evidence: `Evidence.\r\nlook-back ${STEP}\r\n\r\n`,
        confirmedBy: "alice",
    })), STEP);
});
test("nested quotations and later blocks cannot replace the primary code block identity", () => {
    const quoted = renderEvidenceComment({
        headline: "Quoted evidence",
        evidence: `look-back ${STEP}`,
    });
    assert.equal(evidenceHash({
        type: "doc",
        content: [{ type: "blockquote", content: quoted.content }],
    }), undefined);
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
    const primary = {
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
    assert.equal(evidenceHash({
        ...primary,
        content: [
            ...primary.content,
            {
                type: "paragraph",
                content: [{ type: "text", text: "Further context." }],
            },
        ],
    }), undefined);
});
test("marker-like text followed by a mention is not an exact legacy marker", () => {
    assert.equal(evidenceHash({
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
    }), undefined);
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
    const legacy = (text, digest) => ({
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
    assert.equal(evidenceHash({
        ...legacy("One", "1"),
        content: [
            {
                type: "codeBlock",
                content: [
                    { type: "text", text: `asfound-agent ${STEP} context abc` },
                ],
            },
        ],
    }), undefined);
});
test("R8-D confirmer parsing is anchored and never reads quoted entries or arbitrary mentions", () => {
    const valid = confirmed("Stored", "https://example.invalid/a", "alice");
    const paragraph = valid.content.at(-1);
    const body = {
        type: "doc",
        version: 1,
        content: [
            paragraph,
            {
                type: "blockquote",
                content: [
                    confirmed("Quoted", "https://example.invalid/q", "quoted").content.at(-1),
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
        evidence: `Original stored evidence.
look-back ${STEP}`,
        pointer: PANEL_POINTER,
    };
    const donor = confirmed("Untrusted donor text", "https://example.invalid/donor-only", "bob");
    donor.content.unshift({ type: "rule" });
    donor.content[1].marks = [{ type: "alignment", attrs: { align: "center" } }];
    donor.content[2].marks = [{ type: "breakout", attrs: { mode: "wide" } }];
    assert.equal(validateAdf(donor), true);
    const before = structuredClone(donor);
    const result = renderEvidenceSummary({
        ...stored,
        confirmers: ["alice", ...evidenceConfirmers(donor)],
    });
    assert.deepEqual(result.content.slice(0, 2), renderEvidenceSummary({ ...stored, confirmers: [] }).content);
    assert.deepEqual(evidenceConfirmers(result), ["alice", "bob"]);
    assert.doesNotMatch(JSON.stringify(result), /donor-only|Untrusted|breakout|alignment|blockquote|"rule"/);
    assert.equal(evidenceHash(result), STEP);
    assert.equal(validateAdf(result), true);
    assert.deepEqual(donor, before);
    assert.deepEqual(renderEvidenceSummary({
        ...stored,
        confirmers: evidenceConfirmers(result),
    }), result);
});
test("R8-D authenticated handoffs decode to plain input data, refusing arbitrary ADF", () => {
    const body = confirmed("Own context.", "https://example.invalid/procedure", "alice");
    const input = evidenceInput(body);
    assert.equal(input.headline, "Computed evidence");
    assert.match(input.evidence, /Own context\./);
    assert.doesNotMatch(JSON.stringify(input), /alice|mention/);
    assert.deepEqual(renderEvidenceComment({
        ...input,
        confirmedBy: evidenceConfirmers(body)[0],
    }), body);
    for (const extra of [
        { type: "rule" },
        {
            type: "paragraph",
            content: [{ type: "text", text: "Donor arbitrary text." }],
        },
        { type: "blockquote", content: [body.content.at(-1)] },
    ])
        assert.throws(() => evidenceInput({ ...body, content: [...body.content, extra] }), /Invalid/i);
    assert.throws(() => evidenceInput({
        ...body,
        content: [
            {
                ...body.content[0],
                marks: [{ type: "alignment", attrs: { align: "center" } }],
            },
            ...body.content.slice(1),
        ],
    }), /Invalid/i);
});
test("R8-D round ten: the summary stays far below Jira's limit, keeps the marker and points to the panel", () => {
    const rows = Array.from({ length: 154 }, (_, i) => `M-${i} reading 0.${String(i).padStart(6, "0")} verdict still conforms`).join("\n");
    const confirmers = Array.from({ length: 101 }, (_, i) => `fictional-c-${String(i).padStart(3, "0")}-${"x".repeat(100)}`);
    const body = renderEvidenceSummary({
        headline: "H".repeat(40000),
        evidence: `${"L".repeat(40000)}\n${rows.repeat(5)}\nlook-back ${STEP}`,
        confirmers,
        pointer: PANEL_POINTER,
    });
    assert.equal(validateAdf(body), true);
    assert.ok(JSON.stringify(body).length <= SUMMARY_LIMIT);
    assert.ok(SUMMARY_LIMIT <= JIRA_COMMENT_LIMIT / 2);
    assert.equal(evidenceHash(body), STEP);
    const text = commentText(body);
    assert.match(text, /Look-back panel/);
    assert.match(text, /91 further confirmers/);
    assert.deepEqual(evidenceConfirmers(body), confirmers.slice(0, 10));
    assert.deepEqual(renderEvidenceSummary({
        headline: "H".repeat(40000),
        evidence: `${"L".repeat(40000)}\n${rows.repeat(5)}\nlook-back ${STEP}`,
        confirmers,
        pointer: PANEL_POINTER,
    }), body, "deterministic");
});
test("R8-D round ten: a short summary keeps every line and confirmer", () => {
    const body = renderEvidenceSummary({
        headline: "Computed evidence",
        evidence: `Policy: step.\nlook-back ${STEP}`,
        confirmers: ["alice", "bob"],
        pointer: PANEL_POINTER,
    });
    assert.equal(commentText(body.content[1]), `Policy: step.\n${PANEL_POINTER}\nlook-back ${STEP}\n`);
    assert.deepEqual(evidenceConfirmers(body), ["alice", "bob"]);
    assert.equal(body.content.length, 4);
});
test("R8-D round ten: Jira's comment limit is enforced before any write", () => {
    const body = renderEvidenceComment({
        headline: "Long",
        evidence: `${"x".repeat(JIRA_COMMENT_LIMIT)}\nlook-back ${STEP}`,
    });
    assert.throws(() => assertCommentWithinLimit(body), /32,767/);
    assert.doesNotThrow(() => assertCommentWithinLimit(renderEvidenceComment({
        headline: "Short",
        evidence: `look-back ${STEP}`,
    })));
});
test("R8-D round ten: the summary bound holds for escaped characters and never splits a surrogate pair", () => {
    const escaped = '"\\\u0001'.repeat(200);
    const emoji = `${"x".repeat(296)}😀😀`;
    const body = renderEvidenceSummary({
        headline: emoji,
        evidence: [
            ...Array.from({ length: 14 }, () => escaped),
            `${escaped}\nlook-back ${STEP}`,
        ].join("\n"),
        confirmers: Array.from({ length: 11 }, (_, i) => `${i}${"\u0001".repeat(127)}`.slice(0, 128)),
        pointer: PANEL_POINTER,
    });
    assert.equal(validateAdf(body), true);
    assert.ok(JSON.stringify(body).length <= SUMMARY_LIMIT);
    assert.equal(evidenceHash(body), STEP);
    const headline = body.content[0].content[0].text;
    assert.ok(JSON.stringify(headline).length <= 300);
    assert.equal(headline.endsWith("…"), true);
    assert.doesNotMatch(headline, /[\ud800-\udbff](?![\udc00-\udfff])/);
    for (const line of commentText(body.content[1]).split("\n"))
        assert.ok(JSON.stringify(line).length <= 300, line);
});
