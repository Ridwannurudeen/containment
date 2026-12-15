import { JiraError } from "./jira.js";
export class EvidenceUnavailable extends Error {
    constructor(cause) {
        super("The requested evidence is unavailable.", { cause });
    }
}
export function evidenceError(error) {
    return error instanceof JiraError && error.status !== 429
        ? new EvidenceUnavailable()
        : error;
}
export async function requireEvidenceBrowse(user, projectId) {
    try {
        await user.requirePermission(projectId, "BROWSE_PROJECTS");
    }
    catch (error) {
        if (error instanceof JiraError && error.status === 429)
            throw error;
        throw new EvidenceUnavailable();
    }
}
export async function readEvidenceIssue(user, projectId, id) {
    try {
        const issue = await user.issue(id);
        if (issue.id === id && issue.fields.project.id === projectId)
            return issue;
    }
    catch (error) {
        if (error instanceof JiraError && error.status === 429)
            throw error;
        throw new EvidenceUnavailable(error);
    }
    throw new EvidenceUnavailable();
}
export async function verifyOnsetSources(lab, readIssue) {
    const ids = [...new Set(lab.calibrations.flatMap(({ savedOnset }) => savedOnset ? [savedOnset.issueId] : []))];
    const concurrency = 5;
    for (let offset = 0; offset < ids.length; offset += concurrency)
        await Promise.all(ids.slice(offset, offset + concurrency).map(readIssue));
}
export function trustedSite(context, runtime) {
    const trusted = context !== null && typeof context === "object"
        ? context
        : {};
    const supplied = trusted.cloudId;
    const installationSite = typeof trusted.installContext === "string"
        ? /^ari:cloud:jira::site\/([A-Za-z0-9-]+)$/.exec(trusted.installContext)?.[1]
        : undefined;
    const installed = [
        ...new Set(runtime.installation?.contexts.flatMap((entry) => entry.cloudId ? [entry.cloudId] : []) ?? []),
    ];
    const site = typeof supplied === "string"
        ? supplied
        : (installationSite ??
            (installed.length === 1 ? installed[0] : undefined));
    if (!site ||
        !/^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/.test(site) ||
        (installationSite && installationSite !== site) ||
        (installed.length > 0 && !installed.includes(site)))
        throw new Error("The Jira installation context could not be verified. Reload the page and retry.");
    return site;
}
export async function authorizeLabRead(database, user, site, settings, issueId, calibration = false, resetItemRetired) {
    const issues = new Map();
    const read = async (id) => {
        const issue = await readEvidenceIssue(user, settings.projectId, id);
        issues.set(id, issue);
        return issue;
    };
    await requireEvidenceBrowse(user, settings.projectId);
    if (issueId)
        await read(issueId);
    const mappedRecords = await database.listRecords(site);
    if (issueId &&
        !mappedRecords.some((entry) => entry.issueId === issueId &&
            (!calibration || entry.record.kind === "calibration")))
        throw new EvidenceUnavailable();
    await Promise.all([
        ...new Set(mappedRecords.flatMap((entry) => (entry.issueId ? [entry.issueId] : []))),
    ]
        .filter((id) => id !== issueId)
        .map(async (id) => {
        try {
            await read(id);
        }
        catch (error) {
            if (!(error instanceof EvidenceUnavailable) ||
                !(error.cause instanceof JiraError) ||
                error.cause.status !== 404 ||
                !(await resetItemRetired?.(id)))
                throw error;
        }
    }));
    const records = resetItemRetired
        ? mappedRecords.filter((entry) => !entry.issueId || issues.has(entry.issueId))
        : mappedRecords;
    const verifyRecords = async (value) => {
        await Promise.all([...new Set(value.flatMap((entry) => entry.issueId ? [entry.issueId] : []))]
            .filter((id) => !issues.has(id))
            .map(read));
    };
    return {
        records,
        mappedRecords,
        issues,
        readIssue: read,
        verifyRecords,
        async verifySnapshot(value) {
            if (value.settings.projectId !== settings.projectId)
                throw new EvidenceUnavailable();
            await verifyRecords(value.records);
            await verifyOnsetSources(value.lab, read);
        },
    };
}
//# sourceMappingURL=read-auth.js.map
