import {
  type Message,
  type Part,
  Role,
  type Task,
  TaskState,
} from "@a2a-js/sdk";
import {
  AgentEvent,
  type AgentExecutor,
  type ExecutionEventBus,
  RequestContext,
  DefaultExecutionEventBus,
  type ServerCallContext,
  type TaskStore,
} from "@a2a-js/sdk/server";
import { AGENT_NAME } from "./brand.js";
import { createHash } from "node:crypto";
import { reportForCalibration } from "../../forge/src/core.ts";
import { renderEvidenceComment } from "../../forge/src/evidence-comment.ts";
import {
  handoffReceipt,
  parseLargeHandoff,
} from "../../forge/src/evidence-handoff.ts";
import { DurableTaskStore, taskActor, taskNamespace } from "./task-store.js";
import {
  NotebookAccessError,
  type Notebook,
  type NotebookLoader,
} from "./notebook.js";
import { type LabRecord, parseRecord } from "../../forge/src/records.ts";
import type { WriteBackMode } from "./config.js";
import {
  type Calibration,
  CalibrationError,
  canonical,
  type Failure,
  type Instrument,
  type Lab,
  type LookBackReport,
  loadLine,
  type Model,
  validateCalibrations,
} from "../../shared/engine.ts";
import { ForgeUser } from "./fit.js";
import {
  type CommentResult,
  createEvidenceCommentFinder,
  putEvidenceHandoff,
  getIssue,
  postComment,
  type TokenKind,
} from "./jira.js";
import type { Logger } from "./log.js";
import { evidence, shippedLine, summaryLine } from "./report.js";
import { type ParseResult, parseFailure } from "./request.js";
import { LabStore, type OpenFailure, type RecordedLookBack } from "./store.js";
import {
  createBenchVerifier,
  parseWeightLine,
  virtualReading,
  type BenchReading,
} from "./bench.js";
import { convert } from "../../shared/units.ts";
import { Jira } from "../../forge/src/jira.ts";
import {
  A2UI_EXTENSION,
  a2uiDeclared,
  type Card,
  cardAnswer,
  cardParts,
  isA2uiPart,
} from "./a2ui.js";

/** Jira data is read only as the person who started the task. */
const NO_READER =
  "This task reads Jira only as the person who started it, and Jira did not confirm that person for this request. Start it again from Jira while signed in.";
const UNAVAILABLE = "it is not available to you";
const NOT_PERMITTED =
  "You do not have the Jira permission this write needs on that work item, so nothing was written.";

class AccessRefusal extends Error {}

const NOT_RUN =
  "Look-back not run. Correct the work item and move it again to retry.";

export const NOTHING_TO_DO = `Nothing for ${AGENT_NAME} here: no failed calibration found in this work item. Write it as "REF-100G failed calibration, as-found +0.80 mg ± 0.10 mg".`;

export interface InvocationData {
  userAccountId?: string;
  agentAccountId?: string;
  invocationType?: string;
  issue?: { id?: string; fields?: { key?: string; summary?: string } };
  comment?: { id?: string };
  automation?: { prompt?: string };
}

export interface AgentOptions {
  taskStore: TaskStore;
  store: LabStore;
  policy: Model;
  log: Logger;
  writeBackMode: WriteBackMode;
  fetchImpl: typeof fetch;
  loadNotebook?: NotebookLoader;
  benchSecret?: string;
}

type Phase =
  | "select-instrument"
  | "select-clause"
  | "confirm"
  | "confirm-reset"
  | "reenter-chat"
  | "running";

interface Session {
  store: LabStore;
  notebook?: Notebook;
  policy: Model;
  writeBackMode: WriteBackMode;
  contextEvidence: string;
  namespace?: string;
  requiredContextHash?: string;
  pendingRequest?: { text: string; created?: string; readError?: string };
  phase: Phase;
  task: Task;
  ctx: ServerCallContext;
  invocationType?: string;
  issueKey?: string;
  cloudId: string;
  requestedAt: string;
  apiBaseUrl?: string;
  userToken?: string;
  systemToken?: string;
  /** Digest of the Forge-signed invoking account; the task belongs to it alone. */
  actor?: string;
  /** Account the user token must belong to. */
  principal?: string;
  /** The user token that `/myself` confirmed as the principal. */
  verifiedReader?: string;
  commentFinder?: ReturnType<typeof createEvidenceCommentFinder>;
  failure?: Failure;
  /** Failures of the same item under other keys, not yet recalibrated: replace or add. */
  openFailures: OpenFailure[];
  unit?: string;
  question?: string;
  selection?: {
    text: string;
    created?: string;
    ids: string[];
    /** The chosen id's clauses with different values, as written. */
    clauses?: string[];
  };
  /** Builds the confirm question from the lab as it stands now. */
  ask?: () => string;
  /** Atlassian account that answered yes. */
  confirmedBy?: string;
  measurementInstrumentId?: string;
  bench?: { challenge: string; snapshot: string };
  /** The client declared A2UI on its latest request. */
  a2ui: boolean;
  /** The card on the open question; replies are checked against it. */
  card?: Card;
  canceled: boolean;
  done: Promise<void>;
  finish: () => void;
}

export function textPart(text: string): Part {
  return {
    content: { $case: "text", value: text },
    mediaType: "text/markdown",
    filename: "",
    metadata: {},
  };
}

export function messageText(message: Message): string {
  return message.parts
    .map((part) => (part.content?.$case === "text" ? part.content.value : ""))
    .join("\n")
    .trim();
}

export function invocationData(message: Message): InvocationData | undefined {
  for (const part of message.parts) {
    if (part.content?.$case === "data" && !isA2uiPart(part))
      return part.content.value as InvocationData;
  }
  return undefined;
}

/** A number as a person would write it: no float noise. */
const plain = (value: number) => String(Number(value.toFixed(6)));

/** What the as-found means physically, so a flipped sign is visible before anything runs. */
function meaning(failure: Failure, item: Instrument): string {
  const size = `${plain(Math.abs(failure.asFound))} ${item.unit}`;
  if (failure.asFound === 0) return `${item.id} showed no error`;
  if (item.kind === "standard")
    return failure.asFound > 0
      ? `${item.id} is ${size} above its assigned value and instruments adjusted against it read low`
      : `${item.id} is ${size} below its assigned value and instruments adjusted against it read high`;
  return `${item.id} reads ${size} ${failure.asFound > 0 ? "high" : "low"}`;
}

const signed = (value: number) => `${value > 0 ? "+" : ""}${plain(value)}`;

/** How a recorded key reads to a person: chat keys carry a task id. */
const where = (key: string) =>
  key.startsWith("chat-") ? "an earlier Rovo chat" : key;

const recordedAs = (o: OpenFailure) =>
  `${where(o.key)} (${o.failure.instrumentId} as-found ${signed(o.failure.asFound)} on ${o.failure.at.slice(0, 10)})`;

export function confirmQuestion(
  failure: Failure,
  item: Instrument,
  policy: Model,
  quoted: string,
  notes: string[],
  open: OpenFailure[] = [],
): string {
  const recorded = open
    .map(
      (o) =>
        `${where(o.key)} (as-found ${signed(o.failure.asFound)} ${item.unit} on ${o.failure.at.slice(0, 10)})`,
    )
    .join(", ");
  return [
    `${failure.instrumentId} failed calibration on ${failure.at.slice(0, 10)} (${failure.dateSource}): as-found ${signed(failure.asFound)} ${item.unit} ± ${plain(failure.asFoundU)} ${item.unit}${failure.point !== undefined ? ` at load ${plain(failure.point)} ${item.unit}` : ""}, so ${meaning(failure, item)}.`,
    ...notes,
    `You wrote: "${quoted}".`,
    open.length
      ? `${failure.instrumentId} already has a failure recorded under ${recorded} and has not been recalibrated since. Reply "replace" if this one corrects it (the earlier record and its look-back stay on file, marked superseded; a comment already posted there is not changed), "add" if this is a further as-found of the same failure (each as-found then governs the readings up to it), or "no" to stop (policy: ${policy}).`
      : `Run the look-back over every measurement it touched (policy: ${policy})? (yes/no)`,
  ].join(" ");
}

/** Everything besides the typed values that decides the verdict. */
function contextNotes(
  lab: Lab,
  failure: Failure,
  key: string,
  recorded: LookBackReport | undefined,
): string[] {
  const ms = (iso: string) => Date.parse(iso);
  const own = lab.calibrations
    .filter((c) => c.instrumentId === failure.instrumentId)
    .sort((a, b) => ms(a.at) - ms(b.at));
  const isReset = (c: Calibration) =>
    c.result === "pass" || c.standardId !== undefined;
  const last = own
    .filter((c) => isReset(c) && ms(c.at) < ms(failure.at))
    .at(-1);
  const next = own.find((c) => isReset(c) && ms(c.at) > ms(failure.at));
  const earlier = own.filter(
    (c) =>
      !isReset(c) &&
      (!last || ms(c.at) > ms(last.at)) &&
      (!next || ms(c.at) <= ms(next.at)),
  );
  const same =
    recorded &&
    recorded.failure.instrumentId === failure.instrumentId &&
    recorded.failure.asFound === failure.asFound &&
    recorded.failure.asFoundU === failure.asFoundU &&
    recorded.failure.at === failure.at &&
    recorded.failure.point === failure.point;
  return [
    `Window: from ${last ? `its last calibration on ${last.at.slice(0, 10)}` : "the start of its records (no earlier calibration)"} ${next ? `to its recalibration on ${next.at.slice(0, 10)}` : "and still open"}.`,
    loadLine(lab, failure),
    ...(earlier.length
      ? [
          `Also recorded in this window: ${earlier.map((c) => `${c.id} as-found ${plain(c.asFound)} on ${c.at.slice(0, 10)}`).join("; ")}.`,
        ]
      : []),
    ...(recorded && !same
      ? [
          `This replaces the look-back recorded for ${key} (${recorded.failure.instrumentId} as-found ${plain(recorded.failure.asFound)} on ${recorded.failure.at.slice(0, 10)}); the old one stays on record.`,
        ]
      : []),
  ];
}

