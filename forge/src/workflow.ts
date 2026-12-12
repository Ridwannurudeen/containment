import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { JiraError, type JiraTransport } from "./jira.ts";

type JsonObject = Record<string, unknown>;

export interface WorkflowSetupInput {
  projectId: string;
  issueTypeId: string;
  releaseStatus: string;
  appId: string;
  environmentId: string;
  moduleKey: string;
}

export interface WorkflowSetupResult {
  installed: boolean;
  transitionCount: number;
  message: string;
  workflowId?: string;
}

function object(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(
      "Jira returned an invalid workflow response. Open the workflow editor to configure the release gate manually.",
    );
  return value as JsonObject;
}

function objects(value: unknown): JsonObject[] {
  if (!Array.isArray(value))
    throw new Error(
      "Jira returned an invalid workflow response. Open the workflow editor to configure the release gate manually.",
    );
  return value.map(object);
}

function text(value: unknown): string {
  if (typeof value !== "string" || value.length === 0)
    throw new Error(
      "Jira returned an invalid workflow response. Open the workflow editor to configure the release gate manually.",
    );
  return value;
}

function mutableStatus(status: JsonObject): JsonObject {
  const result: JsonObject = {
    id: text(status.id),
    name: text(status.name),
    statusCategory: text(status.statusCategory),
    statusReference: text(status.statusReference),
  };
  if (status.description !== undefined) result.description = status.description;
  return result;
}

function mutableWorkflow(workflow: JsonObject): JsonObject {
  const result: JsonObject = {};
  for (const key of [
    "id",
    "description",
    "startPointLayout",
    "loopedTransitionContainerLayout",
    "statuses",
    "transitions",
    "version",
  ]) {
    if (workflow[key] !== undefined) result[key] = workflow[key];
  }
  result.statuses = objects(workflow.statuses).map((status) => {
    const result = { ...status };
    delete result.deprecated;
    return result;
  });
  return result;
}

function releaseTransitions(
  workflow: JsonObject,
  statuses: JsonObject[],
  releaseStatus: string,
): JsonObject[] | undefined {
  const releaseName = releaseStatus.trim().toLowerCase();
  const references = new Set(
    objects(workflow.statuses ?? []).map((status) => text(status.statusReference)),
  );
  const targets: JsonObject[] = [];
  for (const transition of objects(workflow.transitions)) {
    const reference = transition.toStatusReference;
    if (typeof reference !== "string" || !references.has(reference)) return;
    const [status, ...duplicates] = statuses.filter(
      (entry) => entry.statusReference === reference,
    );
    if (
      !status ||
      typeof status.id !== "string" || !status.id ||
      typeof status.name !== "string" || !status.name ||
      duplicates.some((entry) => entry.id !== status.id || entry.name !== status.name)
    )
      return;
    if (status.name.trim().toLowerCase() === releaseName)
      targets.push(transition);
  }
  return targets;
}

const unresolvedDestinations =
  "Jira returned missing or conflicting destination status details. Open the workflow editor to verify every release transition, then retry.";

function gatePresent(transition: JsonObject, extension: string): boolean {
  return objects(transition.validators ?? []).some((rule) => {
    const parameters =
      rule.parameters === undefined ? {} : object(rule.parameters);
    return (
      rule.ruleKey === "forge:expression-validator" &&
      parameters.key === extension &&
      (parameters.disabled === undefined || parameters.disabled === "false")
    );
  });
}

export class WorkflowSetup {
  constructor(private readonly request: JiraTransport) {}

  async inspect(input: WorkflowSetupInput): Promise<WorkflowSetupResult> {
    if (
      !/^\d+$/.test(input.projectId) ||
      !/^\d+$/.test(input.issueTypeId) ||
      !/^[A-Za-z0-9-]+$/.test(input.appId) ||
      !/^[A-Za-z0-9-]+$/.test(input.environmentId) ||
      !/^[A-Za-z0-9_-]+$/.test(input.moduleKey) ||
      input.releaseStatus.trim().length === 0 ||
      input.releaseStatus.length > 255 ||
      /[\u0000-\u001f]/.test(input.releaseStatus)
    )
      throw new Error("Invalid release-gate workflow configuration.");
    const read = object(
      await this.json("/rest/api/3/workflows", "POST", {
        projectAndIssueTypes: [
          { projectId: input.projectId, issueTypeId: input.issueTypeId },
        ],
      }),
    );
    const workflows = objects(read.workflows);
    if (workflows.length !== 1)
      return {
        installed: false,
        transitionCount: 0,
        message:
          "The configured work-item type does not identify one workflow. Open its workflow editor and verify the release gate manually.",
      };
    const workflow = workflows[0];
    const workflowId = text(workflow.id);
    if (workflow.taskId)
      return {
        installed: false,
        transitionCount: 0,
        workflowId,
        message:
          "A workflow update is pending. Wait for Jira to finish, then check the release gate again.",
      };
    const targets = releaseTransitions(
      workflow,
      objects(read.statuses ?? []),
      input.releaseStatus,
    );
    if (!targets)
      return {
        installed: false,
        transitionCount: 0,
        workflowId,
        message: unresolvedDestinations,
      };
    const extension = `ari:cloud:ecosystem::extension/${input.appId}/${input.environmentId}/static/${input.moduleKey}`;
    const installed =
      targets.length > 0 &&
      targets.every((transition) => gatePresent(transition, extension));
    return {
      installed,
      transitionCount: targets.length,
      workflowId,
      message: installed
        ? `Release gate verified on ${targets.length} release transition${targets.length === 1 ? "" : "s"}.`
        : "The release gate was not verified on every configured release transition. Open the workflow editor and add this installation's release validator to every release transition, then check again.",
    };
  }

