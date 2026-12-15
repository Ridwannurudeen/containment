import assert from "node:assert/strict";
import { test } from "node:test";
import { Jira, SAMPLE_LABEL, } from "../src/jira.js";
const event = {
    id: "EV-FICTIONAL-TAG",
    instrumentId: "REF-FICTIONAL",
    at: "2026-07-14T09:00:00Z",
    kind: "asset tag",
    summary: "Fictional asset label applied to the reference weight.",
};
function fixture() {
    const standard = {
        id: "700",
        key: "FICTION-1",
        fields: {
            project: { id: "100" },
            status: { name: "Open" },
            labels: [SAMPLE_LABEL],
            issuelinks: [],
        },
        properties: {
            asfound: {
                version: 1,
                kind: "instrument",
                sample: true,
                data: {
                    id: event.instrumentId,
                    kind: "standard",
                    nominal: 100,
                    unit: "mg",
                },
            },
        },
    };
    const issues = new Map([[standard.id, standard]]);
    const calls = [];
    let visible = true;
    let createFailure;
    let loseLink = false;
    let loseDelete = false;
    let ledgerWrites = 0;
    let ledgerFailure;
    const authority = new Map();
    let storeWrites = 0;
    let storeFailure;
    let storeReadFailure = false;
    const store = {
        async get(id) {
            if (storeReadFailure)
                throw new Error("Trusted event store unavailable");
            return structuredClone(authority.get(id));
        },
        async put(id, setup) {
            storeWrites++;
            const fault = storeFailure?.at === storeWrites ? storeFailure : undefined;
            if (!fault || fault.applied)
                authority.set(id, structuredClone(setup));
            if (fault)
                throw new Error("Lost trusted store acknowledgement");
        },
    };
    function response(value, status = 200) {
        return {
            status,
            ok: status >= 200 && status < 300,
            text: async () => (value === undefined ? "" : JSON.stringify(value)),
        };
    }
    const transport = async (path, options) => {
        const body = options.body ? JSON.parse(options.body) : undefined;
        calls.push({
            path,
            method: options.method,
            ...(body === undefined ? {} : { body }),
        });
        if (path === "/rest/api/3/search/jql") {
            const search = body;
            const label = /labels = "([^"]+)"/.exec(search.jql)[1];
            assert.ok(search.properties.includes("asfound-event"));
            return response({
                issues: visible
                    ? [...issues.values()].filter((issue) => issue.fields.labels.includes(label))
                    : [],
            });
        }
        if (path === "/rest/api/3/issue" && options.method === "POST") {
            const create = body;
            const setup = standard.properties?.["asfound-event-setup"];
            assert.ok(setup?.events.some((entry) => entry.pending && !entry.issueId), "pending create must be durable before POST");
            assert.deepEqual(authority.get(standard.id), setup, "trusted pending intent must precede POST");
            if (createFailure === "rejected") {
                createFailure = undefined;
                return response({}, 400);
            }
            if (createFailure === "unavailable")
                return response({}, 503);
            const id = String(700 +
                calls.filter((call) => call.path === "/rest/api/3/issue" && call.method === "POST").length);
            const issue = {
                id,
                key: `FICTION-${id}`,
                fields: {
                    ...create.fields,
                    status: { name: "Open" },
                    issuelinks: [],
                },
                properties: Object.fromEntries(create.properties.map((property) => [property.key, property.value])),
            };
            issues.set(id, issue);
            if (createFailure === "lost") {
                createFailure = undefined;
                throw new Error("Lost create acknowledgement");
            }
            if (createFailure === "missing-id") {
                createFailure = undefined;
                return response({}, 201);
            }
            return response({ id, key: issue.key }, 201);
        }
        if (path === "/rest/api/3/issueLink") {
            const link = body;
            const setup = standard.properties?.["asfound-event-setup"];
            assert.ok(setup.events.some((entry) => entry.issueId === link.inwardIssue.id && !entry.pending), "mapped event must be durable before linking");
            assert.deepEqual(authority.get(standard.id), setup, "trusted mapping must precede link");
            issues.get(link.inwardIssue.id).fields.issuelinks.push({
                type: link.type,
                outwardIssue: link.outwardIssue,
            });
            if (loseLink) {
                loseLink = false;
                throw new Error("Lost link acknowledgement");
            }
            return response();
        }
        const match = /^\/rest\/api\/3\/issue\/([^/?]+)(?:\/properties\/([^?]+))?/.exec(path);
        assert.ok(match, path);
        const issue = issues.get(decodeURIComponent(match[1]));
        if (!issue)
            return response({}, 404);
        if (options.method === "GET")
            return response(issue);
        if (options.method === "PUT" && match[2] === "asfound-event-setup") {
            ledgerWrites++;
            const fault = ledgerFailure?.at === ledgerWrites ? ledgerFailure : undefined;
            if (!fault || fault.applied) {
                issue.properties ??= {};
                issue.properties["asfound-event-setup"] = body;
            }
            if (fault)
                throw new Error("Lost ledger acknowledgement");
            return response();
        }
        if (options.method === "DELETE") {
            assert.notEqual(issue.id, standard.id);
            issues.delete(issue.id);
            if (loseDelete) {
                loseDelete = false;
                throw new Error("Lost delete acknowledgement");
            }
            return response();
        }
        assert.fail(`${options.method} ${path}`);
    };
    return {
        standard,
        issues,
        calls,
        authority,
        store,
        jira: new Jira(transport),
        set visible(value) {
            visible = value;
        },
        set createFailure(value) {
            createFailure = value;
        },
        set loseLink(value) {
            loseLink = value;
        },
        set loseDelete(value) {
            loseDelete = value;
        },
        set ledgerFailure(value) {
            ledgerFailure = value;
        },
        set storeFailure(value) {
            storeFailure = value;
        },
        set storeReadFailure(value) {
            storeReadFailure = value;
        },
        events: () => [...issues.values()].filter((issue) => issue.id !== standard.id),
        creates: () => calls.filter((call) => call.path === "/rest/api/3/issue" && call.method === "POST"),
        links: () => calls.filter((call) => call.path === "/rest/api/3/issueLink"),
        deletes: () => calls.filter((call) => call.method === "DELETE"),
        seed: (events = [event]) => new Jira(transport).seedEvents("700", "100", "101", "102", events, store),
    };
}
test("R10 Jira reads dated event context and stored proposals without writing", async () => {
    const fake = fixture();
    await fake.jira.issue("700");
    const request = new URL(fake.calls[0].path, "https://fiction.invalid");
    for (const field of ["summary", "duedate", "created"])
        assert.ok(request.searchParams.get("fields").split(",").includes(field), field);
    for (const property of [
        "asfound-event",
        "asfound-event-setup",
        "asfound-check-proposal",
    ])
        assert.ok(request.searchParams.get("properties").split(",").includes(property), property);
    assert.equal(fake.calls.length, 1);
});
test("R10 event seed is idempotent, journals before mutations and preserves edited text", async () => {
    const fake = fixture();
    const second = {
        ...event,
        id: "EV-FICTIONAL-MAINT",
        kind: "maintenance",
    };
    assert.deepEqual(await fake.seed([event, second]), event);
    assert.equal(fake.events().length, 1);
    const first = fake.events()[0];
    assert.deepEqual(first.properties?.["asfound-event"], {
        version: 1,
        ...event,
    });
    assert.ok(first.fields.labels.includes("asfound-event"));
    assert.ok(first.fields.labels.includes(SAMPLE_LABEL));
    first.fields.summary = "User's corrected description";
    assert.deepEqual(await fake.seed([event, second]), second);
    assert.equal(await fake.seed([event, second]), undefined);
    assert.equal(fake.events().length, 2);
    assert.equal(fake.creates().length, 2);
    assert.equal(fake.links().length, 2);
    assert.equal(first.fields.summary, "User's corrected description");
});
test("R10 lost event create waits for search visibility then recovers without duplicates", async () => {
    const fake = fixture();
    fake.createFailure = "lost";
    await assert.rejects(fake.seed(), /Lost create/);
    fake.visible = false;
    await assert.rejects(fake.seed(), /unknown outcome|index/i);
    assert.equal(fake.creates().length, 1);
    fake.visible = true;
    await fake.seed();
    await fake.seed();
    assert.equal(fake.creates().length, 1);
    assert.equal(fake.links().length, 1);
    const setup = fake.authority.get("700");
    assert.equal(setup.events[0].recovered, true);
});
test("R10 applied pending and mapping ledger writes recover lost acknowledgements", async () => {
    for (const at of [1, 2]) {
        const fake = fixture();
        fake.ledgerFailure = { at, applied: true };
        await fake.seed();
        await fake.seed();
        assert.equal(fake.creates().length, 1, `ledger write ${at}`);
        assert.equal(fake.links().length, 1, `ledger write ${at}`);
    }
});
test("R10 a malformed create acknowledgement stays pending and recovers its owned event", async () => {
    const fake = fixture();
    fake.createFailure = "missing-id";
    await assert.rejects(fake.seed(), /unknown outcome|acknowledgement/i);
    fake.visible = false;
    await assert.rejects(fake.seed(), /unknown outcome|index/i);
    fake.visible = true;
    await fake.seed();
    assert.equal(fake.creates().length, 1);
    assert.equal(fake.links().length, 1);
});
test("R10 unapplied pending ledger writes cannot create an unjournaled event", async () => {
    const fake = fixture();
    fake.ledgerFailure = { at: 1, applied: false };
    await assert.rejects(fake.seed(), /ledger/i);
    assert.equal(fake.creates().length, 0);
    await fake.seed();
    assert.equal(fake.creates().length, 1);
});
test("R10 lost link acknowledgement uses the mapped event and existing outward link", async () => {
    const fake = fixture();
    fake.loseLink = true;
    await assert.rejects(fake.seed(), /Lost link/);
    fake.visible = false;
    await fake.seed();
    assert.equal(fake.creates().length, 1);
    assert.equal(fake.links().length, 1);
});
test("R10 definitive create rejection permits a retry while ambiguous rejection remains pending", async () => {
    const rejected = fixture();
    rejected.createFailure = "rejected";
    await assert.rejects(rejected.seed(), /400/);
    await rejected.seed();
    assert.equal(rejected.events().length, 1);
    const ambiguous = fixture();
    ambiguous.createFailure = "unavailable";
    await assert.rejects(ambiguous.seed(), /503/);
    await assert.rejects(ambiguous.seed(), /unknown outcome|index/i);
    assert.equal(ambiguous.creates().length, 1);
});
test("R10 recovered event identity requires the exact event property, project and ownership labels", async () => {
    for (const change of [
        "property",
        "project",
        "sample",
        "identity",
        "event-label",
    ]) {
        const fake = fixture();
        fake.createFailure = "lost";
        await assert.rejects(fake.seed(), /Lost create/);
        const issue = fake.events()[0];
        if (change === "property")
            issue.properties["asfound-event"] = {
                version: 1,
                ...event,
                summary: "Different event",
            };
        if (change === "project")
            issue.fields.project.id = "999";
        if (change === "sample")
            issue.fields.labels = issue.fields.labels.filter((label) => label !== SAMPLE_LABEL);
        if (change === "identity") {
            await fake.seed();
            issue.fields.labels = issue.fields.labels.filter((label) => label === SAMPLE_LABEL || label === "asfound-event");
        }
        if (change === "event-label")
            issue.fields.labels = issue.fields.labels.filter((label) => label !== "asfound-event");
        await assert.rejects(fake.seed(), /identif|owner|event/i, change);
        assert.equal(fake.creates().length, 1, change);
    }
});
test("R10 reset removes only journaled owned events and recovers lost delete and ledger responses", async () => {
    for (const lost of ["delete", "ledger"]) {
        const fake = fixture();
        await fake.seed();
        const unrelated = structuredClone(fake.events()[0]);
        unrelated.id = "900";
        unrelated.fields.labels = [SAMPLE_LABEL, "asfound-event"];
        fake.issues.set(unrelated.id, unrelated);
        if (lost === "delete")
            fake.loseDelete = true;
        if (lost === "ledger")
            fake.ledgerFailure = { at: 3, applied: true };
        await fake.jira.removeEvents("700", "100", fake.store);
        await fake.jira.removeEvents("700", "100", fake.store);
        assert.deepEqual(fake.events().map((issue) => issue.id), ["900"]);
        assert.equal(fake.deletes().length, 1);
        assert.ok(fake.issues.has("700"));
    }
});
test("R10 reset retains an unresolved create until its recovered issue is manually removed", async () => {
    const fake = fixture();
    fake.createFailure = "lost";
    await assert.rejects(fake.seed(), /Lost create/);
    fake.visible = false;
    await assert.rejects(fake.jira.removeEvents("700", "100", fake.store), /unknown outcome|index/i);
    assert.equal(fake.deletes().length, 0);
    fake.visible = true;
    await assert.rejects(fake.jira.removeEvents("700", "100", fake.store), /unconfirmed|manually/i);
    assert.equal(fake.deletes().length, 0);
    assert.ok(fake.authority.has("700"));
    fake.issues.delete(fake.events()[0].id);
    await fake.jira.removeEvents("700", "100", fake.store);
    assert.equal(fake.events().length, 0);
});
test("R10 seed and reset reject corrupted ledgers and changed event ownership", async () => {
    for (const change of [
        "project",
        "standard",
        "instrument",
        "entry",
        "event",
    ]) {
        const fake = fixture();
        await fake.seed();
        const ledger = fake.authority.get("700");
        if (change === "project")
            ledger.projectId = "999";
        if (change === "standard")
            ledger.standardIssueId = "999";
        if (change === "instrument")
            ledger.instrumentId = "ANOTHER-REF";
        if (change === "entry")
            ledger.events = [null];
        if (change === "event")
            fake.events()[0].properties["asfound-event"] = {
                version: 1,
                ...event,
                at: "2026-08-14T09:00:00Z",
            };
        await assert.rejects(fake.seed(), /event|identif|owner|ledger/i, change);
        await assert.rejects(fake.jira.removeEvents("700", "100", fake.store), /event|identif|owner|ledger/i, change);
        assert.equal(fake.deletes().length, 0, change);
    }
});
test("R10 event setup refuses a foreign standard, duplicate identities and changed seed data", async () => {
    const foreign = fixture();
    foreign.standard.fields.project.id = "999";
    await assert.rejects(foreign.seed(), /standard|project|owner/i);
    assert.equal(foreign.creates().length, 0);
    const duplicate = fixture();
    await assert.rejects(duplicate.seed([event, event]), /duplicate|event/i);
    assert.equal(duplicate.creates().length, 0);
    const changed = fixture();
    await changed.seed();
    await assert.rejects(changed.seed([{ ...event, summary: "Replacement seed text" }]), /event|changed|ledger/i);
    assert.equal(changed.creates().length, 1);
});
test("R10 forged Jira ledger cannot replace a trusted mapping with a foreign event", async () => {
    const fake = fixture();
    await fake.seed();
    const original = fake.events()[0];
    const foreign = structuredClone(original);
    foreign.id = "900";
    fake.issues.set(foreign.id, foreign);
    const forged = fake.standard.properties["asfound-event-setup"];
    forged.events[0].issueId = foreign.id;
    await fake.jira.removeEvents("700", "100", fake.store);
    assert.ok(fake.issues.has(foreign.id));
    assert.ok(!fake.issues.has(original.id));
    assert.deepEqual(fake.deletes().map((call) => call.path), [`/rest/api/3/issue/${original.id}`]);
});
test("R10 an editable Jira ledger without trusted ownership cannot seed or delete", async () => {
    const fake = fixture();
    await fake.seed();
    fake.authority.clear();
    await assert.rejects(fake.seed(), /authoritative|trusted|ownership/i);
    await assert.rejects(fake.jira.removeEvents("700", "100", fake.store), /authoritative|trusted|ownership/i);
    assert.equal(fake.deletes().length, 0);
    assert.equal(fake.creates().length, 1);
    delete fake.standard.properties["asfound-event-setup"];
    await fake.jira.removeEvents("700", "100", fake.store);
    assert.equal(fake.deletes().length, 0);
    await assert.rejects(fake.seed(), /authoritative|trusted|ownership/i);
    assert.equal(fake.creates().length, 1);
});
test("R10 trusted pending, mapping and reset writes recover lost acknowledgements", async () => {
    for (const at of [1, 2, 3]) {
        const fake = fixture();
        fake.storeFailure = { at, applied: true };
        await fake.seed();
        await fake.jira.removeEvents("700", "100", fake.store);
        const saved = fake.authority.get("700");
        assert.equal(saved.events[0].removed, true);
        assert.equal(fake.creates().length, 1);
        assert.equal(fake.deletes().length, 1);
    }
});
test("R10 unavailable trusted storage prevents create and reset mutations", async () => {
    const beforeCreate = fixture();
    beforeCreate.storeFailure = { at: 1, applied: false };
    await assert.rejects(beforeCreate.seed(), /trusted store/i);
    assert.equal(beforeCreate.creates().length, 0);
    assert.equal(beforeCreate.calls.filter((call) => call.method === "PUT").length, 0);
    await beforeCreate.seed();
    assert.equal(beforeCreate.creates().length, 1);
    beforeCreate.storeReadFailure = true;
    await assert.rejects(beforeCreate.jira.removeEvents("700", "100", beforeCreate.store), /store/i);
    assert.equal(beforeCreate.deletes().length, 0);
    const beforeDelete = fixture();
    beforeDelete.createFailure = "lost";
    await assert.rejects(beforeDelete.seed(), /Lost create/);
    beforeDelete.storeFailure = { at: 2, applied: false };
    await assert.rejects(beforeDelete.jira.removeEvents("700", "100", beforeDelete.store), /trusted store/i);
    assert.equal(beforeDelete.deletes().length, 0);
    await assert.rejects(beforeDelete.jira.removeEvents("700", "100", beforeDelete.store), /unconfirmed|manually/i);
    assert.equal(beforeDelete.deletes().length, 0);
    beforeDelete.issues.delete(beforeDelete.events()[0].id);
    await beforeDelete.jira.removeEvents("700", "100", beforeDelete.store);
    assert.equal(beforeDelete.deletes().length, 0);
});
test("R10 trusted recovery rejects any event carrying a lab record property", async () => {
    const fake = fixture();
    fake.createFailure = "lost";
    await assert.rejects(fake.seed(), /Lost create/);
    fake.events()[0].properties.asfound = fake.standard.properties.asfound;
    await assert.rejects(fake.seed(), /event|owner|lab/i);
    await assert.rejects(fake.jira.removeEvents("700", "100", fake.store), /event|owner|lab/i);
    assert.equal(fake.deletes().length, 0);
});
test("R10 a trusted pending intent never grants deletion authority to forged search metadata", async () => {
    for (const recover of ["seed", "reset"]) {
        const fake = fixture();
        fake.createFailure = "lost";
        await assert.rejects(fake.seed(), /Lost create/);
        const original = fake.events()[0];
        const forged = structuredClone(original);
        forged.id = "900";
        fake.issues.set(forged.id, forged);
        original.fields.labels = [];
        if (recover === "seed")
            await fake.seed();
        await assert.rejects(fake.jira.removeEvents("700", "100", fake.store), /unconfirmed|manually/i);
        assert.equal(fake.deletes().length, 0, recover);
        assert.ok(fake.issues.has(forged.id), recover);
        const setup = fake.authority.get("700");
        assert.equal(setup.events[0].issueId, forged.id, recover);
        assert.equal(setup.events[0].recovered, true, recover);
    }
});
test("R10 a missing standard retains all unresolved trusted event ownership", async () => {
    for (const state of ["pending", "mapped", "removed", "absent"]) {
        const fake = fixture();
        if (state === "pending") {
            fake.createFailure = "unavailable";
            await assert.rejects(fake.seed(), /503/);
        }
        else if (state !== "absent") {
            await fake.seed();
            if (state === "removed")
                await fake.jira.removeEvents("700", "100", fake.store);
        }
        const retained = structuredClone(fake.authority.get("700"));
        fake.issues.delete("700");
        if (state === "mapped" || state === "pending")
            await assert.rejects(fake.jira.removeEvents("700", "100", fake.store), /standard|unresolved/i, state);
        else
            await fake.jira.removeEvents("700", "100", fake.store);
        assert.deepEqual(fake.authority.get("700"), retained, state);
        assert.equal(fake.deletes().length, state === "removed" ? 1 : 0, state);
    }
});