function notFailureReply(parsed: ParseResult, lab: Lab): string {
  const example = `"REF-100G failed calibration on 2026-11-02, as-found +0.80 mg ± 0.10 mg"`;
  switch (parsed.kind) {
    case "unknown-instrument":
      return `${parsed.instrumentId} is not in this site's lab. Known instruments: ${lab.instruments.map((i) => i.id).join(", ")}.`;
    case "bad-unit":
      return `Cannot convert "${parsed.unit}" to the instrument's unit (${parsed.instrumentUnit}).`;
    case "ambiguous-instrument":
      return `That line names more than one instrument (${parsed.ids.join(", ")}). Name only the one that failed, e.g. ${example}.`;
    case "ambiguous-sign":
      return `I could not tell the sign of the as-found in "${parsed.quoted}". Write it as a signed number with no words around it, e.g. ${example} (+ means the standard is heavy, or the instrument reads high).`;
    case "unreadable":
      return `I could not read a failed calibration in "${parsed.line}". Write it as ${example}.`;
    default:
      return NOTHING_TO_DO;
  }
}

const TERMINAL = [
  TaskState.TASK_STATE_COMPLETED,
  TaskState.TASK_STATE_FAILED,
  TaskState.TASK_STATE_CANCELED,
  TaskState.TASK_STATE_REJECTED,
];

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

function contextEvidence(text: string): string {
  const sections: string[] = [];
  let depth: number | undefined;
  for (const line of text.split(/\r?\n/)) {
    const section =
      /^[ \t]*(#{1,6})?[ \t]*(?:Space Instructions|Relevant Context for This Task)\b[ \t]*:?/i.exec(
        line,
      );
    if (section) {
      const level = section[1]?.length ?? 1;
      depth = depth === undefined ? level : Math.min(depth, level);
    } else {
      const heading = /^[ \t]*(#{1,6})[ \t]+/.exec(line);
      if (heading && depth !== undefined && heading[1].length <= depth)
        depth = undefined;
    }
    if (depth !== undefined) sections.push(line);
  }
  return sections.join("\n").trim();
}

function measurementIntent(text: string): boolean {
  if (/^\s*(?:daily|interim)\s+check\b/i.test(text)) return false;
  return /^\s*(?:(?:please|perform|take|run)\s+)?(?:measure(?:ment)?|weigh|record\s+(?:a\s+)?measurement)\b/im.test(
    text,
  );
}

function measurementCheck(
  notebook: Notebook,
  instrumentId: string,
  at: string,
) {
  const time = Date.parse(at);
  const reasons: string[] = [];
  const missingExpiry: string[] = [];
  const calibrationEvidence: string[] = [];
  const visited = new Set<string>();
  const visit = (id: string): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const status = notebook.statuses?.find(
      (row) => row.kind === "instrument" && row.id === id,
    )?.status;
    if (status && /^(?:failed|suspect|lapsed|expired)$/i.test(status))
      reasons.push(`${id} has Jira status ${status}.`);
    const latestTime = Math.max(
      ...notebook.lab.calibrations
        .filter((row) => row.instrumentId === id && Date.parse(row.at) <= time)
        .map((row) => Date.parse(row.at)),
    );
    const latest = notebook.lab.calibrations.filter(
      (row) => row.instrumentId === id && Date.parse(row.at) === latestTime,
    );
    if (!latest.length) {
      reasons.push(`${id} has no calibration recorded at or before this task.`);
      return;
    }
    for (const calibration of latest) {
      calibrationEvidence.push(
        `${calibration.id}: ${id}, ${calibration.at}; result ${calibration.result}; ${calibration.standardId ? `standard ${calibration.standardId}; ` : ""}${calibration.link} link; adjusted: ${calibration.adjusted ?? true}${calibration.adjusted === undefined ? " (legacy default)" : ""}; expiry ${calibration.validUntil ?? "not recorded"}.`,
      );
      const state = notebook.statuses?.find(
        (row) => row.kind === "calibration" && row.id === calibration.id,
      )?.status;
      if (state && /^(?:failed|suspect|lapsed|expired)$/i.test(state))
        reasons.push(
          `${id} calibration ${calibration.id} has Jira status ${state}.`,
        );
      if (calibration.result === "fail")
        reasons.push(
          `${id} failed calibration ${calibration.id} on ${calibration.at}.`,
        );
      if (
        calibration.validUntil !== undefined &&
        Date.parse(calibration.validUntil) <= time
      )
        reasons.push(
          `${id} calibration ${calibration.id} lapsed at ${calibration.validUntil}.`,
        );
      if (calibration.validUntil === undefined) missingExpiry.push(id);
      if (calibration.standardId) visit(calibration.standardId);
    }
  };
  visit(instrumentId);
  for (const calibration of notebook.lab.calibrations) {
    const status = notebook.statuses?.find(
      (row) => row.kind === "calibration" && row.id === calibration.id,
    )?.status;
    if (
      (calibration.result !== "fail" && status?.toLowerCase() !== "failed") ||
      Date.parse(calibration.at) > time
    )
      continue;
    const report = reportForCalibration(
      notebook.lab,
      calibration,
      notebook.settings.policy,
    );
    for (const exposure of report.exposures) {
      if (
        exposure.instrumentId !== instrumentId ||
        exposure.path.length < 2 ||
        (exposure.from && Date.parse(exposure.from) > time) ||
        (exposure.to && Date.parse(exposure.to) < time)
      )
        continue;
      reasons.push(
        `${calibration.instrumentId} failed calibration ${calibration.id}; ${instrumentId} remains in its traceability window (${exposure.path.join(" -> ")}).`,
      );
      calibrationEvidence.push(exposure.note);
    }
  }
  return {
    reasons: [...new Set(reasons)],
    missingExpiry: [...new Set(missingExpiry)],
    calibrationEvidence: [...new Set(calibrationEvidence)],
  };
}

export class AsFoundAgent implements AgentExecutor {
  private readonly verifyBench;
  private readonly sessions = new Map<string, Session>();
  /** contextId -> taskId of the one non-terminal task in that context. */
  private readonly activeByContext = new Map<string, string>();
  private readonly writeBacks = new Map<string, Promise<void>>();
  private readonly executions = new Map<string, Promise<void>>();
  private closing = false;

  constructor(private readonly options: AgentOptions) {
    this.verifyBench = createBenchVerifier(options.benchSecret);
  }

  async close(): Promise<void> {
    this.closing = true;
    for (const session of this.sessions.values()) {
      session.canceled = true;
      session.finish();
    }
    await Promise.all(this.executions.values());
    for (const session of this.sessions.values())
      if (session.store !== this.options.store) session.store.close();
    this.sessions.clear();
    this.activeByContext.clear();
  }

  activeTaskForContext(
    contextId: string,
    context?: ServerCallContext,
  ): string | undefined {
    const durable =
      context && this.options.taskStore instanceof DurableTaskStore;
    const namespace = durable ? taskNamespace(context) : "";
    const actor = durable ? taskActor(context) : "";
    return (
      this.activeByContext.get(`${namespace}:${actor}:${contextId}`) ??
      (namespace && this.options.taskStore instanceof DurableTaskStore
        ? this.options.taskStore.findActive(namespace, contextId, actor)?.taskId
        : undefined)
    );
  }

  /** Forgets every running task of one installation: its cached notebook and context mapping. */
  purgeInstallation(namespace: string): void {
    for (const [taskId, session] of this.sessions) {
      if (session.namespace !== namespace) continue;
      session.canceled = true;
      // An execution still running on this session must finish before its store closes.
      const running = [...this.executions]
        .filter(([key]) => key.endsWith(`:${taskId}`))
        .map(([, execution]) => execution);
      const close = () => {
        if (session.store !== this.options.store) session.store.close();
      };
      if (running.length) void Promise.all(running).then(close, close);
      else close();
      this.sessions.delete(taskId);
      session.finish();
    }
    for (const key of this.activeByContext.keys())
      if (key.startsWith(`${namespace}:`)) this.activeByContext.delete(key);
  }

  async recoverTask(
    taskId: string,
    context: ServerCallContext,
    bus: ExecutionEventBus,
  ): Promise<void> {
    const store = this.options.taskStore;
    if (!(store instanceof DurableTaskStore) || this.sessions.has(taskId))
      return;
    await this.withTask(taskId, context, async () => {
      if (this.sessions.has(taskId)) return;
      const namespace = taskNamespace(context);
      const descriptor = store.loadContinuation(
        namespace,
        taskId,
        taskActor(context),
      );
      const task = await store.load(taskId, context);
      if (
        !descriptor ||
        !task ||
        (task.status && TERMINAL.includes(task.status.state))
      )
        return;
      const user = context.user instanceof ForgeUser ? context.user : undefined;
      if (!user?.userToken) return;
      const message: Message = {
        messageId: crypto.randomUUID(),
        contextId: task.contextId,
        taskId,
        role: Role.ROLE_USER,
        parts: [],
        metadata: {},
        extensions: [],
        referenceTaskIds: [],
      };
      const rc = new RequestContext(
        {
          message,
          metadata: {},
          tenant: context.tenant ?? "",
          configuration: undefined,
        },
        taskId,
        task.contextId,
        context,
        task,
      );
      await this.start(
        rc,
        bus,
        user,
        descriptor.issueKey,
        descriptor.requestedAt,
        descriptor.contextHash,
        descriptor.phase === "running",
      );
    });
  }

  private async withTask(
    taskId: string,
    context: ServerCallContext,
    operation: () => Promise<void>,
  ): Promise<void> {
    const key = `${this.options.taskStore instanceof DurableTaskStore ? taskNamespace(context) : ""}:${taskId}`;
    const previous = this.executions.get(key);
    let release = () => {};
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.executions.set(key, current);
    if (previous) await previous;
    try {
      if (!this.closing) await operation();
    } finally {
      release();
      if (this.executions.get(key) === current) this.executions.delete(key);
    }
  }

  execute = async (
    rc: RequestContext,
    bus: ExecutionEventBus,
  ): Promise<void> => {
    await this.withTask(rc.taskId, rc.context, async () => {
      const saved = await this.options.taskStore.load(rc.taskId, rc.context);
      if (saved?.status && TERMINAL.includes(saved.status.state)) {
        bus.publish(AgentEvent.task(saved));
        return;
      }
      await this.executeTurn(rc, bus);
    });
  };

