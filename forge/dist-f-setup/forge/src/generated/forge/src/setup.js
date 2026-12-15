import { randomUUID } from "node:crypto";
import { SAMPLES } from "../../shared/sample-lab.js";
import { JiraError, SAMPLE_LABEL } from "./jira.js";
import { EvidenceUnavailable } from "./read-auth.js";
import { parseRecord } from "./records.js";
import { referenceAgreement, } from "./reference-check.js";
import { sampleOf, sampleRecords } from "./service.js";
class SetupError extends Error {
}
const identity = (record) => `${record.kind}:${record.data.id}`;
export function configuredSample(choice, records) {
    return choice && Object.hasOwn(SAMPLES, choice)
        ? SAMPLES[choice]
        : sampleOf(records);
}
export function sampleInputsReady(sample, records, measurements, checks) {
    const expected = sample.lab();
    return (sampleRecords(sample).every((record) => records.some((entry) => entry.ready && identity(entry.record) === identity(record))) &&
        expected.measurements.every((row) => measurements.some((stored) => stored.id === row.id)) &&
        (expected.checks ?? []).every((row) => checks.some((stored) => stored.id === row.id)));
}
const checkNames = [
    "App permissions",
    "Software space",
    "Issue links",
    "Property write",
    "SQL storage",
];
const optionalPermissions = [
    ["ADD_COMMENTS", "Add comments", "Summary comments"],
    ["TRANSITION_ISSUES", "Transition work items", "Workflow transitions"],
];
const OPTIONAL_PROBE_TIMEOUT_MS = 2500;
async function probe(timeoutMs, fallback, operation) {
    let timeout;
    try {
        return await Promise.race([
            operation().catch(() => fallback),
            new Promise((resolve) => {
                timeout = setTimeout(() => resolve(fallback), timeoutMs);
            }),
        ]);
    }
    finally {
        clearTimeout(timeout);
    }
}
export class SetupSelfTest {
    db;
    jira;
    inspectGate;
    agreement;
    readProtection;
    constructor(db, jira, inspectGate, agreement = referenceAgreement, readProtection) {
        this.db = db;
        this.jira = jira;
        this.inspectGate = inspectGate;
        this.agreement = agreement;
        this.readProtection = readProtection;
    }
    /** Recomputes the fictional reference workbook; needs no site access. */
    reference() {
        const name = "Reference arithmetic";
        try {
            const { matched, total, mismatches } = this.agreement();
            const ok = total > 0 && matched === total && mismatches.length === 0;
            return {
                name,
                ok,
                message: ok
                    ? `${matched} of ${total} reference rows match. This build's engine recomputed the fictional mass-v3 sample and reproduced every row of the frozen reference workbook in docs/validation: scope, saved Step verdict, Step-corrected value and Bounded range.`
                    : `${matched} of ${total} reference rows match. Rows that differ: ${mismatches.slice(0, 5).join(", ")}${mismatches.length > 5 ? ` and ${mismatches.length - 5} more` : ""}. Do not rely on this build's verdicts; reinstall the released version and run Self-test again.`,
            };
        }
        catch {
            return {
                name,
                ok: false,
                message: "The reference workbook could not be recomputed. Do not rely on this build's verdicts; reinstall the released version and run Self-test again.",
            };
        }
    }
    async run(site, verifyMappings) {
        const reference = this.reference();
        let sampleReady = false;
        const checks = checkNames.map((name) => ({
            name,
            ok: false,
            message: "Save the software space settings, then run the self-test again.",
        }));
        const permissionChecks = optionalPermissions.map(([, , name]) => ({
            name, ok: false, checked: false,
            message: "This optional permission could not be checked. Run Self-test again to retry.",
        }));
        const optional = [
            {
                name: "Workflow protection",
                ok: false,
                checked: false,
                message: "Workflow protection could not be checked. Run Self-test after addressing the core setup checks to inspect release transitions and any recorded Jira refusal.",
            },
            {
                name: "Teamwork Graph",
                ok: false,
                checked: false,
                message: "Graph access is not checked here. Availability depends on user consent and authorized graph access. Directly linked Jira evidence remains available.",
            },
            {
                name: "MCP",
                ok: false,
                checked: false,
                message: "MCP exposure is not checked here. A site administrator can enable the app's tools in Connected apps. Panel and Lab remain available.",
            },
            {
                name: "Rovo agent",
                ok: false,
                checked: false,
                message: "Rovo access is not checked here. The investigation opens in Lab with Jira access.",
            },
        ];
        const result = () => ({
            ok: reference.ok && checks.every((check) => check.ok),
            sampleReady,
            checks,
            reference,
            optional: [...optional, ...permissionChecks],
        });
        const set = (name, ok, message) => {
            Object.assign(checks.find((check) => check.name === name), {
                ok,
                message,
            });
        };
        const check = async (name, fallback, operation) => {
            try {
                set(name, true, await operation());
            }
            catch (error) {
                set(name, false, error instanceof SetupError
                    ? error.message
                    : error instanceof JiraError && [401, 403].includes(error.status)
                        ? `Jira returned ${error.status}. Ask a Jira administrator to upgrade this app installation and re-consent to its requested permissions, then grant the app role access to the configured software space and retry.`
                        : fallback);
            }
        };
        await check("SQL storage", "Forge SQL write, read or cleanup failed. Ask the installer to check that this environment's SQL database is provisioned and its schema migrations succeeded, then retry.", async () => {
            await this.db.probeStorage(site);
            return "Forge SQL wrote and read an isolated diagnostic row, then verified its removal.";
        });
        const owner = randomUUID();
        let locked = false;
        let settings;
        let gateCheck;
        let permissionsCheck;
        try {
            locked = await this.db.acquireLease(site, "sample", owner, 300);
            if (!locked) {
                for (const name of checkNames.filter((name) => name !== "SQL storage"))
                    set(name, false, "Another lab operation is running. Wait for it to finish, then run the self-test again.");
                return result();
            }
            try {
                settings = await this.db.getSettings(site);
                if (await this.db.isResetting(site)) {
                    for (const name of checkNames.filter((name) => name !== "SQL storage"))
                        set(name, false, "Finish Reset sample lab, create the sample again, then run the self-test.");
                    return result();
                }
            }
            catch {
                set("SQL storage", false, "Forge SQL could not read the lab settings. Ask the installer to verify this environment's SQL database and migrations, then retry.");
                for (const name of checkNames.filter((name) => name !== "SQL storage"))
                    set(name, false, "This check needs the saved settings from Forge SQL. Resolve the SQL storage failure, then run the self-test again.");
                return result();
            }
            if (!settings)
                return result();
            const configured = settings;
            let storedMappings;
            const readStoredMappings = () => (storedMappings ??= this.db.listRecords(site));
            if (verifyMappings)
                await verifyMappings(configured, await readStoredMappings());
            const inspectGate = this.inspectGate;
            if (inspectGate) {
                // Inspection and receipt reads overlap the core diagnostics so Jira and
                // SQL latency do not spend the tail of the Forge invocation on coverage.
                const deadline = Date.now() + OPTIONAL_PROBE_TIMEOUT_MS;
                const unchecked = optional[0];
                gateCheck = probe(OPTIONAL_PROBE_TIMEOUT_MS, unchecked, async () => {
                    const [inspected, records] = await Promise.all([
                        inspectGate(configured),
                        readStoredMappings(),
                    ]);
                    if (Date.now() >= deadline)
                        return unchecked;
                    const receipt = inspected.installed && inspected.coverage && this.readProtection
                        ? await this.readProtection(site, configured, records)
                        : undefined;
                    const verified = receipt && inspected.coverage?.id === receipt.coverageId &&
                        inspected.coverage.transitions.some(({ id }) => id === receipt.transitionId);
                    return {
                        name: "Workflow protection",
                        ok: Boolean(verified),
                        checked: true,
                        message: receipt && verified
                            ? `Workflow protection verified in Jira on ${receipt.checkedAt}. The validator refused "${receipt.transition}" (Jira transition ID ${receipt.transitionId}) and the fictional lot stayed "${receipt.status}". Validator coverage inspected separately on all ${inspected.transitionCount} configured release transitions.`
                            : `Workflow protection is unverified. ${inspected.message}`,
                    };
                });
            }
            await check("App permissions", "The app could not check its software-space capabilities. Restore Jira API access and run the self-test again.", async () => {
                const permissions = [
                    ["BROWSE_PROJECTS", "Browse spaces"],
                    ["CREATE_ISSUES", "Create work items"],
                    ["EDIT_ISSUES", "Edit work items"],
                    ["LINK_ISSUES", "Link work items"],
                ];
                for (let offset = 0; offset < permissions.length; offset += 3) {
                    const batch = permissions.slice(offset, offset + 3);
                    const results = await Promise.allSettled(batch.map(async ([permission, label]) => {
                        try {
                            await this.jira.requirePermission(configured.projectId, permission);
                        }
                        catch (error) {
                            if (error instanceof JiraError)
                                throw error;
                            throw new SetupError(`Grant the app role ${label} permission in the configured software space, then retry.`);
                        }
                    }));
                    const failed = results.find((result) => result.status === "rejected");
                    if (failed)
                        throw failed.reason;
                }
                return "The app can browse, create, edit and link in this software space. These capability probes do not inspect OAuth grants.";
            });
            permissionsCheck = Promise.all(optionalPermissions.map(([permission, label, name], index) => probe(OPTIONAL_PROBE_TIMEOUT_MS, permissionChecks[index], async () => {
                try {
                    await this.jira.requirePermission(configured.projectId, permission);
                    return { name, ok: true, checked: true, message: `The app has ${label} permission in the software space.` };
                }
                catch (error) {
                    const denied = error instanceof JiraError
                        ? [401, 403].includes(error.status)
                        : error instanceof Error && error.message === `${label} permission is required.`;
                    if (!denied)
                        return permissionChecks[index];
                    return { name, ok: false, checked: true, message: `Grant the app role ${label} permission to use this optional feature, then run Self-test again.` };
                }
            })));
            await check("Software space", "The configured space or its work-item types could not be read. Restore app access, choose a software space and save its existing work-item type.", async () => {
                const project = await this.jira.project(configured.projectId);
                if (project.id !== configured.projectId ||
                    project.projectTypeKey !== "software")
                    throw new SetupError("Choose a Jira software space and save settings.");
                if (!project.issueTypes?.some((type) => type.id === configured.issueTypeId && !type.subtask))
                    throw new SetupError("Choose an existing non-subtask work-item type in the selected software space and save settings.");
                return "The configured space is software and its existing work-item type is available.";
            });
            let mappings;
            const readMappings = () => (mappings ??= Promise.all([
                readStoredMappings(), this.db.getSampleChoice(site),
            ]).then(([records, choice]) => {
                const sample = configuredSample(choice, records);
                const expected = sampleRecords(sample);
                if (records.some((entry) => !entry.ready ||
                    !expected.some((record) => identity(record) === identity(entry.record))) ||
                    expected.some((record) => !records.some((entry) => identity(entry.record) === identity(record))))
                    throw new SetupError("Finish Create sample lab before testing links or property writes. Repair any unexpected sample mapping before retrying.");
                return { records, sample };
            }));
            const issues = new Map();
            const readIssue = (entry, fresh = false) => {
                if (!entry.issueId)
                    throw new SetupError("A sample record has no Jira work item. Finish Create sample lab or repair its mapping, then retry.");
                if (fresh || !issues.has(entry.issueId))
                    issues.set(entry.issueId, this.jira.issue(entry.issueId).then((issue) => {
                        let record;
                        try {
                            record = parseRecord(issue.properties?.asfound);
                        }
                        catch {
                            throw new SetupError("A sample work item's asfound property is invalid. Repair the sample mapping and property before retrying.");
                        }
                        if (issue.id !== entry.issueId ||
                            issue.fields.project.id !== configured.projectId ||
                            !issue.fields.labels.includes(SAMPLE_LABEL) ||
                            identity(record) !== identity(entry.record))
                            throw new SetupError("A mapped sample work item's space, label or record identity changed. Repair its mapping before testing; no diagnostic property was written to that item.");
                        return issue;
                    }));
                return issues.get(entry.issueId);
            };
            await check("Issue links", "Sample links could not be read. Restore app Browse spaces access and repair the configured link type and sample mappings, then retry.", async () => {
                if (!(await this.jira.linkTypes()).some((type) => type.id === configured.linkTypeId))
                    throw new SetupError("Choose an existing work-item link type and save settings, then recreate or repair the sample links.");
                const { records } = await readMappings();
                const mirrored = records.filter((entry) => entry.issueId);
                // Settle all reads in each batch before checking links or releasing the lease.
                for (let offset = 0; offset < mirrored.length; offset += 4)
                    await Promise.allSettled(mirrored.slice(offset, offset + 4).map((entry) => readIssue(entry)));
                for (const entry of records) {
                    const issue = entry.issueId ? await readIssue(entry) : undefined;
                    if (!issue &&
                        (configured.recordsMode === "jira" ||
                            entry.record.kind === "lot" ||
                            (entry.record.kind === "calibration" &&
                                entry.record.data.result === "fail")))
                        throw new SetupError("A sample record has no Jira work item. Finish Create sample lab or repair its mapping, then retry.");
                    const record = configured.recordsMode === "jira"
                        ? parseRecord(issue.properties?.asfound)
                        : entry.record;
                    const targets = record.kind === "calibration"
                        ? [
                            record.data.instrumentId,
                            ...(record.data.standardId ? [record.data.standardId] : []),
                        ]
                        : record.kind === "lot"
                            ? record.data.instrumentIds
                            : [];
                    for (const target of targets) {
                        const parent = records.find((item) => item.record.kind === "instrument" &&
                            item.record.data.id === target);
                        if (!parent ||
                            (configured.recordsMode === "jira" &&
                                !issue.fields.issuelinks.some((link) => link.type.id === configured.linkTypeId &&
                                    link.outwardIssue?.id === parent.issueId)))
                            throw new SetupError(`Repair the configured outward link from ${record.data.id} to instrument ${target}, then retry. In Forge-storage mode, repair the stored instrument reference.`);
                    }
                }
                return configured.recordsMode === "jira"
                    ? "The sample's actual outward calibration and lot links reach their mapped instruments using the configured link type."
                    : "Forge-storage mode: all stored calibration and lot references reach ready instruments; mirrored Jira item identities are valid. Instrument graph links are stored in SQL rather than mirrored to Jira.";
            });
            await check("Property write", "Diagnostic property write, read or cleanup failed. Restore app Edit work items access, then rerun the self-test to clear the asfound-self-test challenge on the sample failure item. The authoritative asfound record was not changed.", async () => {
                if (!checks.find((entry) => entry.name === "Software space").ok)
                    throw new SetupError("Fix the Software space check before testing property writes. No diagnostic property was written.");
                const { records, sample } = await readMappings();
                const failure = records.find((entry) => entry.record.kind === "calibration" &&
                    entry.record.data.id === sample.failureId);
                if (!(await this.db.acquireLease(site, "sample", owner, 300)))
                    throw new SetupError("The lab operation lock expired. Wait for the current operation to finish, then run the self-test again.");
                const issue = await readIssue(failure, true);
                await this.jira.probeProperty(issue.id, owner);
                return "A separate diagnostic property was written, read back and cleared to a data-free receipt on the verified sample failure item. The authoritative record was not changed.";
            });
            if (checks.every((entry) => entry.ok)) {
                try {
                    const [{ records, sample }, creating, measurements, acceptedChecks] = await Promise.all([
                        readMappings(),
                        this.db.isSampleCreating(site),
                        this.db.listMeasurements(site),
                        this.db.listChecks(site),
                    ]);
                    sampleReady = !creating && sampleInputsReady(sample, records, measurements, acceptedChecks);
                }
                catch {
                    set("SQL storage", false, "Forge SQL could not read the sample's creation state, measurements or checks. Restore SQL access, then run the self-test again.");
                }
            }
        }
        catch (error) {
            if (error instanceof EvidenceUnavailable || (error instanceof JiraError && error.status === 429))
                throw error;
            set("SQL storage", false, "Forge SQL could not acquire the setup lock. Ask the installer to verify SQL provisioning and schema migrations, then retry.");
            for (const name of checkNames.filter((name) => name !== "SQL storage"))
                set(name, false, "This check needs the lab operation lock. Resolve the SQL storage failure, then run the self-test again.");
        }
        finally {
            if (gateCheck)
                optional[0] = await gateCheck;
            if (permissionsCheck)
                permissionChecks.splice(0, permissionChecks.length, ...await permissionsCheck);
            if (locked) {
                try {
                    await this.db.releaseLease(site, "sample", owner);
                }
                catch {
                    set("SQL storage", false, "The setup lock could not be removed from Forge SQL. Restore SQL access, wait five minutes for the lock to expire, then retry.");
                }
            }
        }
        return result();
    }
}
//# sourceMappingURL=setup.js.map
