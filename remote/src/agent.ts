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
  type RequestContext,
  type ServerCallContext,
  type TaskStore,
} from "@a2a-js/sdk/server";
import { AGENT_NAME } from "./brand.js";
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
  getIssue,
  postComment,
  type TokenKind,
} from "./jira.js";
import type { Logger } from "./log.js";
import { evidence, shippedLine, summaryLine } from "./report.js";
import { type ParseResult, parseFailure } from "./request.js";
import type { LabStore, OpenFailure, RecordedLookBack } from "./store.js";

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
}

type Phase =
  | "select-instrument"
  | "select-clause"
  | "confirm"
  | "confirm-reset"
  | "running";

interface Session {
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
  /** Atlassian account that triggered the task. */
  userAccountId?: string;
  /** Atlassian account that answered yes. */
  confirmedBy?: string;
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
    if (part.content?.$case === "data")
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

export class AsFoundAgent implements AgentExecutor {
  private readonly sessions = new Map<string, Session>();
  /** contextId -> taskId of the one non-terminal task in that context. */
  private readonly activeByContext = new Map<string, string>();

  constructor(private readonly options: AgentOptions) {}

  activeTaskForContext(contextId: string): string | undefined {
    return this.activeByContext.get(contextId);
  }

  execute = async (
    rc: RequestContext,
    bus: ExecutionEventBus,
  ): Promise<void> => {
    const user =
      rc.context.user instanceof ForgeUser ? rc.context.user : undefined;
    const existing = this.sessions.get(rc.taskId);
    if (!existing) {
      await this.start(rc, bus, user);
      return;
    }
    existing.ctx = rc.context;
    if (user?.userToken) existing.userToken = user.userToken;
    if (user?.systemToken) existing.systemToken = user.systemToken;

    if (existing.phase === "running") {
      await this.publishTask(bus, existing);
      await existing.done;
      return;
    }

    const answer = messageText(rc.userMessage);
    await this.publishTask(
      bus,
      existing,
      TaskState.TASK_STATE_WORKING,
      `Received "${answer}".`,
    );
    const no = /^\W*no?\b/i.test(answer);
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
      if (yes) this.options.store.resetLab(existing.cloudId);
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
      const key = existing.issueKey ?? `chat-${existing.task.id}`;
      const seen = (open: OpenFailure[]) =>
        canonical(open.map((o) => [o.key, o.failure]));
      const openNow = this.options.store.openFailures(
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
      existing.confirmedBy =
        invocationData(rc.userMessage)?.userAccountId ??
        user?.fit.principal ??
        existing.userAccountId;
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
  };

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
  ): Promise<void> {
    const data = invocationData(rc.userMessage);
    let finish = () => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const session: Session = {
      phase: "confirm",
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
      issueKey: data?.issue?.fields?.key,
      openFailures: [],
      userAccountId: data?.userAccountId,
      cloudId: user?.fit.context?.cloudId ?? "",
      requestedAt: new Date().toISOString(),
      apiBaseUrl: user?.fit.app?.apiBaseUrl,
      userToken: user?.userToken,
      systemToken: user?.systemToken,
      canceled: false,
      done,
      finish,
    };
    this.sessions.set(rc.taskId, session);
    this.activeByContext.set(rc.contextId, rc.taskId);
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
      session.phase = "confirm-reset";
      const count = this.options.store.lookBackCount(session.cloudId);
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_INPUT_REQUIRED,
        `This restores the sample lab for this site and clears ${count} recorded look-back${count === 1 ? "" : "s"}. Reset? (yes/no)`,
      );
      return;
    }