  private async executeTurn(
    rc: RequestContext,
    bus: ExecutionEventBus,
  ): Promise<void> {
    const user =
      rc.context.user instanceof ForgeUser ? rc.context.user : undefined;
    let existing = this.sessions.get(rc.taskId);
    if (existing?.namespace && existing.namespace !== taskNamespace(rc.context))
      throw new Error("Task not found");
    if (existing?.actor && existing.actor !== taskActor(rc.context))
      throw new Error("Task not found");
    if (!existing && this.options.taskStore instanceof DurableTaskStore) {
      const descriptor = this.options.taskStore.loadContinuation(
        taskNamespace(rc.context),
        rc.taskId,
        taskActor(rc.context),
      );
      if (descriptor) {
        await this.start(
          rc,
          descriptor.phase === "running" ? bus : new DefaultExecutionEventBus(),
          user,
          descriptor.issueKey,
          descriptor.requestedAt,
          descriptor.contextHash,
          descriptor.phase === "running",
        );
        if (this.sessions.has(rc.taskId)) await this.executeTurn(rc, bus);
        else if (descriptor.phase !== "running") {
          const task = await this.options.taskStore.load(rc.taskId, rc.context);
          if (task) bus.publish(AgentEvent.task(task));
        }
        return;
      }
    }
    if (!existing) {
      await this.start(rc, bus, user);
      return;
    }
    existing.ctx = rc.context;
    existing.a2ui = a2uiDeclared(rc);
    // Tokens belong to this turn: a follow-up without the person's token must not reuse the last one.
    if (user?.userToken !== existing.userToken) {
      existing.userToken = user?.userToken;
      delete existing.verifiedReader;
    }
    if (user?.systemToken !== existing.systemToken) {
      existing.systemToken = user?.systemToken;
      delete existing.commentFinder;
    }

    if (existing.phase === "running") {
      await this.publishTask(bus, existing);
      await existing.done;
      return;
    }

    // A click that matches no open card answers nothing, even with label text.
    const clicked = rc.userMessage.parts.some(isA2uiPart);
    const answer =
      cardAnswer(rc.userMessage, existing.card) ??
      (clicked ? "" : messageText(rc.userMessage));
    if (!answer && clicked && existing.task.status) {
      await this.publishTask(bus, existing);
      await this.publishStatus(
        bus,
        existing,
        existing.task.status.state,
        messageText(existing.task.status.message as Message),
      );
      return;
    }
    await this.publishTask(
      bus,
      existing,
      TaskState.TASK_STATE_WORKING,
      `Received "${answer}".`,
    );
    const no = /^\W*no?\b/i.test(answer);
    if (existing.requiredContextHash && !no) {
      const restored = contextEvidence(answer);
      if (digest(restored) !== existing.requiredContextHash) {
        await this.publishStatus(
          bus,
          existing,
          TaskState.TASK_STATE_INPUT_REQUIRED,
          "This task had Space Instructions or Relevant Context before the restart. Re-send the same context before continuing; it was not stored here.",
        );
        return;
      }
      existing.contextEvidence = restored;
      delete existing.requiredContextHash;
      await this.publishStatus(
        bus,
        existing,
        TaskState.TASK_STATE_INPUT_REQUIRED,
        existing.phase === "reenter-chat"
          ? "Context restored. Re-enter the failure request to continue."
          : "Context restored. Reply yes to continue or no to stop.",
      );
      return;
    }
    if (existing.bench) {
      if (no) {
        await this.publishStatus(
          bus,
          existing,
          TaskState.TASK_STATE_COMPLETED,
          "Check not proposed.",
        );
      } else {
        await this.receiveBench(bus, existing, answer);
      }
      return;
    }
    if (existing.notebook?.calibration) {
      if (no) {
        await this.publishStatus(
          bus,
          existing,
          TaskState.TASK_STATE_COMPLETED,
          NOT_RUN,
        );
        return;
      }
      if (/^\s*y(es)?\b/i.test(answer)) {
        const previous = canonical(existing.notebook);
        if (!(await this.loadLab(bus, existing, existing.issueKey))) return;
        if (canonical(existing.notebook) !== previous) {
          await this.publishStatus(
            bus,
            existing,
            TaskState.TASK_STATE_INPUT_REQUIRED,
            "The Jira notebook changed while this question was open. Review the current calibration and reply yes again.",
          );
          return;
        }
        // Only the Forge-signed principal confirms; message data carries no identity.
        existing.confirmedBy = existing.principal;
        await this.runStructured(bus, existing, true);
      } else {
        const context = contextEvidence(answer);
        if (context && !existing.contextEvidence.includes(context))
          existing.contextEvidence = [existing.contextEvidence, context]
            .filter(Boolean)
            .join("\n");
        await this.publishStatus(
          bus,
          existing,
          TaskState.TASK_STATE_INPUT_REQUIRED,
          existing.question ??
            "Reply yes to run the current Jira calibration or no to stop.",
        );
      }
      return;
    }
    if (existing.measurementInstrumentId) {
      if (no) {
        await this.publishStatus(
          bus,
          existing,
          TaskState.TASK_STATE_COMPLETED,
          "Measurement not taken.",
        );
      } else if (/^\s*y(es)?\b/i.test(answer)) {
        if (
          await this.loadLab(
            bus,
            existing,
            undefined,
            existing.notebook!.settings.projectId,
          )
        )
          await this.checkMeasurement(bus, existing);
      } else {
        await this.publishStatus(
          bus,
          existing,
          TaskState.TASK_STATE_INPUT_REQUIRED,
          existing.question ??
            "Reply yes to check the current instrument records, or no to stop.",
        );
      }
      return;
    }
    if (existing.phase === "reenter-chat") {
      if (/^\s*y(es)?\b/i.test(answer)) {
        await this.publishStatus(
          bus,
          existing,
          TaskState.TASK_STATE_INPUT_REQUIRED,
          "Re-enter the original failure request; chat text is never stored here.",
        );
        return;
      }
      existing.phase = "confirm";
      if (!(await this.loadLab(bus, existing))) return;
      if (await this.prepareBench(bus, existing, { text: answer })) return;
      await this.prepareFailure(bus, existing, { text: answer });
      return;
    }
    if (existing.phase === "select-instrument") {
      const selection = existing.selection as NonNullable<Session["selection"]>;
      const chosen = answer.trim().toUpperCase();
      if (!selection.ids.includes(chosen)) {
        await this.publishStatus(
          bus,
          existing,
          no
            ? TaskState.TASK_STATE_COMPLETED
            : TaskState.TASK_STATE_INPUT_REQUIRED,
          no ? NOT_RUN : (existing.question as string),
        );
        return;
      }
      existing.phase = "confirm";
      delete existing.selection;
      await this.prepareFailure(bus, existing, selection, chosen);
      return;
    }
    if (existing.phase === "select-clause") {
      const selection = existing.selection as NonNullable<Session["selection"]>;
      const clauses = selection.clauses as string[];
      const number = /^\s*(\d+)\s*\.?\s*$/.exec(answer)?.[1];
      const clause = number ? clauses[Number(number) - 1] : undefined;
      if (!clause) {
        await this.publishStatus(
          bus,
          existing,
          no
            ? TaskState.TASK_STATE_COMPLETED
            : TaskState.TASK_STATE_INPUT_REQUIRED,
          no ? NOT_RUN : (existing.question as string),
        );
        return;
      }
      existing.phase = "confirm";
      delete existing.selection;
      await this.prepareFailure(
        bus,
        existing,
        { text: clause, created: selection.created },
        selection.ids[0],
      );
      return;
    }
    if (existing.phase === "confirm-reset") {
      const yes = /^\s*y(es)?\b/i.test(answer);
      if (yes) existing.store.resetLab(existing.cloudId);
      await this.publishStatus(
        bus,
        existing,
        yes || /^\s*no?\b/i.test(answer)
          ? TaskState.TASK_STATE_COMPLETED
          : TaskState.TASK_STATE_INPUT_REQUIRED,
        yes
          ? "Sample lab reset for this site: instruments, calibrations and measurements are back to the starting data, and earlier look-backs are cleared."
          : /^\s*no?\b/i.test(answer)
            ? "Lab not reset."
            : "Reset the sample lab for this site? (yes/no)",
      );
      return;
    }
    const choice = existing.openFailures.length
      ? /^\W*replace\b/i.test(answer)
        ? "replace"
        : /^\W*add\b/i.test(answer)
          ? "add"
          : undefined
      : /^\W*y(es)?\b/i.test(answer)
        ? "add"
        : undefined;
    if (choice) {
      if (existing.notebook) {
        const previous = canonical(existing.notebook);
        if (!(await this.loadLab(bus, existing))) return;
        if (canonical(existing.notebook) !== previous) {
          await this.prepareFailure(
            bus,
            existing,
            existing.pendingRequest as NonNullable<Session["pendingRequest"]>,
          );
          return;
        }
      }
      const key = existing.issueKey ?? `chat-${existing.task.id}`;
      const seen = (open: OpenFailure[]) =>
        canonical(open.map((o) => [o.key, o.failure]));
      const openNow = existing.store.openFailures(
        existing.cloudId,
        key,
        existing.failure as Failure,
      );
      if (seen(openNow) !== seen(existing.openFailures)) {
        existing.openFailures = openNow;
        try {
          existing.question = (existing.ask as () => string)();
        } catch (error) {
          await this.failOnRecord(bus, existing, error);
          return;
        }
        await this.publishStatus(
          bus,
          existing,
          TaskState.TASK_STATE_INPUT_REQUIRED,
          `The lab's records changed while this question was open, so please answer again. ${existing.question}`,
        );
        return;
      }
      existing.phase = "running";
      existing.confirmedBy = existing.principal;
      await this.runLookBack(bus, existing, choice === "replace");
      return;
    }
    if (no) {
      await this.publishStatus(
        bus,
        existing,
        TaskState.TASK_STATE_COMPLETED,
        NOT_RUN,
      );
      return;
    }
    await this.publishStatus(
      bus,
      existing,
      TaskState.TASK_STATE_INPUT_REQUIRED,
      existing.openFailures.length
        ? `I need "replace", "add" or "no" here, because another failure of the same item is on record. ${existing.question}`
        : (existing.question as string),
    );
  }

