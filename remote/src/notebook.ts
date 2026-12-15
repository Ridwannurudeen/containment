import { createHash } from "node:crypto";
import { Jira, JiraError, type JiraIssue } from "../../forge/src/jira.ts";
import {
  MAX_NOTEBOOK_CHUNKS,
  onsetDigest,
  type NotebookSavedOnsets,
} from "../../forge/src/notebook.ts";
import {
  parseCheck,
  parseMeasurement,
  parseRecord,
  parseSettings,
  type LabRecord,
  type OnsetCalibration,
  type SiteSettings,
} from "../../forge/src/records.ts";
import {
  canonical,
  validateCalibrations,
  type Lab,
} from "../../shared/engine.ts";

export interface Notebook {
  lab: Lab;
  settings: SiteSettings;
  revision: string;
  instrumentIssueIds?: Record<string, string>;
  issueId?: string;
  calibration?: Extract<LabRecord, { kind: "calibration" }> & {
    data: OnsetCalibration;
  };
  statuses?: {
    kind: "instrument" | "calibration";
    id: string;
    status: string;
  }[];
}

export type NotebookLoader = (
  fetchImpl: typeof fetch,
  apiBaseUrl: string,
  token: string,
  issueKey?: string,
  verifyRevision?: (projectId: string, revision: string) => void,
  projectId?: string,
  anchorFor?: (projectId: string) => string | null,
  onsetsFor?: (projectId: string, revision: string) => NotebookSavedOnsets,
) => Promise<Notebook | undefined>;

/** One refusal for a missing, hidden or forbidden source, so it never says which. */
export class NotebookAccessError extends Error {
  constructor() {
    super(
      "No Jira lab notebook is available to you for this task. Ask a Jira administrator to confirm your access to the lab project and that its setup has finished.",
    );
  }
}

const denied = (status: number) => [401, 403, 404].includes(status);

const UNAUTHENTICATED =
  "The notebook revision has not been authenticated by Forge. Save the lab settings or finish Create sample lab and retry.";

function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid notebook export object.");
  return input as Record<string, unknown>;
}