    const request = await this.requestText(session, chat);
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
      await this.publishStatus(
        bus,
        session,
        TaskState.TASK_STATE_COMPLETED,
        failed
          ? `Read structured calibration ${record.data.id} on ${session.issueKey}. The Forge issue-update trigger and scheduled reconciliation process configured Jira lab records. This acknowledgement does not confirm that the look-back has completed. Check the work item's app comment for computed evidence.`
          : "This structured lab record is not a failed calibration, so no look-back was requested.",
      );
      return;
    }
    await this.prepareFailure(bus, session, request);
  }

  private async prepareFailure(
    bus: ExecutionEventBus,
    session: Session,
    request: { text: string; created?: string; readError?: string },
    selectedId?: string,
  ): Promise<void> {
    const key = session.issueKey ?? `chat-${session.task.id}`;
    const lab = this.options.store.labWithout(session.cloudId, key);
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
        : this.options.policy === "linear" &&
            dateSource === "time of the request"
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
    session.openFailures = this.options.store.openFailures(
      session.cloudId,
      key,
      failure,
    );
    session.ask = () => {
      const replacing = session.openFailures.map((o) => o.key);
      const others = this.options.store.knownStates(
        session.cloudId,
        key,
        failure,
        this.options.policy,
        replacing,
      );
      return confirmQuestion(
        failure,
        item,
        this.options.policy,
        parsed.request.quoted,
        [
          ...contextNotes(
            this.options.store.labWithout(session.cloudId, key, replacing),
            failure,
            key,
            this.options.store.recorded(session.cloudId, key),
          ),
          ...(others.length
            ? [
                `Failures recorded for other items are used as known states and change this result: ${others.map(recordedAs).join("; ")}.`,
              ]
            : []),
        ],
        session.openFailures,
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
  }> {
    if (!session.issueKey) return { text: chat };
    const token = session.systemToken ?? session.userToken;
    if (!session.apiBaseUrl || !token)
      return {
        text: chat,
        readError: "no API token or site address came with the request",
      };
    const issue = await getIssue(
      this.options.fetchImpl,
      session.apiBaseUrl,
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
        readError: `HTTP ${issue.status}${issue.error ? `: ${issue.error}` : ""}`,
      };
    if (issue.asfound !== undefined)
      return { text: "", record: issue.asfound, statusName: issue.statusName };
    return {
      text: [issue.summary ?? "", issue.description ?? ""].join("\n"),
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
    const failure = session.failure as Failure;
    const unit = session.unit as string;
    const key = session.issueKey ?? `chat-${session.task.id}`;
    let recorded: RecordedLookBack;
    let rests: OpenFailure[];
    try {
      recorded = this.options.store.recordFailure(
        session.cloudId,
        key,
        failure,
        this.options.policy,
        { replace, confirmedBy: session.confirmedBy },
      );
      rests = this.options.store.knownStates(
        session.cloudId,
        key,
        failure,
        this.options.policy,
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
    const proof = evidence(report, unit);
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
    const { writeBackMode, fetchImpl, log } = this.options;
    if (!session.issueKey || !session.apiBaseUrl || writeBackMode === "none")
      return [];
    const kinds: TokenKind[] =
      writeBackMode === "both" ? ["user", "system"] : [writeBackMode];
    const results: CommentResult[] = [];
    for (const kind of kinds) {
      const token = kind === "user" ? session.userToken : session.systemToken;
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

  private setStatus(session: Session, state: TaskState, text: string): void {
    session.task.status = {
      state,
      message: this.agentMessage(session, text),
      timestamp: new Date().toISOString(),
    };
    this.options.log({
      event: "task.state",
      taskId: session.task.id,
      state: TaskState[state],
    });
    if (TERMINAL.includes(state)) {
      this.sessions.delete(session.task.id);
      if (
        this.activeByContext.get(session.task.contextId) === session.task.id
      ) {
        this.activeByContext.delete(session.task.contextId);
      }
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
    if (state !== undefined && text !== undefined)
      this.setStatus(session, state, text);
    bus.publish(AgentEvent.task(structuredClone(session.task)));
    await new Promise((resolve) => setImmediate(resolve));
    await this.options.taskStore.save(
      structuredClone(session.task),
      session.ctx,
    );
  }

  /** Persists every update itself so GetTask stays current even if the SSE consumer has gone. */
  private async publishStatus(
    bus: ExecutionEventBus,
    session: Session,
    state: TaskState,
    text: string,
  ): Promise<void> {
    this.setStatus(session, state, text);
    bus.publish(
      AgentEvent.statusUpdate({
        taskId: session.task.id,
        contextId: session.task.contextId,
        status: structuredClone(session.task.status),
        metadata: {},
      }),
    );
    await new Promise((resolve) => setImmediate(resolve));
    await this.options.taskStore.save(
      structuredClone(session.task),
      session.ctx,
    );
  }
}