  cancelTask = async (
    taskId: string,
    bus: ExecutionEventBus,
  ): Promise<void> => {
    const session = this.sessions.get(taskId);
    if (!session) return;
    session.canceled = true;
    await this.publishStatus(
      bus,
      session,
      TaskState.TASK_STATE_CANCELED,
      `${AGENT_NAME} stopped at your request.`,
    );
  };

  private async start(
    rc: RequestContext,
    bus: ExecutionEventBus,
    user: ForgeUser | undefined,
    restoredIssue?: string,
    restoredAt?: string,
    restoredContextHash?: string,
    resumeRunning = false,
  ): Promise<void> {
    const data = invocationData(rc.userMessage);
    let finish = () => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const session: Session = {
      phase: "confirm",
      store: this.options.store,
      policy: this.options.policy,
      writeBackMode: this.options.writeBackMode,
      contextEvidence: contextEvidence(messageText(rc.userMessage)),
      requiredContextHash:
        restoredContextHash && restoredContextHash !== digest("")
          ? restoredContextHash
          : undefined,
      namespace:
        this.options.taskStore instanceof DurableTaskStore
          ? taskNamespace(rc.context)
          : undefined,
      task: {
        id: rc.taskId,
        contextId: rc.contextId,
        status: undefined,
        artifacts: [],
        history: [rc.userMessage],
        metadata: {},
      },
      ctx: rc.context,
      invocationType: data?.invocationType,
      issueKey: restoredIssue ?? data?.issue?.fields?.key,
      openFailures: [],
      cloudId: user?.fit.context?.cloudId ?? "",
      requestedAt: restoredAt ?? new Date().toISOString(),
      apiBaseUrl: user?.fit.app?.apiBaseUrl,
      userToken: user?.userToken,
      systemToken: user?.systemToken,
      principal:
        typeof user?.fit.principal === "string" ? user.fit.principal : undefined,
      actor: this.options.taskStore instanceof DurableTaskStore ? taskActor(rc.context) : undefined,
      a2ui: a2uiDeclared(rc),
      canceled: false,
      done,
      finish,
    };
    this.sessions.set(rc.taskId, session);
    this.activeByContext.set(this.contextKey(session), rc.taskId);
    const target = session.issueKey
      ? `work item ${session.issueKey}`
      : "this chat";
    await this.publishTask(
      bus,
      session,
      TaskState.TASK_STATE_WORKING,
      `${AGENT_NAME} picked up ${target} (${session.invocationType ?? "chat"}).`,
    );
    if (!session.cloudId) {
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_FAILED,
        "The invocation token carried no site id, so there is no lab to look in.",
      );
      return;
    }

