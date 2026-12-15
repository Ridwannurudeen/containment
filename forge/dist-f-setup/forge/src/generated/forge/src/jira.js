import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { parseRecord } from "./records.js";
import { assertCommentWithinLimit, assertValidEvidenceBody, evidenceHash, } from "./evidence-comment.js";
import { assembleHandoff, handoffChunkCount, handoffChunkProperty, handoffProperty, parseHandoff, } from "./evidence-handoff.js";
export const SAMPLE_LABEL = "asfound-sample-v1";
export const CHECK_PROPOSAL_LABEL = "asfound-check-proposal";
export const PRIVATE_LOT_CUSTOMER = "asfound-private-customer";
export const CASE_REVIEW_STALE_LABEL = "asfound-case-review-stale";
const segment = (id) => encodeURIComponent(id);
function recordProperty(record) {
    return record.kind === "lot"
        ? { ...record, data: { ...record.data, customer: PRIVATE_LOT_CUSTOMER } }
        : record;
}
const eventLabel = (standardIssueId, event) => `asfound-event-${createHash("sha256")
    .update(JSON.stringify([standardIssueId, event.instrumentId, event.id]))
    .digest("hex")
    .slice(0, 24)}`;
function eventObject(input, fields) {
    if (!input ||
        typeof input !== "object" ||
        Array.isArray(input) ||
        Object.keys(input).some((key) => !fields.includes(key)))
        throw new Error("The sample event ledger is invalid. Repair it before retrying.");
    return input;
}
function sampleEvent(input) {
    const value = eventObject(input, [
        "id",
        "instrumentId",
        "at",
        "kind",
        "summary",
    ]);
    if (typeof value.id !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value.id) ||
        typeof value.instrumentId !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value.instrumentId) ||
        typeof value.at !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value.at) ||
        !Number.isFinite(Date.parse(value.at)) ||
        (value.kind !== "asset tag" &&
            value.kind !== "maintenance" &&
            value.kind !== "deviation") ||
        typeof value.summary !== "string" ||
        !value.summary.trim() ||
        value.summary.length > 255)
        throw new Error("The sample event ledger contains an invalid event.");
    return value;
}
function eventSetup(issue, projectId, input) {
    const record = parseRecord(issue.properties?.asfound);
    if (issue.fields.project.id !== projectId ||
        !issue.fields.labels.includes(SAMPLE_LABEL) ||
        record.kind !== "instrument")
        throw new Error("The sample event standard no longer identifies this lab's standard.");
    if (input === undefined)
        return {
            version: 1,
            standardIssueId: issue.id,
            projectId,
            instrumentId: record.data.id,
            events: [],
        };
    const setup = storedEventSetup(input, issue.id, projectId);
    if (setup.instrumentId !== record.data.id)
        throw new Error("The sample event ledger does not identify this standard.");
    return setup;
}
function storedEventSetup(input, standardIssueId, projectId) {
    const value = eventObject(input, [
        "version",
        "standardIssueId",
        "projectId",
        "instrumentId",
        "events",
    ]);
    if (value.version !== 1 ||
        value.standardIssueId !== standardIssueId ||
        value.projectId !== projectId ||
        typeof value.instrumentId !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value.instrumentId) ||
        !Array.isArray(value.events))
        throw new Error("The sample event ledger does not identify this standard.");
    const instrumentId = value.instrumentId;
    const events = value.events.map((input) => {
        const entry = eventObject(input, [
            "event",
            "label",
            "pending",
            "issueId",
            "removed",
            "recovered",
        ]);
        const event = sampleEvent(entry.event);
        if (event.instrumentId !== instrumentId ||
            entry.label !== eventLabel(standardIssueId, event) ||
            typeof entry.pending !== "boolean" ||
            (entry.issueId !== undefined &&
                (typeof entry.issueId !== "string" ||
                    !entry.issueId.trim() ||
                    entry.issueId === standardIssueId ||
                    entry.pending)) ||
            (entry.removed !== undefined &&
                (entry.removed !== true || !entry.issueId)) ||
            (entry.recovered !== undefined &&
                (entry.recovered !== true || !entry.issueId)))
            throw new Error("The sample event ledger contains an invalid event identity.");
        return {
            event,
            label: entry.label,
            pending: entry.pending,
            ...(entry.issueId === undefined
                ? {}
                : { issueId: entry.issueId }),
            ...(entry.removed === undefined ? {} : { removed: true }),
            ...(entry.recovered === undefined ? {} : { recovered: true }),
        };
    });
    const mapped = events.flatMap((entry) => entry.issueId ? [entry.issueId] : []);
    if (new Set(events.map((entry) => entry.event.id)).size !== events.length ||
        new Set(mapped).size !== mapped.length)
        throw new Error("The sample event ledger contains duplicate event identities.");
    return {
        version: 1,
        standardIssueId,
        projectId,
        instrumentId,
        events,
    };
}
function assertEventOwnership(issue, setup, entry) {
    if (issue.id === setup.standardIssueId ||
        (entry.issueId !== undefined && issue.id !== entry.issueId) ||
        issue.properties?.asfound !== undefined ||
        issue.fields.project.id !== setup.projectId ||
        !issue.fields.labels.includes(SAMPLE_LABEL) ||
        !issue.fields.labels.includes("asfound-event") ||
        !issue.fields.labels.includes(entry.label) ||
        !isDeepStrictEqual(issue.properties?.["asfound-event"], {
            version: 1,
            ...entry.event,
        }))
        throw new Error("The sample event work item no longer identifies this owned event.");
}
export class JiraError extends Error {
    status;
    retryAfterSeconds;
    constructor(status, message, retryAfterSeconds) {
        super(message);
        this.status = status;
        this.retryAfterSeconds = retryAfterSeconds;
    }
}
export class Jira {
    request;
    identityScope;
    ownAccountIds = new Map();
    constructor(request, identityScope = () => "") {
        this.request = request;
        this.identityScope = identityScope;
    }
    withPrivacyDeadline(deadline, now) {
        return new Jira((path, options) => {
            const remaining = deadline - now();
            if (remaining <= 0)
                throw new DOMException("Privacy work slice ended.", "TimeoutError");
            return this.request(path, { ...options, signal: AbortSignal.timeout(remaining) });
        }, this.identityScope);
    }
    appAccountId() {
        const scope = this.identityScope();
        const cached = this.ownAccountIds.get(scope);
        if (cached)
            return cached;
        const identity = this.json("/rest/api/3/myself")
            .then((value) => {
            if (!value ||
                typeof value !== "object" ||
                !("accountType" in value) ||
                value.accountType !== "app" ||
                !("accountId" in value) ||
                typeof value.accountId !== "string" ||
                !value.accountId.trim() ||
                value.accountId === "unknown")
                throw new Error("The app account identity could not be resolved. No comments were changed or posted.");
            return value.accountId;
        })
            .catch((error) => {
            this.ownAccountIds.delete(scope);
            throw error;
        });
        this.ownAccountIds.set(scope, identity);
        return identity;
    }
    async json(path, method = "GET", body) {
        const response = await this.request(path, {
            method,
            headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        if (response.status === 429) {
            const after = response.headers?.get("Retry-After")?.trim();
            const delay = after && /^\d+$/.test(after) ? Number(after) : NaN;
            const reset = Date.parse(response.headers?.get("X-RateLimit-Reset") ?? "");
            const seconds = Number.isSafeInteger(delay) && delay < Number.MAX_SAFE_INTEGER
                ? delay
                : Number.isFinite(reset)
                    ? Math.max(0, Math.ceil((reset - Date.now()) / 1000))
                    : 2;
            throw new JiraError(429, `Jira reached its rate limit (HTTP 429). Wait at least ${seconds} seconds before retrying.`, seconds);
        }
        if (!response.ok)
            throw new JiraError(response.status, `Jira ${method} ${path.split("?")[0]} returned ${response.status}. Check the app permissions and space configuration, then retry.`);
        const text = await response.text();
        return (text ? JSON.parse(text) : undefined);
    }
    async requireAdmin() {
        const value = await this.json("/rest/api/3/mypermissions?permissions=ADMINISTER");
        if (value.permissions.ADMINISTER?.havePermission !== true)
            throw new Error("Jira administrator permission is required.");
    }
    async requirePermission(projectId, permission, issueId) {
        const query = new URLSearchParams({ permissions: permission, projectId });
        if (issueId)
            query.set("issueId", issueId);
        const value = await this.json(`/rest/api/3/mypermissions?${query}`);
        if (value.permissions[permission]?.havePermission !== true)
            throw new Error(permission === "EDIT_ISSUES"
                ? "Edit work items permission is required for this lab."
                : permission === "CREATE_ISSUES"
                    ? "Create work items permission is required for this lab."
                    : permission === "LINK_ISSUES"
                        ? "Link work items permission is required."
                        : permission === "ADD_COMMENTS"
                            ? "Add comments permission is required."
                            : permission === "TRANSITION_ISSUES"
                                ? "Transition work items permission is required."
                                : "Browse space permission is required for this lab.");
    }
    async projects() {
        const projects = [];
        let startAt = 0;
        for (;;) {
            const page = await this.json(`/rest/api/3/project/search?typeKey=software&maxResults=50&startAt=${startAt}`);
            projects.push(...page.values.filter((p) => p.projectTypeKey === "software"));
            if (page.isLast || page.values.length === 0)
                return projects;
            startAt += page.values.length;
        }
    }
    async project(id) {
        const project = await this.json(`/rest/api/3/project/${segment(id)}`);
        const issueTypes = [];
        let startAt = 0;
        for (;;) {
            const page = await this.json(`/rest/api/3/issue/createmeta/${segment(id)}/issuetypes?startAt=${startAt}&maxResults=50`);
            issueTypes.push(...page.issueTypes.filter((type) => !type.subtask));
            startAt += page.issueTypes.length;
            if (startAt >= page.total || page.issueTypes.length === 0)
                break;
        }
        return { ...project, issueTypes };
    }
    async linkTypes() {
        const result = await this.json("/rest/api/3/issueLinkType");
        return result.issueLinkTypes;
    }
    issue(id) {
        return this.json(`/rest/api/3/issue/${segment(id)}?fields=project,status,labels,issuelinks,description,summary,duedate,created&properties=asfound,asfound-lookback,asfound-containment,asfound-notice,asfound-notice-withdrawal,asfound-event,asfound-event-setup,asfound-check-proposal`);
    }
    async findSample(projectId, identityLabel) {
        const result = await this.json("/rest/api/3/search/jql", "POST", {
            jql: `project = ${Number(projectId)} AND labels = "${identityLabel}"`,
            fields: ["project", "status", "labels", "issuelinks"],
            properties: [
                "asfound",
                "asfound-notice",
                "asfound-event",
                "asfound-event-setup",
            ],
            maxResults: 2,
        });
        if (result.issues.length > 1)
            throw new Error("Duplicate sample records were found. Resolve the duplicate before retrying setup.");
        return result.issues[0];
    }
    async setEventSetup(setup, store, updateJira = true) {
        if (Buffer.byteLength(JSON.stringify(setup), "utf8") > 32768)
            throw new Error("The sample event ledger exceeds Jira's entity-property limit.");
        try {
            await store.put(setup.standardIssueId, setup);
        }
        catch (error) {
            if (!isDeepStrictEqual(await store.get(setup.standardIssueId), setup))
                throw error;
        }
        if (!updateJira)
            return;
        try {
            await this.json(`/rest/api/3/issue/${segment(setup.standardIssueId)}/properties/asfound-event-setup`, "PUT", setup);
        }
        catch (error) {
            if (error instanceof JiraError && error.status === 429)
                throw error;
            const current = await this.issue(setup.standardIssueId);
            if (!isDeepStrictEqual(current.properties?.["asfound-event-setup"], setup))
                throw error;
        }
    }
    /** Seed or repair at most one dated event before yielding to the caller. */
    async seedEvents(standardIssueId, projectId, issueTypeId, linkTypeId, events, store) {
        const standard = await this.issue(standardIssueId);
        const stored = await store.get(standardIssueId);
        if (stored === undefined &&
            standard.properties?.["asfound-event-setup"] !== undefined)
            throw new Error("The authoritative sample event ledger is missing. Editable Jira metadata cannot establish event ownership.");
        const setup = eventSetup(standard, projectId, stored);
        const requested = events.map(sampleEvent);
        if (new Set(requested.map((event) => event.id)).size !== requested.length ||
            requested.some((event) => event.instrumentId !== setup.instrumentId) ||
            setup.events.some((entry) => entry.removed ||
                !requested.some((event) => isDeepStrictEqual(event, entry.event))))
            throw new Error("The sample events changed or their reset is unfinished. Repair the event ledger before retrying.");
        for (const event of requested) {
            let entry = setup.events.find((entry) => entry.event.id === event.id);
            if (!entry) {
                entry = {
                    event,
                    label: eventLabel(standardIssueId, event),
                    pending: false,
                };
                setup.events.push(entry);
            }
            const hadIssue = entry.issueId !== undefined;
            if (!entry.issueId) {
                const found = await this.findSample(projectId, entry.label);
                if (found) {
                    if (!entry.pending)
                        throw new Error("The event has no authoritative pending create intent. Editable Jira metadata cannot establish event ownership.");
                    assertEventOwnership(found, setup, entry);
                    entry.issueId = found.id;
                    entry.pending = false;
                    entry.recovered = true;
                }
                else {
                    if (entry.pending)
                        throw new Error("The previous sample event create has an unknown outcome. Wait for Jira search to index it and retry.");
                    entry.pending = true;
                    try {
                        await this.setEventSetup(setup, store);
                    }
                    catch (error) {
                        try {
                            if (isDeepStrictEqual(await store.get(standardIssueId), setup)) {
                                entry.pending = false;
                                await this.setEventSetup(setup, store, false);
                            }
                        }
                        catch (cleanupError) {
                            if (!(error instanceof JiraError && error.status === 429))
                                throw cleanupError;
                            error.cause = cleanupError;
                        }
                        throw error;
                    }
                    let created;
                    try {
                        created = await this.json("/rest/api/3/issue", "POST", {
                            fields: {
                                project: { id: projectId },
                                issuetype: { id: issueTypeId },
                                summary: event.summary,
                                labels: [SAMPLE_LABEL, "asfound-event", entry.label],
                            },
                            properties: [
                                { key: "asfound-event", value: { version: 1, ...event } },
                            ],
                        });
                    }
                    catch (error) {
                        if (error instanceof JiraError &&
                            [400, 401, 403, 422, 429].includes(error.status)) {
                            entry.pending = false;
                            // During throttling, clear the authoritative intent without
                            // another Jira request that could replace the retry window.
                            await this.setEventSetup(setup, store, error.status !== 429);
                        }
                        throw error;
                    }
                    if (typeof created?.id !== "string" ||
                        !created.id.trim() ||
                        created.id === standardIssueId)
                        throw new Error("The sample event create acknowledgement is invalid and its outcome is unknown. Retry recovery after Jira search indexes it.");
                    entry.issueId = created.id;
                    entry.pending = false;
                }
                await this.setEventSetup(setup, store);
            }
            else if (!isDeepStrictEqual(standard.properties?.["asfound-event-setup"], setup)) {
                // SQL may have persisted the issue before Jira throttled the mirror.
                await this.setEventSetup(setup, store);
                standard.properties = {
                    ...standard.properties,
                    "asfound-event-setup": structuredClone(setup),
                };
            }
            const issue = await this.issue(entry.issueId);
            assertEventOwnership(issue, setup, entry);
            const linked = await this.link(issue, standardIssueId, linkTypeId);
            if (!hadIssue || linked)
                return event;
        }
    }
    async removeEvents(standardIssueId, projectId, store) {
        const stored = await store.get(standardIssueId);
        let standard;
        try {
            standard = await this.issue(standardIssueId);
        }
        catch (error) {
            if (error instanceof JiraError && error.status === 404) {
                if (stored !== undefined &&
                    storedEventSetup(stored, standardIssueId, projectId).events.some((entry) => !entry.removed && (entry.pending || entry.issueId !== undefined)))
                    throw new Error("Reset stopped: the standard is missing while sample event ownership is unresolved. The authoritative ledger has been retained.");
                return;
            }
            throw error;
        }
        if (stored === undefined) {
            if (standard.properties?.["asfound-event-setup"] !== undefined)
                throw new Error("The authoritative sample event ledger is missing. Reset cannot establish event ownership from editable Jira metadata.");
            return;
        }
        const setup = eventSetup(standard, projectId, stored);
        for (const entry of setup.events) {
            if (entry.removed)
                continue;
            if (!entry.issueId) {
                if (!entry.pending)
                    continue;
                const found = await this.findSample(projectId, entry.label);
                if (!found)
                    throw new Error("Reset stopped: a sample event create has an unknown outcome. Wait for Jira search to index it and retry.");
                assertEventOwnership(found, setup, entry);
                entry.issueId = found.id;
                entry.pending = false;
                entry.recovered = true;
                await this.setEventSetup(setup, store);
            }
            let issue;
            try {
                issue = await this.issue(entry.issueId);
            }
            catch (error) {
                if (!(error instanceof JiraError && error.status === 404))
                    throw error;
            }
            if (issue) {
                assertEventOwnership(issue, setup, entry);
                if (entry.recovered)
                    throw new Error(`Reset stopped: recovered event ownership is unconfirmed for ${issue.key}. Verify ownership and remove only a confirmed sample event manually, or repair the mapping, then retry.`);
                try {
                    await this.json(`/rest/api/3/issue/${segment(issue.id)}`, "DELETE");
                }
                catch (error) {
                    if (!(error instanceof JiraError && error.status === 404)) {
                        try {
                            await this.issue(issue.id);
                        }
                        catch (readError) {
                            if (!(readError instanceof JiraError && readError.status === 404))
                                throw readError;
                            entry.removed = true;
                        }
                        if (!entry.removed)
                            throw error;
                    }
                }
            }
            entry.removed = true;
            await this.setEventSetup(setup, store);
        }
    }
    create(projectId, issueTypeId, record, identityLabel) {
        return this.json("/rest/api/3/issue", "POST", {
            fields: {
                project: { id: projectId },
                issuetype: { id: issueTypeId },
                summary: `${record.kind === "calibration" && record.data.result === "fail" ? "Failed calibration" : record.kind[0].toUpperCase() + record.kind.slice(1)}: ${record.data.id}`,
                labels: [SAMPLE_LABEL, identityLabel],
            },
            properties: [{ key: "asfound", value: recordProperty(record) }],
        });
    }
    async caseLabUrl(projectId, labPath) {
        const project = await this.json(`/rest/api/3/project/${segment(projectId)}`);
        const origin = new URL(project.self);
        if (origin.protocol !== "https:" || origin.username || origin.password ||
            project.id !== projectId || typeof project.key !== "string" || !project.key.trim())
            throw new Error("The Jira space link could not be verified.");
        return new URL(labPath(project.key), origin.origin).href;
    }
    createCaseReview(projectId, issueTypeId, summary, description, claimLabel) {
        return this.json("/rest/api/3/issue", "POST", {
            fields: {
                project: { id: projectId },
                issuetype: { id: issueTypeId },
                summary,
                description,
                labels: ["asfound-case-review", claimLabel],
            },
        });
    }
    async findCaseReview(projectId, claimLabel) {
        if (!/^\d+$/.test(projectId) || !/^asfound-case-review-[0-9a-f-]{36}$/.test(claimLabel))
            throw new Error("The Jira review claim could not be verified.");
        const { issues } = await this.json("/rest/api/3/search/jql", "POST", {
            jql: `project = ${projectId} AND labels = "${claimLabel}"`,
            fields: ["project"],
            maxResults: 2,
        });
        if (issues.length > 1)
            throw new Error("Multiple Jira work items match this review claim.");
        return issues[0];
    }
    async link(from, to, typeId) {
        if (from.fields.issuelinks.some((link) => link.type.id === typeId && link.outwardIssue?.id === to))
            return false;
        await this.json("/rest/api/3/issueLink", "POST", {
            type: { id: typeId },
            inwardIssue: { id: from.id },
            outwardIssue: { id: to },
        });
        return true;
    }
    async setEvidence(issueId, evidence) {
        if (Buffer.byteLength(JSON.stringify(evidence), "utf8") > 32768)
            throw new Error("Calibration evidence exceeds Jira's entity-property limit.");
        await this.json(`/rest/api/3/issue/${segment(issueId)}/properties/asfound-lookback`, "PUT", { hash: evidence.hash });
    }
    async setRecord(issueId, input) {
        const record = recordProperty(parseRecord(input));
        if (Buffer.byteLength(JSON.stringify(record), "utf8") > 32768)
            throw new Error("Lab record exceeds Jira's entity-property limit.");
        await this.json(`/rest/api/3/issue/${segment(issueId)}/properties/asfound`, "PUT", record);
    }
    async probeProperty(issueId, nonce) {
        const value = { version: 1, probe: nonce };
        const receipt = { version: 1, probe: null };
        try {
            await this.json(`/rest/api/3/issue/${segment(issueId)}/properties/asfound-self-test`, "PUT", value);
            const property = await this.json(`/rest/api/3/issue/${segment(issueId)}?fields=project&properties=asfound-self-test`);
            if (!isDeepStrictEqual(property.properties?.["asfound-self-test"], value))
                throw new Error("The diagnostic property read did not match its write.");
        }
        finally {
            await this.json(`/rest/api/3/issue/${segment(issueId)}/properties/asfound-self-test`, "PUT", receipt);
            const cleared = await this.json(`/rest/api/3/issue/${segment(issueId)}?fields=project&properties=asfound-self-test`);
            if (!isDeepStrictEqual(cleared.properties?.["asfound-self-test"], receipt))
                throw new Error("The diagnostic property cleanup could not be verified.");
        }
    }
    async setContainment(issueId, value) {
        await this.json(`/rest/api/3/issue/${segment(issueId)}/properties/asfound-containment`, "PUT", value);
    }
    async reconcilePrivateProperties(issueId, projectId, verifiedIssue) {
        const issue = verifiedIssue ?? await this.issue(issueId);
        if (issue.id !== issueId || issue.fields.project.id !== projectId || !issue.fields.labels.includes(SAMPLE_LABEL))
            throw new Error("Privacy cleanup requires a verified, owned sample work item.");
        const marker = issue.properties?.["asfound-containment"];
        if (marker !== undefined) {
            const object = marker && typeof marker === "object" && !Array.isArray(marker) ? marker : {};
            const valid = object.version === 1 && object.held === true &&
                typeof object.lotId === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(object.lotId) &&
                typeof object.calibrationIssueId === "string" && /^\d{1,20}$/.test(object.calibrationIssueId) &&
                typeof object.hash === "string" && /^[a-f0-9]{64}$/.test(object.hash) &&
                typeof object.revision === "string" && /^[a-f0-9]{64}$/.test(object.revision) &&
                typeof object.generation === "string" && /^[A-Za-z0-9-]{1,128}$/.test(object.generation) &&
                typeof object.evidenceLink === "string" && /^\/browse\/[A-Za-z][A-Za-z0-9_]*-\d+$/.test(object.evidenceLink);
            const kept = valid ? Object.fromEntries(Object.entries(object).filter(([key]) => [
                "version", "held", "lotId", "calibrationIssueId", "hash", "revision", "generation", "evidenceLink",
            ].includes(key))) : { version: 1, held: true };
            if (!isDeepStrictEqual(marker, kept))
                await this.setContainment(issueId, kept);
        }
        const evidence = issue.properties?.["asfound-lookback"];
        if (evidence && typeof evidence.hash === "string" && /^[a-f0-9]{64}$/.test(evidence.hash) && !isDeepStrictEqual(evidence, { hash: evidence.hash }))
            await this.setEvidence(issueId, evidence);
        const { keys } = await this.json(`/rest/api/3/issue/${segment(issueId)}/properties`);
        const remove = keys.filter(({ key }) => /^asfound-notebook(?:-[a-f0-9]{64}-\d+)?$|^asfound-evidence-[a-f0-9]{64}(?:-\d+)?$/.test(key) ||
            (key === "asfound-lookback" && (!evidence || typeof evidence.hash !== "string" || !/^[a-f0-9]{64}$/.test(evidence.hash))));
        for (const { key } of remove.slice(0, 10)) {
            try {
                await this.json(`/rest/api/3/issue/${segment(issueId)}/properties/${segment(key)}`, "DELETE");
            }
            catch (error) {
                if (error instanceof JiraError && error.status === 404)
                    return false;
                throw error;
            }
        }
        return remove.length <= 10;
    }
    async privacyCommentPage(issueId, offset, accountId, previousId) {
        const ownAccountId = await this.appAccountId();
        const start = previousId === undefined ? offset : offset - 1;
        const page = await this.json(`/rest/api/3/issue/${segment(issueId)}/comment?startAt=${start}&maxResults=${previousId === undefined ? 10 : 11}&orderBy=created`);
        if (previousId !== undefined && page.comments[0]?.id !== previousId)
            return { accounts: [], nextOffset: 0 };
        const accounts = new Set();
        const nextOffset = start + page.comments.length;
        const lastId = page.comments.at(-1)?.id;
        if (nextOffset < page.total && (nextOffset <= offset || !lastId))
            throw new Error("Jira returned an incomplete privacy comment page.");
        const visit = (node) => {
            if (node.type === "mention" && typeof node.attrs?.id === "string") {
                if (accountId === node.attrs.id)
                    return { type: "text", text: "Former user" };
                accounts.add(node.attrs.id);
            }
            return node.content ? { ...node, content: node.content.map(visit) } : node;
        };
        for (const comment of page.comments.slice(previousId === undefined ? 0 : 1)) {
            if (comment.author?.accountId !== ownAccountId)
                continue;
            const body = visit(comment.body);
            if (accountId !== undefined && !isDeepStrictEqual(body, comment.body))
                await this.updateEvidenceComment(issueId, comment.id, body, comment.visibility);
        }
        return { accounts: [...accounts].sort(), ...(nextOffset < page.total ? { nextOffset, previousId: lastId } : {}) };
    }
    async addLabel(issueId, label) {
        await this.json(`/rest/api/3/issue/${segment(issueId)}`, "PUT", {
            update: { labels: [{ add: label }] },
        });
    }
    async markNoticeWithdrawn(issueId, evidence) {
        await this.json(`/rest/api/3/issue/${segment(issueId)}`, "PUT", {
            update: { labels: [{ add: "asfound-notice-withdrawn" }] },
            properties: [{ key: "asfound-notice-withdrawal", value: evidence }],
        });
    }
    async transitions(issueId) {
        const result = await this.json(`/rest/api/3/issue/${segment(issueId)}/transitions`);
        return result.transitions;
    }
    status(id) {
        return this.json(`/rest/api/3/status/${segment(id)}`);
    }
    async transition(issueId, transitionId) {
        await this.json(`/rest/api/3/issue/${segment(issueId)}/transitions`, "POST", { transition: { id: transitionId } });
    }
    createNotice(projectId, issueTypeId, lotId, label, text, property) {
        return this.json("/rest/api/3/issue", "POST", {
            fields: {
                project: { id: projectId },
                issuetype: { id: issueTypeId },
                summary: `Draft customer notice: ${lotId}`,
                description: commentBody(text),
                labels: [SAMPLE_LABEL, label, "asfound-draft-notice"],
            },
            properties: [{ key: "asfound-notice", value: property }],
        });
    }
    async removeSample(issueId, expected) {
        let issue;
        try {
            issue = await this.issue(issueId);
        }
        catch (error) {
            if (error instanceof JiraError && error.status === 404)
                return false;
            throw error;
        }
        const record = parseRecord(issue.properties?.asfound);
        if (!issue.fields.labels.includes(SAMPLE_LABEL) ||
            record.kind !== expected.kind ||
            record.data.id !== expected.data.id)
            throw new Error("Reset stopped: the work item no longer identifies this sample record.");
        await this.json(`/rest/api/3/issue/${segment(issueId)}`, "DELETE");
        return true;
    }
    async findComment(issueId, text, actor) {
        const accountId = await this.appAccountId();
        let startAt = 0;
        for (;;) {
            const page = await this.json(`/rest/api/3/issue/${segment(issueId)}/comment?startAt=${startAt}&maxResults=100`);
            const found = page.comments.find((c) => c.author?.accountId === accountId &&
                isDeepStrictEqual(c.body, commentBody(text, actor)));
            if (found)
                return found.id;
            startAt += page.comments.length;
            if (startAt >= page.total || page.comments.length === 0)
                return undefined;
        }
    }
    async evidenceComments(issueId) {
        const accountId = await this.appAccountId();
        const found = [];
        let startAt = 0;
        for (;;) {
            const page = await this.json(`/rest/api/3/issue/${segment(issueId)}/comment?startAt=${startAt}&maxResults=100`);
            for (const comment of page.comments)
                if (comment.author?.accountId === accountId &&
                    evidenceHash(comment.body) !== undefined)
                    found.push({
                        id: comment.id,
                        body: comment.body,
                        ...(comment.visibility === undefined
                            ? {}
                            : { visibility: comment.visibility }),
                    });
            startAt += page.comments.length;
            if (startAt >= page.total || page.comments.length === 0)
                return found.sort((a, b) => /^\d+$/.test(a.id) && /^\d+$/.test(b.id)
                    ? BigInt(a.id) < BigInt(b.id)
                        ? -1
                        : BigInt(a.id) > BigInt(b.id)
                            ? 1
                            : 0
                    : a.id.localeCompare(b.id));
        }
    }
    async updateEvidenceComment(issueId, id, body, visibility) {
        assertCommentWithinLimit(body);
        if (visibility !== undefined) {
            const audience = visibility && typeof visibility === "object"
                ? visibility
                : {};
            if ((audience.type !== "group" && audience.type !== "role") ||
                ![audience.identifier, audience.value].some((entry) => typeof entry === "string" && entry.trim()))
                throw new Error("The Jira comment audience could not be verified.");
        }
        await this.json(`/rest/api/3/issue/${segment(issueId)}/comment/${segment(id)}`, "PUT", { body, ...(visibility === undefined ? {} : { visibility }) });
    }
    async removeEvidenceComment(issueId, id) {
        try {
            await this.json(`/rest/api/3/issue/${segment(issueId)}/comment/${segment(id)}`, "DELETE");
        }
        catch (error) {
            if (!(error instanceof JiraError && error.status === 404))
                throw error;
        }
    }
    async evidenceComment(issueId, commentId) {
        const comment = await this.json(`/rest/api/3/issue/${segment(issueId)}/comment/${segment(commentId)}`);
        return comment.id === commentId ? comment.body : undefined;
    }
    async evidenceReceipts(issueId) {
        const { keys } = await this.json(`/rest/api/3/issue/${segment(issueId)}/properties`);
        return [...new Set(keys.flatMap(({ key }) => {
                const receipt = /^asfound-evidence-([a-f0-9]{64})$/.exec(key)?.[1];
                return receipt ? [receipt] : [];
            }))].sort();
    }
    async evidenceHandoff(issueId, receipt, projectId, controller) {
        const read = async (keys) => {
            controller?.signal.throwIfAborted();
            const issue = await this.json(`/rest/api/3/issue/${segment(issueId)}?fields=project&properties=${keys.map(segment).join(",")}`).catch((error) => {
                if (error instanceof JiraError && error.status === 429)
                    controller?.abort(error);
                throw error;
            });
            if (projectId !== undefined &&
                (issue.id !== issueId || issue.fields.project.id !== projectId))
                return undefined;
            return issue.properties;
        };
        const key = handoffProperty(receipt);
        const value = (await read([key]))?.[key];
        if (value === undefined)
            return undefined;
        const count = handoffChunkCount(receipt, value);
        if (count === undefined)
            return parseHandoff(value);
        const keys = Array.from({ length: count }, (_, i) => handoffChunkProperty(receipt, i));
        const parts = await read(keys);
        return assembleHandoff(receipt, keys.map((name) => {
            const part = parts?.[name];
            if (part === undefined)
                throw new Error("An evidence chunk is missing from Jira.");
            return part;
        }));
    }
    async postEvidenceBody(issueId, body) {
        assertCommentWithinLimit(body);
        const result = await this.json(`/rest/api/3/issue/${segment(issueId)}/comment`, "POST", { body });
        return result.id;
    }
    async comment(issueId, text, actor) {
        const result = await this.json(`/rest/api/3/issue/${segment(issueId)}/comment`, "POST", {
            body: commentBody(text, actor),
        });
        return result.id;
    }
}
export function commentBody(text, actor) {
    const body = {
        type: "doc",
        version: 1,
        content: [
            ...text.split("\n").map((line) => ({
                type: "paragraph",
                content: [{ type: "text", text: line || " " }],
            })),
            ...(actor
                ? [
                    {
                        type: "paragraph",
                        content: [
                            { type: "text", text: "Action by " },
                            { type: "mention", attrs: { id: actor, text: "Jira user" } },
                        ],
                    },
                ]
                : []),
        ],
    };
    assertValidEvidenceBody(body);
    return body;
}
//# sourceMappingURL=jira.js.map