export const readNotebook: NotebookLoader = async (
  fetchImpl,
  apiBaseUrl,
  token,
  issueKey,
  verifyRevision,
  projectId,
  anchorFor,
  onsetsFor,
) => {
  if (projectId !== undefined && !/^\d+$/.test(projectId))
    throw new Error("Invalid measurement task software space.");
  async function json(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<unknown> {
    const response = await fetchImpl(
      `${apiBaseUrl.replace(/\/$/, "")}${path}`,
      {
        method,
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    if (denied(response.status)) throw new NotebookAccessError();
    if (!response.ok)
      throw new Error(
        `Jira notebook read returned HTTP ${response.status}. Check the app permissions and finish sample setup.`,
      );
    return response.json();
  }
  const client = new Jira(async (path, options) =>
    fetchImpl(`${apiBaseUrl.replace(/\/$/, "")}${path}`, {
      ...options,
      headers: { ...options.headers, Authorization: `Bearer ${token}` },
    }),
  );
  const jira = {
    issue: async (id: string): Promise<JiraIssue> => {
      try {
        return await client.issue(id);
      } catch (error) {
        if (error instanceof JiraError && denied(error.status))
          throw new NotebookAccessError();
        throw error;
      }
    },
  };
  let issue: JiraIssue;
  let anchorId: string | undefined;
  if (!issueKey && projectId && anchorFor) {
    anchorId = anchorFor(projectId) ?? undefined;
    if (!anchorId) throw new Error(UNAUTHENTICATED);
    try {
      issue = await jira.issue(anchorId);
    } catch (error) {
      if (error instanceof NotebookAccessError) throw error;
      throw new Error(
        "The pinned notebook anchor cannot be read. Save the lab settings or finish Create sample lab and retry.",
      );
    }
    if (issue.fields.project.id !== projectId)
      throw new Error("The pinned notebook anchor is in a different space.");
  } else if (issueKey) {
    issue = await jira.issue(issueKey);
  } else {
    const result = object(
      await json("/rest/api/3/search/jql", "POST", {
        jql: `${projectId ? `project = ${Number(projectId)} AND ` : ""}labels = "asfound-sample-v1"`,
        fields: ["project", "status", "labels", "issuelinks"],
        properties: ["asfound"],
        maxResults: 100,
      }),
    );
    if (result.isLast === false || result.nextPageToken)
      throw new Error(
        "More than one notebook may be present. Start from its Calibration work item.",
      );
    if (!Array.isArray(result.issues))
      throw new Error("Invalid Jira notebook search response.");
    const candidates = (result.issues as JiraIssue[]).filter((entry) => {
      const property = entry.properties?.asfound;
      if (!property) return false;
      const record = parseRecord(property);
      return (
        record.kind === "calibration" &&
        (projectId
          ? entry.fields.project.id === projectId
          : record.data.result === "fail")
      );
    });
    if (
      new Set(candidates.map((entry) => entry.fields.project.id)).size !== 1 ||
      !candidates[0]
    )
      throw new Error(
        "Start from the failed Calibration work item to select one configured software space.",
      );
    issue = candidates[0];
  }
  if (anchorFor && anchorId === undefined) {
    anchorId = anchorFor(issue.fields.project.id) ?? undefined;
    if (!anchorId) throw new Error(UNAUTHENTICATED);
    if (anchorId !== issue.id) {
      let pinned: JiraIssue;
      try {
        pinned = await jira.issue(anchorId);
      } catch (error) {
        if (error instanceof NotebookAccessError) throw error;
        throw new Error(
          "The pinned notebook anchor cannot be read. Save the lab settings or finish Create sample lab and retry.",
        );
      }
      if (pinned.fields.project.id !== issue.fields.project.id)
        throw new Error("The pinned notebook anchor is in a different space.");
    }
  }
  const indexIssueId = anchorId ?? issue.id;
  const property = async (key: string) =>
    object(
      await json(
        `/rest/api/3/issue/${encodeURIComponent(indexIssueId)}/properties/${encodeURIComponent(key)}`,
      ),
    ).value;
  const index = object(await property("asfound-notebook"));
  if (
    (index.version !== 1 && index.version !== 2) ||
    index.ready !== true ||
    typeof index.revision !== "string" ||
    !/^[a-f0-9]{64}$/.test(index.revision) ||
    !Array.isArray(index.chunks) ||
    index.chunks.length === 0 ||
    index.chunks.length > MAX_NOTEBOOK_CHUNKS
  )
    throw new Error(
      "The Forge notebook export is unavailable. Finish Create sample lab or retry after setup/reset completes.",
    );
  verifyRevision?.(issue.fields.project.id, index.revision);
  const chunks: string[] = [];
  for (const [position, key] of index.chunks.entries()) {
    if (key !== `asfound-notebook-${index.revision}-${position}`)
      throw new Error("Invalid notebook chunk key.");
    const chunk = object(await property(key));
    if (
      chunk.version !== 1 ||
      chunk.revision !== index.revision ||
      chunk.index !== position ||
      typeof chunk.data !== "string" ||
      Buffer.byteLength(JSON.stringify(chunk)) > 32768
    )
      throw new Error(
        "Incomplete notebook export. Retry after Forge finishes saving.",
      );
    chunks.push(chunk.data);
  }
  const serialized = chunks.join("");
  if (createHash("sha256").update(serialized).digest("hex") !== index.revision)
    throw new Error(
      "Notebook export hash mismatch. Retry after Forge finishes saving.",
    );
  const payload = object(JSON.parse(serialized));
  const settings = parseSettings(payload.settings);
  if (settings.projectId !== issue.fields.project.id)
    throw new Error("Notebook belongs to a different software space.");
  if (
    !Array.isArray(payload.records) ||
    !Array.isArray(payload.measurements) ||
    !Array.isArray(payload.checks)
  )
    throw new Error("Incomplete notebook records.");
  const items = await Promise.all(
    payload.records.map(async (input) => {
      const entry = object(input);
      if (entry.ready !== true)
        throw new Error("Finish creating the notebook before running.");
      const mapped = parseRecord(entry.record);
      let current: JiraIssue | undefined;
      if (settings.recordsMode === "jira" || entry.issueId) {
        if (typeof entry.issueId !== "string" || !/^\d+$/.test(entry.issueId))
          throw new Error("Missing notebook issue mapping.");
        current = await jira.issue(entry.issueId);
        if (current.fields.project.id !== settings.projectId)
          throw new Error("A notebook work item moved to another space.");
      }
      const record =
        settings.recordsMode === "jira"
          ? parseRecord(current?.properties?.asfound)
          : mapped;
      if (record.kind !== mapped.kind || record.data.id !== mapped.data.id)
        throw new Error(
          "Notebook record identity changed. Repair its mapping.",
        );
      return { record, issue: current };
    }),
  );
  if (anchorId !== undefined) {
    const lowest = items
      .flatMap(({ record, issue: current }) =>
        record.kind === "calibration" && current ? [current.id] : [],
      )
      .sort((a, b) =>
        BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0,
      )[0];
    if (lowest !== anchorId)
      throw new Error(
        "The pinned notebook anchor is not the lowest-id Calibration work item. Save the lab settings and retry.",
      );
  }
  const identities = items.map(
    ({ record }) => `${record.kind}:${record.data.id}`,
  );
  if (new Set(identities).size !== identities.length)
    throw new Error("Duplicate notebook record identity.");
  const savedOnsets = onsetsFor?.(settings.projectId, index.revision) ?? [];
  if (index.version === 1 && savedOnsets.length)
    throw new Error(
      "A version-two notebook export is required for the saved onset. Retry after Forge finishes publishing.",
    );
  if (index.version === 2) {
    const invalid = "Invalid saved onset in the notebook export.";
    if (!Array.isArray(payload.savedOnsets) || !payload.savedOnsets.length)
      throw new Error(invalid);
    const approved = new Map(
      savedOnsets.map(
        ({ calibrationId, onset }) => [calibrationId, onset],
      ),
    );
    const calibrations = new Map(
      items.flatMap((item) =>
        item.record.kind === "calibration"
          ? [[item.record.data.id, item] as const]
          : [],
      ),
    );
    const seen = new Set<string>();
    for (const input of payload.savedOnsets) {
      const { calibrationId, digest } = object(input);
      const item =
        typeof calibrationId === "string"
          ? calibrations.get(calibrationId)
          : undefined;
      if (
        typeof calibrationId !== "string" ||
        !item?.issue ||
        item.record.kind !== "calibration" ||
        seen.has(calibrationId) ||
        typeof digest !== "string" ||
        !/^[a-f0-9]{64}$/.test(digest)
      )
        throw new Error(invalid);
      seen.add(calibrationId);
      if (
        item.record.data.result !== "fail" &&
        item.issue.fields.status.name.toLowerCase() !== "failed"
      )
        continue;
      const savedOnset = approved.get(calibrationId);
      if (!savedOnset || onsetDigest(savedOnset) !== digest)
        throw new Error(invalid);
      const source = await jira.issue(savedOnset.issueId);
      if (
        source.id !== savedOnset.issueId ||
        source.fields.project.id !== settings.projectId
      )
        throw new NotebookAccessError();
      const data: OnsetCalibration = { ...item.record.data, savedOnset };
      item.record = { ...item.record, data };
    }
  } else if (payload.savedOnsets !== undefined) {
    throw new Error("Invalid saved onset in the notebook export.");
  }
  if (settings.recordsMode === "jira")
    for (const item of items) {
      const targets =
        item.record.kind === "calibration"
          ? [
              item.record.data.instrumentId,
              ...(item.record.data.standardId
                ? [item.record.data.standardId]
                : []),
            ]
          : item.record.kind === "lot"
            ? item.record.data.instrumentIds
            : [];
      for (const target of targets) {
        const parent = items.find(
          ({ record }) =>
            record.kind === "instrument" && record.data.id === target,
        );
        if (
          !parent?.issue ||
          !item.issue?.fields.issuelinks.some(
            (link) =>
              link.type.id === settings.linkTypeId &&
              link.outwardIssue?.id === parent.issue!.id,
          )
        )
          throw new Error(
            `Missing issue link from ${item.record.data.id} to instrument ${target}.`,
          );
      }
    }
  const lab: Lab = {
    instruments: items.flatMap(({ record }) =>
      record.kind === "instrument" ? [record.data] : [],
    ),
    calibrations: items.flatMap(({ record }) =>
      record.kind === "calibration" ? [record.data] : [],
    ),
    measurements: payload.measurements.map(parseMeasurement),
    checks: payload.checks.map(parseCheck),
  };
  for (const row of lab.measurements) {
    const lot = items.find(
      ({ record }) => record.kind === "lot" && record.data.id === row.lot,
    )?.record;
    const spec =
      lot?.kind === "lot"
        ? lot.data.specifications.find(
            (value) => value.instrumentId === row.instrumentId,
          )
        : undefined;
    if (
      !spec ||
      spec.lower !== row.lower ||
      spec.upper !== row.upper ||
      spec.U !== row.U ||
      spec.k !== (row.k ?? 2) ||
      canonical(spec.decisionRule) !== canonical(row.decisionRule)
    )
      throw new Error(
        `Lot ${row.lot} conflicts with recorded release evidence.`,
      );
    if (lot?.kind === "lot") {
      row.customer = lot.data.customer;
      row.shipped = lot.data.shipped;
    }
  }
  validateCalibrations(lab);
  const byId = (a: { id: string }, b: { id: string }) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  const byTime = (
    a: { at: string; id: string },
    b: { at: string; id: string },
  ) => (a.at < b.at ? -1 : a.at > b.at ? 1 : byId(a, b));
  lab.instruments.sort(byId);
  lab.calibrations.sort(byTime);
  lab.measurements.sort(byTime);
  lab.checks?.sort(byTime);
  const selectedItem = items.find((entry) => entry.issue?.id === issue.id);
  const selected = selectedItem?.record;
  if (issueKey && (!selected || selected.kind !== "calibration"))
    throw new Error("This work item is not a mapped Calibration.");
  if (
    issueKey &&
    selected?.kind === "calibration" &&
    selected.data.result !== "fail" &&
    selectedItem?.issue?.fields.status.name.toLowerCase() !== "failed"
  )
    throw new Error(
      "The current Calibration is not failed. No look-back was run.",
    );
  const latest = object(await property("asfound-notebook"));
  if (canonical(latest) !== canonical(index))
    throw new Error("Notebook changed while loading. Retry the task.");
  return {
    lab,
    settings,
    revision: index.revision,
    instrumentIssueIds: Object.fromEntries(
      items.flatMap(({ record, issue: current }) =>
        record.kind === "instrument" && current
          ? [[record.data.id, current.id]]
          : [],
      ),
    ),
    statuses: items.flatMap(({ record, issue: current }) =>
      current && (record.kind === "instrument" || record.kind === "calibration")
        ? [
            {
              kind: record.kind,
              id: record.data.id,
              status: current.fields.status.name,
            },
          ]
        : [],
    ),
    ...(issueKey && selected?.kind === "calibration"
      ? { calibration: selected, issueId: issue.id }
      : {}),
  };
};