    const chat = messageText(rc.userMessage);
    if (!session.issueKey && /^\s*reset lab\s*[.!]?\s*$/i.test(chat)) {
      if (!(await this.loadLab(bus, session))) return;
      if (session.notebook) {
        await this.publishStatus(
          bus,
          session,
          TaskState.TASK_STATE_COMPLETED,
          "Reset sample lab is available only in the Jira administrator configuration page.",
        );
        return;
      }
      session.phase = "confirm-reset";
      const count = session.store.lookBackCount(session.cloudId);
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_INPUT_REQUIRED,
        `This restores the sample lab for this site and clears ${count} recorded look-back${count === 1 ? "" : "s"}. Reset? (yes/no)`,
      );
      return;
    }

    const request = await this.requestText(session, chat);
    if (await this.prepareBench(bus, session, request)) return;
    if (request.record !== undefined) {
      let record: LabRecord;
      try {
        record = parseRecord(request.record);
      } catch (error) {
        await this.publishStatus(
          bus,
          session,
          TaskState.TASK_STATE_FAILED,
          `Cannot use the asfound lab record: ${error instanceof Error ? error.message : String(error)}. Correct its property and try again.`,
        );
        return;
      }
      const failed =
        record.kind === "calibration" &&
        (record.data.result === "fail" ||
          request.statusName?.toLowerCase() === "failed");
      if (!failed && !measurementIntent(request.text)) {
        await this.publishStatus(
          bus,
          session,
          TaskState.TASK_STATE_COMPLETED,
          "This structured lab record is not a failed calibration, so no look-back was requested.",
        );
        return;
      }
      if (failed && (await this.loadLab(bus, session, session.issueKey))) {
        if (restoredAt && (!resumeRunning || session.requiredContextHash)) {
          session.phase = "confirm";
          session.question =
            "The task survived a restart and the current Jira notebook has been reloaded. Re-send any Space Instructions and Relevant Context links, then reply yes to run, or no to stop.";
          await this.publishStatus(
            bus,
            session,
            TaskState.TASK_STATE_INPUT_REQUIRED,
            session.question,
          );
        } else await this.runStructured(bus, session);
      }
      if (failed) return;
    }
    if (
      session.issueKey &&
      !request.readError &&
      measurementIntent(request.text) &&
      this.options.loadNotebook
    ) {
      if (!request.projectId) {
        await this.publishStatus(
          bus,
          session,
          TaskState.TASK_STATE_FAILED,
          "Cannot check a measurement without the task's Jira software space.",
        );
        return;
      }
      if (!(await this.loadLab(bus, session, undefined, request.projectId)))
        return;
      const ids =
        session.notebook?.lab.instruments
          .filter((item) => {
            const escaped = item.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            return new RegExp(
              `(?:^|[^A-Za-z0-9_-])${escaped}(?=$|[^A-Za-z0-9_-])`,
              "i",
            ).test(request.text);
          })
          .map((item) => item.id) ?? [];
      if (ids.length !== 1) {
        await this.publishStatus(
          bus,
          session,
          TaskState.TASK_STATE_COMPLETED,
          "Name exactly one known instrument in the measurement task. No measurement was taken.",
        );
        return;
      }
      session.measurementInstrumentId = ids[0];
      if (session.requiredContextHash) {
        session.question =
          "The measurement task survived a restart. Re-send the same Space Instructions and Relevant Context, then reply yes to check the current instrument records, or no to stop.";
        await this.publishStatus(
          bus,
          session,
          TaskState.TASK_STATE_INPUT_REQUIRED,
          session.question,
        );
      } else await this.checkMeasurement(bus, session);
      return;
    }
    if (this.options.loadNotebook) {
      // A sentence is a chat fallback; assigned work uses the Calibration property.
      // An unreadable assigned item is looked up by its own key, never by an unscoped
      // search: Jira answers that search with 200 and whichever notebook the person sees.
      const unreadable =
        session.issueKey && request.readError ? session.issueKey : undefined;
      if (!(await this.loadLab(bus, session, unreadable))) return;
      if (session.issueKey && session.notebook) {
        await this.publishStatus(
          bus,
          session,
          TaskState.TASK_STATE_COMPLETED,
          "Assign a Calibration work item whose asfound property records a failure.",
        );
        return;
      }
    }
    if (restoredAt && !session.issueKey) {
      session.phase = "reenter-chat";
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_INPUT_REQUIRED,
        "This chat task survived a restart. Re-enter the failure request; chat text is never stored on this service.",
      );
      return;
    }
    await this.prepareFailure(bus, session, request);
  }

  private persistContinuation(session: Session): void {
    if (
      !(this.options.taskStore instanceof DurableTaskStore) ||
      !session.namespace
    )
      return;
    if (TERMINAL.includes(session.task.status?.state as TaskState)) {
      return;
    }
    this.options.taskStore.saveContinuation(
      session.namespace,
      session.task.id,
      {
        issueKey: session.issueKey,
        phase: session.phase,
        requestedAt: session.requestedAt,
        cloudId: session.cloudId,
        contextId: session.task.contextId,
        questionHash: digest(session.question ?? ""),
        contextHash:
          session.requiredContextHash ?? digest(session.contextEvidence),
        invocationType: session.issueKey ? "assignment" : "chat",
      },
      taskActor(session.ctx),
    );
  }

  private async prepareBench(
    bus: ExecutionEventBus,
    session: Session,
    request: { text: string; projectId?: string; readError?: string },
  ): Promise<boolean> {
    if (!/^\s*as[- ]found check\b/im.test(request.text) || request.readError)
      return false;
    if (!/^\s*as[- ]found check BAL-01\s*(?:$|\n)/i.test(request.text)) {
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_COMPLETED,
        "The declared bench check is for BAL-01 against REF-B. No reading was taken.",
      );
      return true;
    }
    if (session.issueKey && !request.projectId) {
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_FAILED,
        "Cannot request a bench check without the task's Jira software space.",
      );
      return true;
    }
    if (!(await this.loadLab(bus, session, undefined, request.projectId)))
      return true;
    if (!session.notebook) {
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_FAILED,
        "An authenticated Jira notebook is required for a bench check.",
      );
      return true;
    }
    this.askBench(session);
    await this.publishStatus(
      bus,
      session,
      TaskState.TASK_STATE_INPUT_REQUIRED,
      session.question!,
    );
    return true;
  }

  private askBench(session: Session): void {
    session.bench = {
      challenge: crypto.randomUUID(),
      snapshot: canonical(session.notebook),
    };
    session.question = [
      "Take the BAL-01 as-found check against REF-B without adjustment.",
      "Declared fictional screening spec: assigned load 100000 mg; indication expanded U 0.1 mg, k 2, including display resolution; combine independent reference U/k at reading time; total expanded U must not exceed 0.5 mg (the error-limit halfwidth); error limits -0.5 to +0.5 mg; point 100000 mg.",
      "Reply virtual for a deterministic fictional simulation (the default instrument), or paste the signed bench-bridge envelope from a stable recorded line. Reply no to stop.",
      `Challenge: ${session.bench.challenge}.`,
      "A recorded reading produces an unsaved preview and a proposal only; a virtual reading is a preview only. A person with Edit permission must accept it in Forge. computed evidence; disposition by a qualified person",
    ].join("\n");
  }

  private async receiveBench(
    bus: ExecutionEventBus,
    session: Session,
    answer: string,
  ): Promise<void> {
    let reading: BenchReading;
    try {
      reading = /^\s*virtual\s*$/i.test(answer)
        ? virtualReading(session.bench!.challenge, new Date().toISOString())
        : this.verifyBench(answer);
      if (
        reading.challenge !== session.bench!.challenge ||
        reading.instrumentId !== "BAL-01" ||
        reading.referenceId !== "REF-B"
      )
        throw new Error("Reading does not match the waiting check.");
      const age = Date.now() - Date.parse(reading.at);
      if (age > 120000 || age < -5000)
        throw new Error("Reading time is outside the 120-second window.");
    } catch (error) {
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_INPUT_REQUIRED,
        `${error instanceof Error ? error.message : "Invalid bench reading."}\n${session.question}`,
      );
      return;
    }
    const snapshot = session.bench!.snapshot;
    const projectId = session.notebook!.settings.projectId;
    if (!(await this.loadLab(bus, session, undefined, projectId))) return;
    if (canonical(session.notebook) !== snapshot) {
      this.askBench(session);
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_INPUT_REQUIRED,
        `The notebook changed. Take a fresh reading for the current records.\n${session.question}`,
      );
      return;
    }
    const notebook = session.notebook!;
    try {
      const instrument = notebook.lab.instruments.find(
        (item) => item.id === reading.instrumentId,
      );
      const reference = notebook.lab.instruments.find(
        (item) => item.id === reading.referenceId,
      );
      if (
        !instrument ||
        instrument.kind !== "instrument" ||
        instrument.unit !== "mg" ||
        instrument.resolution !== 0.1 ||
        !reference ||
        reference.kind !== "standard" ||
        reference.unit !== "mg" ||
        reference.nominal !== 100000
      )
        throw new Error(
          "The notebook does not match the declared BAL-01 / REF-B check spec.",
        );
      const parsed = parseWeightLine(
        reading.protocol === "mt-sics" ? "mt-sics" : "generic",
        reading.line,
      );
      const indication = convert(parsed.value, parsed.unit, instrument.unit);
      if (indication === undefined || !Number.isFinite(indication))
        throw new Error(
          "Reading unit cannot be converted to the instrument unit.",
        );
      const increments = indication / instrument.resolution;
      if (
        !Number.isFinite(increments) ||
        Math.abs(increments - Math.round(increments)) > 1e-6
      )
        throw new Error(
          "Reading is finer than the declared BAL-01 resolution.",
        );
      const referenceCheck = measurementCheck(
        notebook,
        reference.id,
        reading.at,
      );
      if (referenceCheck.reasons.length)
        throw new Error(
          `Cannot use reference ${reference.id}: ${referenceCheck.reasons.join(" ")}`,
        );
      const calibrations = notebook.lab.calibrations.filter(
        (row) => row.instrumentId === reference.id,
      );
      const latestTime = Math.max(
        ...calibrations
          .filter((row) => Date.parse(row.at) <= Date.parse(reading.at))
          .map((row) => Date.parse(row.at)),
      );
      const latest = calibrations.filter(
        (row) => Date.parse(row.at) === latestTime,
      );
      if (
        latest.length !== 1 ||
        latest[0].standardId !== undefined ||
        latest[0].adjusted !== false ||
        calibrations.some(
          (row) => Date.parse(row.at) > Date.parse(reading.at),
        ) ||
        notebook.lab.checks?.some(
          (row) =>
            row.instrumentId === reference.id &&
            Date.parse(row.at) >= latestTime,
        )
      )
        throw new Error(
          `Cannot resolve reference ${reference.id}: a unique direct, unadjusted calibration without later calibrations or reference checks is required.`,
        );
      const calibration = latest[0];
      const referenceK = calibration.k ?? 2;
      const calibratedLoad = reference.nominal + calibration.asFound;
      const combinedU =
        2 * Math.hypot(0.1 / 2, calibration.asFoundU / referenceK);
      if (!Number.isFinite(combinedU) || combinedU > 0.5)
        throw new Error(
          `Combined check uncertainty exceeds the declared fictional screening ceiling of 0.5 mg; reference ${calibration.id} has U ${calibration.asFoundU} mg at k ${referenceK}.`,
        );
      const proposal = {
        instrumentId: reading.instrumentId,
        referenceId: reading.referenceId,
        at: reading.at,
        value: Number((indication - calibratedLoad).toFixed(9)),
        source: `${reading.protocol === "virtual" ? "virtual (fictional simulation)" : `${reading.protocol} stable recorded line`}; declared fictional BAL-01 / REF-B screening spec; assigned 100000 mg; reference ${calibration.id} at ${calibration.at}, calibrated load ${calibratedLoad} mg (deviation ${calibration.asFound} mg), reference expanded U ${calibration.asFoundU} mg at k ${referenceK}; reference stability assumed until reading time ${reading.at}; indication expanded U 0.1 mg at k 2 includes display resolution; independent components, combined U = 2 * hypot(0.1 / 2, reference U / reference k) = ${combinedU} mg at k 2; screening ceiling U 0.5 mg, limits -0.5 to +0.5 mg${referenceCheck.missingExpiry.length ? "; reference expiry not recorded, no calibration interval assumed" : ""}`,
        U: combinedU,
        k: 2,
        lower: -0.5,
        upper: 0.5,
        point: 100000,
      };
      const check = { id: `BENCH-${session.task.id}`, ...proposal };
      const previews = notebook.lab.calibrations
        .filter(
          (row) =>
            row.result === "fail" ||
            notebook.statuses?.some(
              (status) =>
                status.kind === "calibration" &&
                status.id === row.id &&
                status.status.toLowerCase() === "failed",
            ),
        )
        .map((calibration) => {
          const before = reportForCalibration(
            notebook.lab,
            calibration,
            notebook.settings.policy,
          );
          const after = reportForCalibration(
            {
              ...notebook.lab,
              checks: [...(notebook.lab.checks ?? []), check],
            },
            calibration,
            notebook.settings.policy,
          );
          const narrowed = after.results.filter((row) => {
            const previous = before.results.find(
              (value) => value.measurementId === row.measurementId,
            );
            const width = (values: [number, number]) => values[1] - values[0];
            return (
              previous &&
              width(row.models[notebook.settings.policy].interval) <
                width(previous.models[notebook.settings.policy].interval)
            );
          }).length;
          return [
            `${calibration.id}, saved policy ${notebook.settings.policy}. Before: ${summaryLine(before)} After: ${summaryLine(after)} Intervals narrowed for ${narrowed} rows; other intervals or verdicts may be unchanged or indeterminate.`,
            evidence(
              after,
              notebook.lab.instruments.find(
                (item) => item.id === calibration.instrumentId,
              )!.unit,
            ),
          ].join("\n");
        });
      if (!previews.length)
        throw new Error(
          "No failed calibration is available for a check preview.",
        );
      let posting =
        "No proposal written (write-back disabled by settings or Space Instructions).";
      if (reading.protocol === "virtual")
        posting =
          "Virtual reading: preview only. No proposal was written, so a simulated value can never be accepted as evidence.";
      else if (
        session.writeBackMode === "system" &&
        !/(?:do not|don't|never)\s+(?:post|comment|write)|read[- ]only|no\s+(?:comments|write.?back)/i.test(
          session.contextEvidence,
        )
      ) {
        const issueId = notebook.instrumentIssueIds?.[reading.instrumentId];
        if (!issueId || !session.apiBaseUrl || !session.systemToken)
          throw new Error(
            "Verified instrument mapping and a fresh system token are required to propose a check.",
          );
        const readerToken = await this.reader(session);
        await this.requirePermission(session, ["EDIT_ISSUES"], { issueId });
        const jira = new Jira(async (path, options) =>
          this.options.fetchImpl(
            `${session.apiBaseUrl!.replace(/\/$/, "")}${path}`,
            {
              ...options,
              headers: {
                ...options.headers,
                Authorization: `Bearer ${readerToken}`,
              },
            },
          ),
        );
        const current = await jira.issue(issueId);
        const record = parseRecord(current.properties?.asfound);
        if (
          current.fields.project.id !== projectId ||
          record.kind !== "instrument" ||
          record.data.id !== reading.instrumentId ||
          canonical(record.data) !== canonical(instrument)
        )
          throw new Error(
            "The proposal instrument mapping changed. Retry with a fresh reading.",
          );
        if (await this.wasCanceled(session)) return;
        if (
          this.options.taskStore instanceof DurableTaskStore &&
          session.namespace &&
          this.options.taskStore.getNotebookRevision(
            session.namespace,
            projectId,
          ) !== notebook.revision
        )
          throw new Error(
            "The notebook registration changed before the proposal. Retry with a fresh reading.",
          );
        const response = await this.options.fetchImpl(
          `${session.apiBaseUrl.replace(/\/$/, "")}/rest/api/3/issue/${encodeURIComponent(issueId)}/properties/asfound-check-proposal`,
          {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${session.systemToken}`,
            },
            body: JSON.stringify(proposal),
          },
        );
        if (!response.ok)
          throw new Error(
            `Jira proposal property returned HTTP ${response.status}.`,
          );
        if (await this.wasCanceled(session)) return;
        await new Jira(async (path, options) =>
          this.options.fetchImpl(
            `${session.apiBaseUrl!.replace(/\/$/, "")}${path}`,
            {
              ...options,
              headers: {
                ...options.headers,
                Authorization: `Bearer ${session.systemToken}`,
              },
            },
          ),
        ).addLabel(issueId, "asfound-check-proposed");
        posting =
          "Check proposal written on the instrument item. A person with Edit permission must accept it in Forge; the check is not saved in the notebook.";
      }
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_COMPLETED,
        [
          "Check preview — not saved. computed evidence; disposition by a qualified person",
          JSON.stringify(proposal),
          ...previews,
          posting,
        ].join("\n\n"),
      );
    } catch (error) {
      if (await this.wasCanceled(session)) return;
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_FAILED,
        `Cannot preview or propose the check: ${error instanceof Error ? error.message : "invalid check"}. Any proposal property already written remains unaccepted; retry the task to finish its label.`,
      );
    }
  }

  private async loadLab(
    bus: ExecutionEventBus,
    session: Session,
    issueKey?: string,
    projectId?: string,
  ): Promise<boolean> {
    if (!this.options.loadNotebook) return true;
    try {
      const token = await this.reader(session);
      const notebook = await this.options.loadNotebook(
        this.options.fetchImpl,
        session.apiBaseUrl!,
        token,
        issueKey,
        (projectId, revision) => {
          if (
            this.options.taskStore instanceof DurableTaskStore &&
            session.namespace &&
            this.options.taskStore.getNotebookRevision(
              session.namespace,
              projectId,
            ) !== revision
          )
            throw new Error(
              "The notebook revision has not been authenticated by Forge. Save the lab settings or finish Create sample lab and retry.",
            );
        },
        projectId,
        this.options.taskStore instanceof DurableTaskStore && session.namespace
          ? (project) =>
              (this.options.taskStore as DurableTaskStore).getNotebookAnchor(
                session.namespace!,
                project,
              )
          : undefined,
        this.options.taskStore instanceof DurableTaskStore && session.namespace
          ? (project, revision) =>
              (this.options.taskStore as DurableTaskStore).getNotebookOnsets(
                session.namespace!,
                project,
                revision,
              )
          : undefined,
      );
      if (!notebook) return true;
      if (session.canceled) return false;
      if (
        this.options.taskStore instanceof DurableTaskStore &&
        session.namespace &&
        this.options.taskStore.getNotebookRevision(
          session.namespace,
          notebook.settings.projectId,
        ) !== notebook.revision
      )
        throw new Error(
          "The notebook revision has not been authenticated by Forge. Save the lab settings or finish Create sample lab and retry.",
        );
      session.notebook = notebook;
      session.policy = notebook.settings.policy;
      session.writeBackMode = notebook.settings.writeBack;
      if (session.store !== this.options.store) session.store.close();
      session.store = new LabStore(":memory:", { seedSample: false });
      session.store.setLab(session.cloudId, notebook.lab);
      return true;
    } catch (error) {
      if (session.canceled) return false;
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_FAILED,
        error instanceof AccessRefusal || error instanceof NotebookAccessError
          ? error.message
          : `Cannot read the Jira lab notebook: ${error instanceof Error ? error.message : "invalid notebook"}`,
      );
      return false;
    }
  }

  private async checkMeasurement(
    bus: ExecutionEventBus,
    session: Session,
  ): Promise<void> {
    const notebook = session.notebook;
    const instrumentId = session.measurementInstrumentId;
    if (!notebook || !instrumentId)
      throw new Error("Missing measurement task records.");
    try {
      const checkedAt = new Date().toISOString();
      const { reasons, missingExpiry, calibrationEvidence } = measurementCheck(
        notebook,
        instrumentId,
        checkedAt,
      );
      if (!reasons.length) {
        await this.publishStatus(
          bus,
          session,
          TaskState.TASK_STATE_COMPLETED,
          [
            `No refusal condition found in the current records for ${instrumentId}.`,
            ...(missingExpiry.length
              ? [
                  `No expiry recorded for ${missingExpiry.join(", ")}; no calibration interval was assumed.`,
                ]
              : []),
            "No measurement was taken; this task has no instrument reading.",
          ].join(" "),
        );
        return;
      }
      session.phase = "running";
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_WORKING,
        "Checking calibration evidence before declining this measurement.",
      );
      const headline = `Measurement declined: ${reasons.join(" ")}`;
      const marker = `asfound-refusal ${digest(canonical({ instrumentId, reasons, revision: notebook.revision }))} context ${digest(session.contextEvidence)}`;
      const proof = [
        `No measurement was taken with ${instrumentId}.`,
        "computed evidence; disposition by a qualified person",
        `Jira notebook revision ${notebook.revision}.`,
        `Instrument records checked at ${checkedAt}.`,
        ...calibrationEvidence,
        ...(missingExpiry.length
          ? [
              `No expiry recorded for ${missingExpiry.join(", ")}; no calibration interval was assumed.`,
            ]
          : []),
        session.contextEvidence,
        marker,
      ]
        .filter(Boolean)
        .join("\n");
      let posting =
        "No work item comment written (write-back disabled by the site settings or Space Instructions).";
      if (
        session.writeBackMode === "system" &&
        !/(?:do not|don't|never)\s+(?:post|comment|write)|read[- ]only|no\s+(?:comments|write.?back)/i.test(
          session.contextEvidence,
        )
      ) {
        if (!session.systemToken || !session.apiBaseUrl || !session.issueKey)
          throw new Error(
            "A fresh system token is required to post the measurement refusal.",
          );
        await this.requirePermission(session, ["ADD_COMMENTS"], {
          issueKey: session.issueKey,
        });
        const key = `${session.namespace}:${session.issueKey}`;
        const previous = this.writeBacks.get(key) ?? Promise.resolve();
        let release = () => {};
        const current = new Promise<void>((resolve) => {
          release = resolve;
        });
        this.writeBacks.set(key, current);
        await previous;
        try {
          if (await this.wasCanceled(session)) return;
          session.commentFinder ??= createEvidenceCommentFinder(
            this.options.fetchImpl,
            session.apiBaseUrl,
            session.systemToken,
          );
          const found = await session.commentFinder(session.issueKey, marker);
          if (await this.wasCanceled(session)) return;
          if (
            this.options.taskStore instanceof DurableTaskStore &&
            session.namespace &&
            this.options.taskStore.getNotebookRevision(
              session.namespace,
              notebook.settings.projectId,
            ) !== notebook.revision
          )
            throw new Error(
              "The site configuration changed before write-back. Retry the task.",
            );
          const claimKey = `refusal-post:${session.issueKey}`;
          const claimHash = digest(marker);
          if (found) {
            if (
              this.options.taskStore instanceof DurableTaskStore &&
              session.namespace
            )
              this.options.taskStore.acknowledgeHash(
                session.namespace,
                claimKey,
                claimHash,
              );
            posting =
              "Already posted with this refusal evidence; no duplicate comment written.";
          } else {
            if (
              !(this.options.taskStore instanceof DurableTaskStore) ||
              !session.namespace
            )
              throw new Error(
                "Durable measurement refusal posting is unavailable.",
              );
            if (
              !this.options.taskStore.saveHash(
                session.namespace,
                claimKey,
                claimHash,
              )
            )
              throw new Error(
                "A measurement refusal POST is pending recovery. Retry after its app comment becomes visible; no duplicate comment written.",
              );
            const results = await this.writeBack(session, headline, proof);
            const result = results[0];
            if (result?.ok)
              this.options.taskStore.acknowledgeHash(
                session.namespace,
                claimKey,
                claimHash,
              );
            else if (
              result &&
              !result.ok &&
              result.status >= 400 &&
              result.status < 500 &&
              result.status !== 408
            )
              this.options.taskStore.removeHash(
                session.namespace,
                claimKey,
                claimHash,
              );
            if (await this.wasCanceled(session)) return;
            if (!result?.ok)
              throw new Error(
                `Jira app comment returned HTTP ${result?.status ?? 0}. Retry with a fresh system token.`,
              );
            posting = `Posted on ${session.issueKey} as the app (system token).`;
          }
        } finally {
          release();
          if (this.writeBacks.get(key) === current) this.writeBacks.delete(key);
        }
      }
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_COMPLETED,
        [headline, proof, posting].join("\n\n"),
      );
    } catch (error) {
      if (await this.wasCanceled(session)) return;
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_FAILED,
        `Cannot check or post the measurement refusal: ${error instanceof Error ? error.message : "invalid calibration evidence"}`,
      );
    }
  }

  private contextKey(session: Session): string {
    return `${session.namespace ?? ""}:${session.actor ?? ""}:${session.task.contextId}`;
  }

  /** The person's own token, confirmed by Jira as the signed principal. Evidence is never read any other way. */
  private async reader(session: Session): Promise<string> {
    const token = session.userToken;
    if (!token || !session.principal || !session.apiBaseUrl)
      throw new AccessRefusal(NO_READER);
    if (session.verifiedReader === token) return token;
    interface Who {
      accountId?: unknown;
      accountType?: unknown;
    }
    let who = null as Who | null;
    try {
      const response = await this.options.fetchImpl(
        `${session.apiBaseUrl.replace(/\/$/, "")}/rest/api/3/myself`,
        {
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${token}`,
          },
        },
      );
      if (response.ok) who = (await response.json()) as Who | null;
    } catch {
      who = null;
    }
    if (
      !who ||
      who.accountType === "app" ||
      who.accountId !== session.principal
    )
      throw new AccessRefusal(NO_READER);
    session.verifiedReader = token;
    return token;
  }

  /** Writes go out as the app, so the person must hold the permission themselves. */
  private async requirePermission(
    session: Session,
    permissions: string[],
    target: { issueKey?: string; issueId?: string },
  ): Promise<void> {
    const token = await this.reader(session);
    const query = new URLSearchParams({ permissions: permissions.join(",") });
    if (target.issueId) query.set("issueId", target.issueId);
    else if (target.issueKey) query.set("issueKey", target.issueKey);
    else throw new AccessRefusal(NOT_PERMITTED);
    let granted: Record<string, { havePermission?: unknown }> | undefined;
    try {
      const response = await this.options.fetchImpl(
        `${session.apiBaseUrl!.replace(/\/$/, "")}/rest/api/3/mypermissions?${query}`,
        {
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${token}`,
          },
        },
      );
      if (response.ok)
        granted = (
          (await response.json()) as {
            permissions?: Record<string, { havePermission?: unknown }>;
          }
        ).permissions;
    } catch {
      granted = undefined;
    }
    if (!permissions.every((name) => granted?.[name]?.havePermission === true))
      throw new AccessRefusal(NOT_PERMITTED);
  }

  private async wasCanceled(session: Session): Promise<boolean> {
    if (session.canceled) return true;
    const stored = await this.options.taskStore.load(
      session.task.id,
      session.ctx,
    );
    if (stored?.status?.state !== TaskState.TASK_STATE_CANCELED) return false;
    session.canceled = true;
    session.task.status = stored.status;
    if (session.store !== this.options.store) session.store.close();
    this.sessions.delete(session.task.id);
    if (this.activeByContext.get(this.contextKey(session)) === session.task.id)
      this.activeByContext.delete(this.contextKey(session));
    session.finish();
    return true;
  }

  private async runStructured(
    bus: ExecutionEventBus,
    session: Session,
    approved = false,
  ): Promise<void> {
    const notebook = session.notebook;
    if (!notebook?.calibration) {
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_FAILED,
        "The failed Calibration is missing from the Jira notebook.",
      );
      return;
    }
    if (/Space Instructions/i.test(session.contextEvidence) && !approved) {
      session.phase = "confirm";
      session.question = `${session.contextEvidence}\nConfirm these Space Instructions have been satisfied before the look-back runs (yes/no). The engine uses the recorded decision rules and does not infer a procedure from prose.`;
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_INPUT_REQUIRED,
        session.question,
      );
      return;
    }
    session.phase = "running";
    await this.publishStatus(
      bus,
      session,
      TaskState.TASK_STATE_WORKING,
      "Reading the linked Jira notebook and computing the look-back.",
    );
    try {
      if (await this.wasCanceled(session)) return;
      const report = reportForCalibration(
        notebook.lab,
        notebook.calibration.data,
        notebook.settings.policy,
      );
      const item = notebook.lab.instruments.find(
        (entry) => entry.id === report.failure.instrumentId,
      );
      if (!item) throw new Error("The calibration instrument is missing.");
      const lookBackLine = `look-back ${report.hash}`;
      const proof = [
        evidence(report, item.unit),
        session.contextEvidence,
        lookBackLine,
      ]
        .filter(Boolean)
        .join("\n\n");
      const readOnly =
        /(?:do not|don't|never)\s+(?:post|comment|write)|read[- ]only|no\s+(?:comments|write.?back)/i.test(
          session.contextEvidence,
        );
      const headline = `${AGENT_NAME}: ${summaryLine(report)} ${shippedLine(report)}`;
      let posting =
        "No work item comment written (write-back disabled by the site settings or Space Instructions).";
      if (
        !readOnly &&
        session.writeBackMode === "system" &&
        session.issueKey &&
        session.apiBaseUrl &&
        session.systemToken
      ) {
        if (
          !(this.options.taskStore instanceof DurableTaskStore) ||
          !session.namespace ||
          !notebook.issueId
        )
          throw new Error("Durable verified evidence handoff is unavailable.");
        // The permission check is a network call, so cancellation and the
        // revision pin are checked after it, directly before the write.
        await this.requirePermission(
          session,
          ["EDIT_ISSUES", "ADD_COMMENTS"],
          { issueId: notebook.issueId },
        );
        if (await this.wasCanceled(session)) return;
        if (
          this.options.taskStore.getNotebookRevision(
            session.namespace,
            notebook.settings.projectId,
          ) !== notebook.revision
        )
          throw new Error(
            "The site configuration changed before write-back. Retry the task.",
          );
        const handoff = parseLargeHandoff({
          version: 1,
          issueId: notebook.issueId,
          hash: report.hash,
          revision: notebook.revision,
          body: renderEvidenceComment({
            headline,
            evidence: report.pinnedOnset
              ? [
                  "computed evidence; disposition by a qualified person",
                  "This assessment uses a saved onset. Read its full evidence in an authorized task with access to the onset source.",
                  lookBackLine,
                ].join("\n")
              : proof,
            confirmedBy: session.confirmedBy,
          }),
        });
        const receipt = handoffReceipt(handoff);
        this.options.taskStore.saveHash(
          session.namespace,
          `evidence-receipts:${notebook.issueId}`,
          receipt,
        );
        await putEvidenceHandoff(
          this.options.fetchImpl,
          session.apiBaseUrl,
          session.systemToken,
          handoff,
        );
        posting = `Evidence queued for Forge on ${session.issueKey}; Forge owns the look-back comment.`;
      }
      if (await this.wasCanceled(session)) return;
      if (
        this.options.taskStore instanceof DurableTaskStore &&
        session.namespace
      )
        this.options.taskStore.saveHash(
          session.namespace,
          session.issueKey ?? session.task.id,
          report.hash,
        );
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_COMPLETED,
        [summaryLine(report), shippedLine(report), "", proof, "", posting].join(
          "\n",
        ),
      );
    } catch (error) {
      if (await this.wasCanceled(session)) return;
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_FAILED,
        `Cannot run the look-back: ${error instanceof Error ? error.message : "invalid calibration evidence"}`,
      );
    }
  }

  private async prepareFailure(
    bus: ExecutionEventBus,
    session: Session,
    request: { text: string; created?: string; readError?: string },
    selectedId?: string,
  ): Promise<void> {
    const key = session.issueKey ?? `chat-${session.task.id}`;
    session.pendingRequest = request;
    const lab = session.store.labWithout(session.cloudId, key);
    const parsed = parseFailure(request.text, lab.instruments, selectedId);
    if (!request.readError && parsed.kind === "ambiguous-instrument") {
      session.phase = "select-instrument";
      session.selection = { ...request, ids: parsed.ids };
      session.question = `Which instrument failed? Reply with one id: ${parsed.ids.join(", ")}, or "no" to stop. The as-found values will be kept for your confirmation.`;
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_INPUT_REQUIRED,
        session.question,
      );
      return;
    }
    if (!request.readError && parsed.kind === "ambiguous-values") {
      session.phase = "select-clause";
      session.selection = {
        ...request,
        ids: [parsed.instrumentId],
        clauses: parsed.clauses,
      };
      session.question = `${parsed.instrumentId} appears in more than one failure with different values: ${parsed.clauses.map((clause, i) => `${i + 1}. "${clause}"`).join("; ")}. Reply with the number of the one to use, or "no" to stop.`;
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_INPUT_REQUIRED,
        session.question,
      );
      return;
    }
    if (request.readError || parsed.kind !== "failure") {
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_COMPLETED,
        request.readError
          ? `Could not read ${session.issueKey} (${request.readError}), so I could not check it for a failed calibration.`
          : notFailureReply(parsed, lab),
      );
      return;
    }
    try {
      validateCalibrations(lab);
    } catch (error) {
      await this.failOnRecord(bus, session, error);
      return;
    }
    const { date } = parsed.request;
    const at = date ?? request.created ?? session.requestedAt;
    const dateSource = date
      ? "as written"
      : request.created
        ? "work item created"
        : "time of the request";
    const refusal =
      Date.parse(at) > Date.now() + 14 * 3_600_000
        ? `The as-found date ${at.slice(0, 10)} is in the future. Correct it and try again.`
        : session.policy === "linear" && dateSource === "time of the request"
          ? `The linear policy needs the date the as-found was taken. Add it as "on YYYY-MM-DD", e.g. "REF-100G failed calibration on 2026-11-02, as-found +0.80 mg ± 0.10 mg".`
          : undefined;
    if (refusal) {
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_COMPLETED,
        refusal,
      );
      return;
    }
    session.failure = {
      instrumentId: parsed.request.instrumentId,
      at,
      dateSource,
      asFound: parsed.request.asFound,
      asFoundU: parsed.request.asFoundU,
      point: parsed.request.point,
    };
    const item = lab.instruments.find(
      (i) => i.id === parsed.request.instrumentId,
    ) as Instrument;
    session.unit = item.unit;
    const failure = session.failure;
    session.openFailures = session.store.openFailures(
      session.cloudId,
      key,
      failure,
    );
    session.ask = () => {
      const replacing = session.openFailures.map((o) => o.key);
      const others = session.store.knownStates(
        session.cloudId,
        key,
        failure,
        session.policy,
        replacing,
      );
      return (
        confirmQuestion(
          failure,
          item,
          session.policy,
          parsed.request.quoted,
          [
            ...contextNotes(
              session.store.labWithout(session.cloudId, key, replacing),
              failure,
              key,
              session.store.recorded(session.cloudId, key),
            ),
            ...(others.length
              ? [
                  `Failures recorded for other items are used as known states and change this result: ${others.map(recordedAs).join("; ")}.`,
                ]
              : []),
          ],
          session.openFailures,
        ) +
        (session.contextEvidence
          ? `\n${session.contextEvidence}\nConfirm the Space Instructions have been satisfied; the recorded decision rules remain authoritative.`
          : "")
      );
    };
    try {
      session.question = session.ask();
    } catch (error) {
      await this.failOnRecord(bus, session, error);
      return;
    }
    await this.publishStatus(
      bus,
      session,
      TaskState.TASK_STATE_INPUT_REQUIRED,
      session.question,
    );
  }

  /** Trigger messages carry only the work item title, so read the work item itself. */
  private async requestText(
    session: Session,
    chat: string,
  ): Promise<{
    text: string;
    created?: string;
    readError?: string;
    record?: unknown;
    statusName?: string;
    projectId?: string;
  }> {
    if (!session.issueKey) return { text: chat };
    let token: string;
    try {
      token = await this.reader(session);
    } catch (error) {
      if (!(error instanceof AccessRefusal)) throw error;
      return { text: chat, readError: error.message };
    }
    const issue = await getIssue(
      this.options.fetchImpl,
      session.apiBaseUrl as string,
      token,
      session.issueKey,
    );
    this.options.log({
      event: "issue.read",
      taskId: session.task.id,
      status: issue.status,
      ok: issue.ok,
    });
    if (!issue.ok)
      return {
        text: chat,
        readError: [401, 403, 404].includes(issue.status)
          ? UNAVAILABLE
          : `HTTP ${issue.status}${issue.error ? `: ${issue.error}` : ""}`,
      };
    return {
      text: [issue.summary ?? "", issue.description ?? ""].join("\n"),
      ...(issue.asfound !== undefined ? { record: issue.asfound } : {}),
      statusName: issue.statusName,
      projectId: issue.projectId,
      created: issue.created
        ? new Date(issue.created).toISOString()
        : undefined,
    };
  }

  private async runLookBack(
    bus: ExecutionEventBus,
    session: Session,
    replace: boolean,
  ): Promise<void> {
    if (session.canceled) return;
    const failure = session.failure as Failure;
    const unit = session.unit as string;
    const key = session.issueKey ?? `chat-${session.task.id}`;
    let recorded: RecordedLookBack;
    let rests: OpenFailure[];
    try {
      recorded = session.store.recordFailure(
        session.cloudId,
        key,
        failure,
        session.policy,
        { replace },
      );
      rests = session.store.knownStates(
        session.cloudId,
        key,
        failure,
        session.policy,
      );
    } catch (error) {
      await this.failOnRecord(bus, session, error);
      return;
    }
    const { report, replayed, repeat, superseded, replaced, stale } = recorded;
    for (const exposure of report.exposures) {
      if (session.canceled) return;
      const count = exposure.measurements;
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_WORKING,
        `Re-judged ${exposure.path.join(" -> ")}: ${count} measurement${count === 1 ? "" : "s"} in its suspect window.`,
      );
    }
    if (session.canceled) return;

    const summary = summaryLine(report);
    const shipped = shippedLine(report);
    const proof = [evidence(report, unit), session.contextEvidence]
      .filter(Boolean)
      .join("\n\n");
    const notes = [
      ...(rests.length
        ? [
            `This result also rests on as-founds recorded elsewhere, which govern the readings up to their dates: ${rests.map(recordedAs).join("; ")}.`,
          ]
        : []),
      ...(replayed
        ? [`Replayed the look-back already recorded for ${key} (same hash).`]
        : []),
      ...(superseded
        ? [
            `This supersedes the earlier look-back for ${key} (${superseded.failure.instrumentId} as-found ${signed(superseded.failure.asFound)} on ${superseded.failure.at.slice(0, 10)}, policy ${superseded.policy}), which stays on record.`,
          ]
        : []),
      ...replaced.map(
        (o) =>
          `This replaces the failure recorded under ${recordedAs(o)}, which stays on record as superseded${o.key.startsWith("chat-") ? "" : `; any comment already posted on ${o.key} still shows the old result`}.`,
      ),
      ...(stale.length
        ? [
            `These look-backs no longer match the lab and should be run again: ${stale.map((k) => (k.startsWith("chat-") ? "an earlier Rovo chat (enter it again in chat and reply replace)" : k)).join(", ")}.`,
          ]
        : []),
    ];
    const writeBack =
      replayed || repeat
        ? []
        : await this.writeBack(
            session,
            [`${AGENT_NAME}: ${summary} ${shipped}`, ...notes].join(" "),
            proof,
          );
    if (session.canceled) return;
    const writeBackLines = writeBack.length
      ? writeBack.map((r) =>
          r.ok
            ? `Posted on ${session.issueKey} as ${r.authorDisplayName ?? "the app"} (${r.tokenKind} token).`
            : `Posting on ${session.issueKey} with the ${r.tokenKind} token failed: HTTP ${r.status} ${r.error ?? ""}`.trim(),
        )
      : [
          !session.issueKey
            ? "No work item in this context, so no comment written."
            : replayed || repeat
              ? `Already posted on ${session.issueKey}${repeat ? " with this hash" : ""}, so not posted again.`
              : "No work item comment written (no token or write-back disabled).",
        ];
    const final = [
      summary,
      shipped,
      ...notes,
      "",
      "<details>",
      "<summary>Evidence</summary>",
      "",
      "```",
      proof,
      "```",
      "</details>",
      "",
      ...writeBackLines,
    ].join("\n");
    await this.publishStatus(
      bus,
      session,
      TaskState.TASK_STATE_COMPLETED,
      final,
    );
  }

  private async writeBack(
    session: Session,
    headline: string,
    proof: string,
  ): Promise<CommentResult[]> {
    const { fetchImpl, log } = this.options;
    const { writeBackMode } = session;
    if (
      /(?:do not|don't|never)\s+(?:post|comment|write)|read[- ]only|no\s+(?:comments|write.?back)/i.test(
        session.contextEvidence,
      )
    )
      return [];
    if (!session.issueKey || !session.apiBaseUrl || writeBackMode === "none")
      return [];
    const kinds: TokenKind[] =
      writeBackMode === "both" ? ["user", "system"] : [writeBackMode];
    const results: CommentResult[] = [];
    for (const kind of kinds) {
      const token = kind === "user" ? session.userToken : session.systemToken;
      if (kind === "system") {
        try {
          await this.requirePermission(session, ["ADD_COMMENTS"], {
            issueKey: session.issueKey,
          });
        } catch (error) {
          if (!(error instanceof AccessRefusal)) throw error;
          results.push({
            tokenKind: kind,
            status: 403,
            ok: false,
            error: error.message,
          });
          continue;
        }
      }
      if (!token) {
        results.push({
          tokenKind: kind,
          status: 0,
          ok: false,
          error: `no x-forge-oauth-${kind} header was received`,
        });
        continue;
      }
      results.push(
        await postComment(
          fetchImpl,
          session.apiBaseUrl,
          token,
          kind,
          session.issueKey,
          headline,
          proof,
          session.confirmedBy,
        ),
      );
    }
    for (const result of results) {
      log({
        event: "writeback",
        taskId: session.task.id,
        tokenKind: result.tokenKind,
        status: result.status,
        ok: result.ok,
      });
    }
    return results;
  }

  /** A lab record the engine cannot follow ends the task, so a corrected retry starts a new one. */
  private async failOnRecord(
    bus: ExecutionEventBus,
    session: Session,
    error: unknown,
  ): Promise<void> {
    if (!(error instanceof CalibrationError)) throw error;
    await this.publishStatus(
      bus,
      session,
      TaskState.TASK_STATE_FAILED,
      `Cannot run the look-back: ${error.message}. Correct the calibration record and try again.`,
    );
  }

  private agentMessage(session: Session, text: string): Message {
    return {
      messageId: crypto.randomUUID(),
      contextId: session.task.contextId,
      taskId: session.task.id,
      role: Role.ROLE_AGENT,
      parts: [textPart(text)],
      metadata: {},
      extensions: [],
      referenceTaskIds: [],
    };
  }

  /** A card for the open question, mirroring the replies executeTurn accepts. */
  private cardFor(session: Session): Card | undefined {
    const surfaceId = `asfound-${crypto.randomUUID()}`;
    const stop = { label: "Stop", value: "no" };
    const approval = (id: string, name: string, description: string): Card => ({
      kind: "approval",
      surfaceId,
      tool: { id, name, description },
    });
    const lookBack = approval(
      "run-look-back",
      "Run the look-back",
      "Re-judge every measurement the failed calibration touched and post the evidence on the work item.",
    );
    if (session.requiredContextHash || session.phase === "reenter-chat")
      return undefined;
    if (session.bench)
      return {
        kind: "choice",
        surfaceId,
        label: "BAL-01 as-found check",
        options: [
          { label: "Virtual reading (fictional simulation)", value: "virtual" },
          stop,
        ],
      };
    if (session.notebook?.calibration) return lookBack;
    if (session.measurementInstrumentId)
      return approval(
        "check-measurement",
        `Check ${session.measurementInstrumentId} records`,
        "Check the current instrument records for this measurement.",
      );
    if (session.phase === "select-instrument")
      return {
        kind: "choice",
        surfaceId,
        label: "Which instrument failed?",
        options: [
          ...(session.selection?.ids ?? []).map((id) => ({
            label: id,
            value: id,
          })),
          stop,
        ],
      };
    if (session.phase === "select-clause")
      return {
        kind: "choice",
        surfaceId,
        label: "Which failure to use?",
        options: [
          ...(session.selection?.clauses ?? []).map((clause, i) => ({
            label: `${i + 1}. ${clause}`,
            value: String(i + 1),
          })),
          stop,
        ],
      };
    if (session.phase === "confirm-reset")
      return approval(
        "reset-sample-lab",
        "Reset the sample lab",
        "Restore the starting data for this site and clear its recorded look-backs.",
      );
    if (!session.failure) return undefined;
    if (!session.openFailures.length) return lookBack;
    return {
      kind: "choice",
      surfaceId,
      label: "Another failure of this item is on record",
      options: [
        { label: "Replace the earlier record", value: "replace" },
        { label: "Add as a further as-found", value: "add" },
        stop,
      ],
    };
  }

  private setStatus(session: Session, state: TaskState, text: string): void {
    const message = this.agentMessage(session, text);
    session.card =
      state === TaskState.TASK_STATE_INPUT_REQUIRED && session.a2ui
        ? this.cardFor(session)
        : undefined;
    if (session.card) {
      message.parts.push(...cardParts(session.card));
      session.ctx.addActivatedExtension(A2UI_EXTENSION);
    }
    session.task.status = {
      state,
      message,
      timestamp: new Date().toISOString(),
    };
    this.options.log({
      event: "task.state",
      taskId: session.task.id,
      state: TaskState[state],
    });
    if (TERMINAL.includes(state)) {
      if (session.store !== this.options.store) session.store.close();
      this.sessions.delete(session.task.id);
      if (this.activeByContext.get(this.contextKey(session)) === session.task.id)
        this.activeByContext.delete(this.contextKey(session));
      session.finish();
    }
  }

  /** The SDK requires every execute() call to publish a Task event first. */
  private async publishTask(
    bus: ExecutionEventBus,
    session: Session,
    state?: TaskState,
    text?: string,
  ): Promise<void> {
    if (
      state !== TaskState.TASK_STATE_CANCELED &&
      (await this.wasCanceled(session))
    ) {
      bus.publish(AgentEvent.task(structuredClone(session.task)));
      return;
    }
    if (state !== undefined && text !== undefined)
      this.setStatus(session, state, text);
    this.persistContinuation(session);
    await this.options.taskStore.save(
      structuredClone(session.task),
      session.ctx,
    );
    bus.publish(AgentEvent.task(structuredClone(session.task)));
    await new Promise((resolve) => setImmediate(resolve));
  }

  /** Persists every update itself so GetTask stays current even if the SSE consumer has gone. */
  private async publishStatus(
    bus: ExecutionEventBus,
    session: Session,
    state: TaskState,
    text: string,
  ): Promise<void> {
    if (
      state !== TaskState.TASK_STATE_CANCELED &&
      (await this.wasCanceled(session))
    ) {
      bus.publish(AgentEvent.task(structuredClone(session.task)));
      return;
    }
    this.setStatus(session, state, text);
    this.persistContinuation(session);
    await this.options.taskStore.save(
      structuredClone(session.task),
      session.ctx,
    );
    bus.publish(
      AgentEvent.statusUpdate({
        taskId: session.task.id,
        contextId: session.task.contextId,
        status: structuredClone(session.task.status),
        metadata: {},
      }),
    );
    await new Promise((resolve) => setImmediate(resolve));
  }
}