  private async json(
    path: string,
    method: string,
    body?: unknown,
  ): Promise<unknown> {
    const response = await this.request(path, {
      method,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok)
      throw new JiraError(
        response.status,
        `Jira workflow setup returned ${response.status}. Check the workflow permissions and app consent, then retry from a fresh workflow version or use the workflow editor.`,
      );
    return JSON.parse(await response.text()) as unknown;
  }

  private async exclusiveProject(
    workflowId: string,
    projectId: string,
  ): Promise<boolean> {
    const projects = new Set<string>();
    const tokens = new Set<string>();
    let nextPageToken: string | undefined;
    for (;;) {
      const query = new URLSearchParams({ maxResults: "200" });
      if (nextPageToken !== undefined)
        query.set("nextPageToken", nextPageToken);
      const page = object(
        await this.json(
          `/rest/api/3/workflow/${encodeURIComponent(workflowId)}/projectUsages?${query}`,
          "GET",
        ),
      );
      if (page.workflowId !== workflowId)
        throw new Error(
          "Jira returned an invalid workflow usage response: the workflow identity changed.",
        );
      const usage = object(page.projects);
      const values = objects(usage.values);
      for (const project of values) projects.add(text(project.id));
      if (usage.nextPageToken === undefined) break;
      const token = text(usage.nextPageToken);
      if (values.length === 0 || tokens.has(token))
        throw new Error(
          "Jira returned an incomplete or repeated workflow usage page. Nothing was changed.",
        );
      tokens.add(token);
      nextPageToken = token;
    }
    return projects.size === 1 && projects.has(projectId);
  }

  async install(input: WorkflowSetupInput): Promise<WorkflowSetupResult> {
    if (
      !/^\d+$/.test(input.projectId) ||
      !/^\d+$/.test(input.issueTypeId) ||
      !/^[A-Za-z0-9-]+$/.test(input.appId) ||
      !/^[A-Za-z0-9-]+$/.test(input.environmentId) ||
      !/^[A-Za-z0-9_-]+$/.test(input.moduleKey) ||
      input.releaseStatus.trim().length === 0 ||
      input.releaseStatus.length > 255 ||
      /[\u0000-\u001f]/.test(input.releaseStatus)
    )
      throw new Error("Invalid release-gate workflow configuration.");

    const selection = {
      projectAndIssueTypes: [
        { projectId: input.projectId, issueTypeId: input.issueTypeId },
      ],
    };
    const read = object(
      await this.json("/rest/api/3/workflows", "POST", selection),
    );
    const workflows = objects(read.workflows);
    if (workflows.length !== 1)
      return {
        installed: false,
        transitionCount: 0,
        message:
          "The configured work-item type does not identify one editable workflow. Open its workflow editor and add the release gate manually.",
      };
    const workflow = workflows[0];
    const workflowId = text(workflow.id);
    const manual = (message: string): WorkflowSetupResult => ({
      installed: false,
      transitionCount: 0,
      workflowId,
      message,
    });
    if (workflow.taskId)
      return manual(
        "A workflow update is pending. Wait for Jira to finish, then check the release gate again.",
      );
    if (workflow.isEditable !== true)
      return manual(
        "This workflow is read-only. Open the configured space's workflow editor and add the release gate to every release transition manually.",
      );
    const version = object(workflow.version);
    text(version.id);
    if (
      !Number.isSafeInteger(version.versionNumber) ||
      Number(version.versionNumber) < 0
    )
      throw new Error(
        "Jira returned an invalid workflow response: missing workflow version.",
      );
    const statuses = objects(read.statuses ?? []);
    const targets = releaseTransitions(workflow, statuses, input.releaseStatus);
    if (!targets) return manual(unresolvedDestinations);
    if (targets.length === 0)
      return manual(
        `No transition reaches a status named "${input.releaseStatus.trim()}" in this workflow. Choose an existing release status in the lab settings, then retry; the app does not create statuses.`,
      );

    const extension = `ari:cloud:ecosystem::extension/${input.appId}/${input.environmentId}/static/${input.moduleKey}`;
    const query = new URLSearchParams({ workflowId });
    const capabilities = object(
      await this.json(`/rest/api/3/workflows/capabilities?${query}`, "GET"),
    );
    const rule = objects(capabilities.forgeRules ?? []).find(
      (candidate) =>
        candidate.id === extension &&
        candidate.ruleType === "Validator" &&
        candidate.ruleKey === "forge:expression-validator",
    );
    if (!rule)
      return manual(
        "This installation's release validator is not available through the workflow API. In the new workflow editor, select each release transition, add this app's release gate validator, and save the workflow.",
      );
    if (targets.every((transition) => gatePresent(transition, extension)))
      return {
        installed: true,
        transitionCount: targets.length,
        workflowId,
        message: `Release gate verified on ${targets.length} release transition${targets.length === 1 ? "" : "s"}.`,
      };

    const sharedMessage =
      "The workflow is shared with another space or its exclusive use could not be verified. Nothing was changed. A Jira administrator must copy and associate a workflow used only by the configured space, then retry, or review the shared workflow and add the release gate manually.";
    if (!(await this.exclusiveProject(workflowId, input.projectId)))
      return manual(sharedMessage);

    const changed = mutableWorkflow(workflow);
    const targetTransitions = new Set(targets);
    changed.transitions = objects(workflow.transitions).map((transition) => {
      if (!targetTransitions.has(transition)) return transition;
      const validators = objects(transition.validators ?? []);
      const present = validators.find(
        (candidate) =>
          candidate.ruleKey === rule.ruleKey &&
          candidate.parameters !== undefined &&
          object(candidate.parameters).key === extension,
      );
      if (present) {
        return {
          ...transition,
          validators: validators.map((candidate) =>
            candidate === present
              ? {
                  ...candidate,
                  parameters: {
                    ...object(candidate.parameters),
                    disabled: "false",
                  },
                }
              : candidate,
          ),
        };
      }
      return {
        ...transition,
        validators: [
          ...validators,
          {
            ruleKey: rule.ruleKey,
            parameters: {
              key: extension,
              config: "{}",
              id: randomUUID(),
              disabled: "false",
              tag: "asfound-release-gate",
            },
          },
        ],
      };
    });
    const statusReferences = new Set(
      objects(workflow.statuses).map((status) => text(status.statusReference)),
    );
    const payload = {
      statuses: statuses
        .filter((status) => statusReferences.has(text(status.statusReference)))
        .map(mutableStatus),
      workflows: [changed],
    };
    if (payload.statuses.length !== statusReferences.size)
      throw new Error(
        "Jira returned an invalid workflow response: incomplete workflow statuses.",
      );
    const validation = object(
      await this.json("/rest/api/3/workflows/update/validation", "POST", {
        payload,
        validationOptions: { levels: ["ERROR", "WARNING"] },
      }),
    );
    if (objects(validation.errors).length > 0)
      throw new Error(
        "Workflow validation returned warnings or errors. Review the workflow in Jira before adding the release gate; nothing was changed.",
      );
    const fresh = object(
      await this.json("/rest/api/3/workflows", "POST", selection),
    );
    const current = objects(fresh.workflows);
    if (
      current.length !== 1 ||
      current[0].taskId ||
      !isDeepStrictEqual(current[0], workflow) ||
      !isDeepStrictEqual(fresh.statuses, read.statuses)
    )
      throw new Error(
        "The workflow changed during release-gate validation. Nothing was changed; reload and retry from its current version.",
      );
    if (!(await this.exclusiveProject(workflowId, input.projectId)))
      return manual(sharedMessage);
    const updated = object(
      await this.json("/rest/api/3/workflows/update", "POST", payload),
    );
    if (updated.taskId)
      return manual(
        "The release-gate workflow update is pending. Wait for Jira to finish, then check the release gate again.",
      );
    const verified = object(
      await this.json("/rest/api/3/workflows", "POST", selection),
    );
    const after = objects(verified.workflows);
    const verifiedTargets =
      after.length === 1 && after[0].id === workflowId && !after[0].taskId
        ? releaseTransitions(after[0], objects(verified.statuses ?? []), input.releaseStatus)
        : undefined;
    if (
      !verifiedTargets || verifiedTargets.length !== targets.length ||
      !verifiedTargets.every((transition) => gatePresent(transition, extension))
    )
      return manual(
        "The workflow update was accepted, but the release gate was not verified. Check it again after Jira finishes, or open the workflow editor; do not assume release is protected.",
      );
    return {
      installed: true,
      transitionCount: targets.length,
      workflowId,
      message: `Release gate verified on ${targets.length} release transition${targets.length === 1 ? "" : "s"}.`,
    };
  }
}
