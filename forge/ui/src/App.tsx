import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import type { LookBackReport, Measurement } from "../../../shared/engine.ts";
import { SAMPLES, THERMAL_SAMPLE_NAME } from "../../../shared/sample-lab.ts";
import type { OnsetView } from "../../src/containment.ts";
import { isReleaseStatus, type LabRecord, type OnsetCalibration } from "../../src/records.ts";
import type {
  CheckProposalView,
  EvidencePage,
  FullEvidence,
  LabView,
  MeasurementSavePending,
  PanelView,
  StoredEvidence,
} from "../../src/service.ts";
import {
  MeasurementSaveOutcomeUnknown,
  StoragePendingError,
  type Client,
} from "./client.ts";
import { canonical } from "./impact-record.ts";
import { Panel, type ContainmentAction, type LotAction, type OnsetActionInput, type PanelData } from "./Panel.tsx";
import { needsReview, reviewChange } from "./lookback.ts";
import { PlatformReplyError, PLATFORM_WRITE_ERROR } from "./platform-reply.ts";
import { lotApprovalUnknown, ReleaseBlockers } from "./ReleaseBlockers.tsx";
import { theme } from "./theme.ts";
import { Walkthrough } from "./Walkthrough.tsx";
import { walkthroughState } from "./walkthrough-state.ts";

const OUTCOME_ORDER = [
  "still conforms",
  "now fails",
  "indeterminate",
  "not made worse",
  "not accepted at release",
] as const;

const loadLab = () => import("./Lab.tsx");

/** Warm the Lab chunk while the first Look-back open is idle. */
function prefetchLab() {
  void loadLab().catch(() => {
    // Best effort only; the Lab route loads the chunk itself when it opens.
  });
}

function LabLoading({ message }: { message: string }) {
  return (
    <>
      <p className="status" role="status" aria-live="polite">
        {message}
      </p>
      <div className="loading-layout" aria-hidden="true">
        <div />
        <div />
        <div />
      </div>
    </>
  );
}

export class LabChunkBoundary extends Component<
  { onRetry: () => void; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="problem" role="alert">
        <p>The Lab view could not load. Retry, or reload the page if it keeps failing.</p>
        <button
          type="button"
          onClick={() => {
            this.setState({ failed: false });
            this.props.onRetry();
          }}
        >
          Retry
        </button>
      </div>
    );
  }
}

/** The storage or setup lease is held by another operation; a fresh panel read can race it. */
const PANEL_BUSY_RETRY_MESSAGE =
  "Lab setup or another operation is running; retry shortly.";
/** Delays before each automatic panel retry, for four attempts in total. */
const PANEL_RETRY_DELAYS = [2000, 4000, 8000] as const;

interface StorageRecoveryState {
  lastProgress: string;
  unchanged: number;
  cooldownWaits: number;
}

interface LoadOptions {
  preserveStatus?: boolean;
  onLoaded?: (next: LabView | PanelView) => void;
  explicitRefresh?: boolean;
  useCurrentReadings?: boolean;
  keepContainment?: boolean;
  automatic?: boolean;
  recovery?: StorageRecoveryState;
}

function loadFailure(problem: unknown, mode: "panel" | "lab"): string {
  return problem instanceof Error
    ? problem.message
    : mode === "panel"
      ? "Look-back could not be loaded. Retry the request."
      : "The lab could not be loaded. Retry the request.";
}

/** The saved look-back change in words, matching the correction preview and panel summary. */
function correctionDelta(before: LabView, after: LabView): string | undefined {
  for (const entry of after.lookBacks) {
    if (!("report" in entry)) continue;
    const prior = before.lookBacks.find((row) => row.failureId === entry.failureId);
    if (!prior || !("report" in prior) || prior.report.hash === entry.report.hash) continue;
    const was = prior.report;
    const now = entry.report;
    const counts = (report: LookBackReport) =>
      OUTCOME_ORDER.filter((verdict) => report.counts[verdict] > 0)
        .map((verdict) => `${report.counts[verdict]} ${verdict}`)
        .join(", ");
    const unchanged = OUTCOME_ORDER.every(
      (verdict) => was.counts[verdict] === now.counts[verdict],
    );
    const totals = unchanged
      ? `Verdict totals are unchanged: ${counts(now)}`
      : `Verdict totals change from ${counts(was)} to ${counts(now)}`;
    const review = (report: LookBackReport) =>
      report.results.filter(needsReview).length;
    const [reviewBefore, reviewAfter] = [review(was), review(now)];
    const totalsLine =
      reviewBefore === reviewAfter
        ? `${totals}; ${reviewAfter} ${reviewAfter === 1 ? "result needs" : "results need"} review.`
        : `${totals}; results needing review ${reviewBefore} → ${reviewAfter}.`;
    const customers = (report: LookBackReport) =>
      report.customers.map((group) => group.customer);
    return `${totalsLine} ${reviewChange({ saved: customers(was), proposed: customers(now) }).line}`;
  }
  return undefined;
}

function savedCorrectionMessage(before: LabView | undefined, after: LabView): string {
  const delta = before ? correctionDelta(before, after) : undefined;
  return delta
    ? `Saved. ${delta} Return to the failed calibration to review the correction.`
    : "Saved. Open the Look-back tab to see the updated evidence.";
}

function matchesMeasurements(saved: Measurement[], submitted: Measurement[]): boolean {
  const byId = new Map(saved.map((row) => [row.id, row]));
  return submitted.every((row) => {
    const current = byId.get(row.id);
    return current?.at === row.at && current.value === row.value &&
      current.instrumentId === row.instrumentId && current.lot === row.lot;
  });
}

export function App({
  mode,
  client,
  loadLabChunk = loadLab,
}: {
  mode: "panel" | "lab";
  client: Client;
  loadLabChunk?: typeof loadLab;
}) {
  const [labAttempt, setLabAttempt] = useState(0);
  const Lab = useMemo(
    () => lazy(() => loadLabChunk().then((module) => ({ default: module.Lab }))),
    [labAttempt, loadLabChunk],
  );
  const [data, setData] = useState<LabView | PanelData>();
  const [loading, setLoading] = useState(true);
  const [autoRetrying, setAutoRetrying] = useState(false);
  const [storageWait, setStorageWait] = useState("");
  const [pendingAction, setPendingAction] = useState("");
  const [error, setError] = useState("");
  const [containment, setContainment] = useState<{
    generation: number;
    unresolved?: { lotId: string; action: ContainmentAction; error?: string };
  }>({ generation: 0 });
  const [status, setStatus] = useState<{
    message: string;
    savedRevision?: string;
    reconcilingMeasurements?: boolean;
    mayUseCurrentReadings?: boolean;
  }>();
  const pendingMeasurementSave = useRef<{
    rows: Measurement[];
    previousRevision: string;
    acknowledged: boolean;
  }>();
  const [history, setHistory] = useState<{
    sequence: number;
    evidence?: StoredEvidence[];
    error?: string;
  }>();
  const historyRequest = useRef<{
    sequence: number;
    result: Promise<StoredEvidence[]>;
  }>();
  const [opening, setOpening] = useState("");
  const [navigationError, setNavigationError] = useState<{
    message: string;
    issueKey?: string;
  }>();
  const [liveWarning, setLiveWarning] = useState("");
  const [unconfirmedOnset, setUnconfirmedOnset] = useState<{
    calibrationId: string;
    issueKey: string;
    date: string;
    generation: string;
    restore?: true;
    revisionBound: boolean;
    previousOnsetRevision?: string;
    previous?: OnsetCalibration["savedOnset"];
    interrupted?: boolean;
  }>();
  const onsetToConfirm = useRef(unconfirmedOnset);
  const [dirty, setDirty] = useState(false);
  const [editorVersion, setEditorVersion] = useState(0);
  const [exchangeRefreshVersion, setExchangeRefreshVersion] = useState(0);
  const [caseRefreshVersion, setCaseRefreshVersion] = useState(0);
  const dirtyRef = useRef(false);
  const saving = useRef(false);
  const navigating = useRef(false);
  const pendingInvalidation = useRef(false);
  const lotWrite = useRef<{ saving: boolean; confirm?: (next?: PanelData) => void }>();
  const requestId = useRef(0);
  const active = useRef(true);
  const saveOrigin = useRef<Element | null>(null);
  const continuation = useRef<HTMLButtonElement>(null);
  const retryMeasurementSave = useRef<HTMLButtonElement>(null);
  const navigationOrigin = useRef<HTMLElement | null>(null);
  const lotNavigationRequest = useRef<number>();
  const containmentOrigin = useRef<Element | null>(null);
  const containmentProblem = useRef<HTMLDivElement>(null);
  const retryNavigation = useRef<HTMLButtonElement>(null);
  const activity = useRef<HTMLParagraphElement>(null);
  const slowTimer = useRef<ReturnType<typeof setTimeout>>();
  const stopSlow = () => clearTimeout(slowTimer.current);
  const retryTimer = useRef<ReturnType<typeof setTimeout>>();
  const retryOrigin = useRef(false);
  const retryAttempt = useRef(0);
  const retryCancel = useRef<() => void>();
  const pendingScroll = useRef<{ lotId: string; sourceId?: string } | null>(null);
  const pendingFocus = useRef(false);
  const [scrollRequest, setScrollRequest] = useState(0);
  const panel = mode === "panel" ? (data as PanelData | undefined) : undefined;
  const lot = panel?.lotContext;
  const releasedLot = lot ? isReleaseStatus(panel?.settings, lot.status, lot.statusId) : false;
  const sequence = requestId.current;
  const currentHistory = history?.sequence === sequence ? history : undefined;
  const historyAddedEvidence = currentHistory?.evidence?.some((entry) => {
    const previous = panel?.evidence.find(({ hash }) => hash === entry.hash);
    return !previous || entry.inputs.length > previous.inputs.length ||
      entry.confirmers.length > previous.confirmers.length;
  });
  const reconcilingMeasurements = status?.reconcilingMeasurements === true;
  const returnIssue =
    mode === "lab" &&
    !dirty &&
    data?.failures.length === 1 &&
    status?.savedRevision === data.revision
      ? (data.failures[0].issueKey ?? data.failures[0].issueId)
      : undefined;
  const busy = loading || autoRetrying || Boolean(pendingAction || opening);
  const loadMessage =
    mode === "panel"
      ? data
        ? "Refreshing Look-back…"
        : "Loading Look-back…"
      : data
        ? "Updating lab…"
        : "Loading lab…";
  const currentNavigation = lotNavigationRequest.current === undefined ||
    lotNavigationRequest.current === requestId.current;
  const navigationProblem = currentNavigation ? navigationError : undefined;
  const progress =
    (currentNavigation && opening) ||
    (reconcilingMeasurements
      ? status.message
      : pendingAction ||
        storageWait ||
        (autoRetrying
          ? "Updating evidence…"
          : loading
            ? loadMessage
            : status?.message));

  useEffect(() => {
    slowTimer.current = setTimeout(
      setStorageWait,
      8000,
      "Still loading. The first open after install or an update can take up to 30 seconds.",
    );
    return () => clearTimeout(slowTimer.current);
  }, []);

  useEffect(() => {
    if (mode !== "panel" || busy) return;
    if (typeof window.requestIdleCallback === "function") {
      const handle = window.requestIdleCallback(prefetchLab, { timeout: 2000 });
      return () => window.cancelIdleCallback(handle);
    }
    if (typeof window.requestAnimationFrame === "function") {
      const handle = window.requestAnimationFrame(() => prefetchLab());
      return () => window.cancelAnimationFrame(handle);
    }
  }, [mode, busy]);

  useEffect(() => {
    if (busy || (status?.savedRevision === undefined && !reconcilingMeasurements))
      return;
    const origin = saveOrigin.current;
    saveOrigin.current = null;
    if (
      origin &&
      (document.activeElement === origin ||
        document.activeElement === document.body)
    )
      (retryMeasurementSave.current ?? continuation.current ?? activity.current)?.focus();
  }, [busy, status, reconcilingMeasurements]);

  useEffect(() => {
    if (
      !opening &&
      navigationProblem &&
      (document.activeElement === navigationOrigin.current ||
        document.activeElement === document.body)
    )
      retryNavigation.current?.focus();
  }, [navigationProblem, opening]);

  useEffect(() => {
    if (!retryOrigin.current) return;
    retryOrigin.current = false;
    if (document.activeElement === document.body || document.activeElement === null)
      activity.current?.focus({ preventScroll: true });
  }, [error]);

  useLayoutEffect(() => {
    // A rejected write is reported beside its lot. If the keyboard is still on the
    // control that started it (or focus was lost), move it to that report.
    if (!containment.unresolved || !(containment.unresolved.error || error))
      return;
    const focused = document.activeElement;
    if (
      focused === document.body ||
      focused === containmentOrigin.current ||
      focused === null
    )
      containmentProblem.current?.focus();
  }, [containment, error]);

  useLayoutEffect(() => {
    const target = pendingScroll.current;
    pendingScroll.current = null;
    if (target) {
      const rows = [
        ...document.querySelectorAll<HTMLElement>("[data-lot-id]"),
      ];
      const row =
        (target.sourceId
          ? rows.find(
              (node) =>
                node.dataset.lotId === target.lotId &&
                node.dataset.sourceId === target.sourceId,
            )
          : undefined) ??
        rows.find((node) => node.dataset.lotId === target.lotId);
      row?.scrollIntoView?.({ block: "nearest" });
    }
    if (pendingFocus.current) {
      pendingFocus.current = false;
      if (document.activeElement === document.body || document.activeElement === null)
        activity.current?.focus({ preventScroll: true });
    }
  }, [scrollRequest]);

  function markDirty(value: boolean) {
    dirtyRef.current = value;
    setDirty(value);
  }

  function clearRetryTimer() {
    if (retryTimer.current !== undefined) {
      clearTimeout(retryTimer.current);
      retryTimer.current = undefined;
    }
    const cancel = retryCancel.current;
    retryCancel.current = undefined;
    cancel?.();
  }

  function pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const finish = () => {
        if (retryCancel.current === finish) retryCancel.current = undefined;
        resolve();
      };
      retryCancel.current = finish;
      retryTimer.current = setTimeout(() => {
        retryTimer.current = undefined;
        finish();
      }, ms);
    });
  }

  function keepRowInView(lotId: string, sourceId?: string) {
    pendingScroll.current = { lotId, ...(sourceId ? { sourceId } : {}) };
    pendingFocus.current = true;
    setScrollRequest((value) => value + 1);
  }

  function keepPanelFocus() {
    pendingFocus.current = true;
    setScrollRequest((value) => value + 1);
  }

  function jumpToSection(event: ReactMouseEvent<HTMLAnchorElement>, id: string) {
    const target = document.getElementById(id);
    if (!target) return;
    event.preventDefault();
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "start" });
    window.history.replaceState(null, "", `#${id}`);
  }

  function clearContainment() {
    setData((current) => {
      if (current && "lotContext" in current && current.lotContext)
        return undefined;
      if (current && "containment" in current)
        return { ...current, containment: undefined };
      return current;
    });
  }

  function loadAllEvidence(base: PanelData, sequence: number): Promise<StoredEvidence[]> {
    if (historyRequest.current?.sequence === sequence)
      return historyRequest.current.result;
    const result = (async () => {
      const byHash = new Map(base.evidence.map((entry) => [entry.hash, entry]));
      let cursor = base.evidenceCursor;
      while (cursor) {
        if (!active.current || sequence !== requestId.current)
          throw new Error("The Look-back was refreshed. Open stored evidence again.");
        const page: EvidencePage = await client.request("panelSnapshot", { evidenceCursor: cursor });
        if (!active.current || sequence !== requestId.current)
          throw new Error("The Look-back was refreshed. Open stored evidence again.");
        for (const entry of page.evidence) {
          const existing = byHash.get(entry.hash);
          byHash.set(entry.hash, existing ? {
            ...existing,
            inputs: [...existing.inputs, ...entry.inputs],
            confirmers: [...new Set([...existing.confirmers, ...entry.confirmers])].sort(),
          } : entry);
        }
        cursor = page.evidenceCursor;
      }
      return [...byHash.values()].sort((a, b) => a.hash.localeCompare(b.hash));
    })().catch((problem: unknown) => {
      if (historyRequest.current?.sequence === sequence)
        historyRequest.current = undefined;
      throw problem;
    });
    historyRequest.current = { sequence, result };
    return result;
  }

  async function showHistory(base: PanelData, sequence: number) {
    setHistory({ sequence });
    try {
      const evidence = await loadAllEvidence(base, sequence);
      if (active.current && sequence === requestId.current) setHistory({ sequence, evidence });
    } catch (problem: unknown) {
      if (active.current && sequence === requestId.current)
        setHistory({
          sequence,
          error: problem instanceof Error
            ? problem.message
            : "Stored evidence could not be loaded. Retry.",
        });
    }
  }

  async function load({
    preserveStatus = false,
    onLoaded,
    explicitRefresh = false,
    useCurrentReadings = false,
    keepContainment = false,
    automatic = false,
    recovery,
  }: LoadOptions = {}) {
    if (!automatic) {
      clearRetryTimer();
      retryAttempt.current = 0;
      setAutoRetrying(false);
      setStorageWait("");
    }
    const sequence = ++requestId.current;
    historyRequest.current = undefined;
    setHistory(undefined);
    // Lot evidence and containment decisions require a fresh authorized snapshot.
    if (mode === "panel") {
      if (!keepContainment) clearContainment();
    } else setExchangeRefreshVersion((value) => value + 1);
    setLoading(true);
    if (!containment.unresolved) setError("");
    try {
      const next = await client.request<LabView | PanelView>(
        mode === "panel" ? "panelSnapshot" : "labSnapshot",
      );
      if (!active.current || sequence !== requestId.current) return;
      setAutoRetrying(false);
      setStorageWait("");
      stopSlow();
      retryAttempt.current = 0;
      const savedMeasurements = pendingMeasurementSave.current;
      if (savedMeasurements) {
        const matches = matchesMeasurements(next.lab.measurements, savedMeasurements.rows);
        if (!matches && !useCurrentReadings && (!savedMeasurements.acknowledged ||
          next.revision === savedMeasurements.previousRevision)) {
          setStatus((previous) => previous && { ...previous, mayUseCurrentReadings: true });
          setError(savedMeasurements.acknowledged
            ? "The refreshed lab has not caught up or the original readings were restored. Check again or use the current readings."
            : "The current readings differ from the import. Check again or use the current readings.");
          return;
        }
        pendingMeasurementSave.current = undefined;
        setStatus(matches
          ? {
              message: savedMeasurements.acknowledged
                ? savedCorrectionMessage(
                    mode === "lab" && data ? (data as LabView) : undefined,
                    next as LabView,
                  )
                : "The current lab contains the imported readings.",
              savedRevision: next.revision,
            }
          : {
              message: useCurrentReadings
                ? "The current readings differ from the import. Review the current evidence before making another edit."
                : "Measurements were saved. The refreshed lab now contains different readings. Review the current evidence.",
            });
      } else if (!preserveStatus)
        setStatus((previous) =>
          previous?.savedRevision === next.revision ? previous : undefined,
        );
      onLoaded?.(next);
      if (!pendingInvalidation.current) lotWrite.current?.confirm?.(next as PanelData);
      setData(next);
      setError("");
      const expectedOnset = onsetToConfirm.current;
      if (expectedOnset) {
        const { calibrationId, containment, report } = next as PanelData;
        const calibration = next.lab.calibrations.find((row) =>
          row.id === expectedOnset.calibrationId,
        ) as OnsetCalibration | undefined;
        const saved = calibration?.savedOnset;
        const onset = containment?.onset;
        const matchesExpected = expectedOnset.restore
          ? !saved && calibration?.onsetRevision === expectedOnset.generation
          : saved?.date === expectedOnset.date && saved.issueKey === expectedOnset.issueKey &&
            (!expectedOnset.revisionBound || calibration?.onsetRevision === expectedOnset.generation);
        const confirmed = matchesExpected &&
          onset?.proposal?.generation !== expectedOnset.generation;
        const previous = expectedOnset.previous;
        const unchanged = saved?.issueId === previous?.issueId &&
          saved?.issueKey === previous?.issueKey &&
          saved?.date === previous?.date &&
          saved?.proposedBy === previous?.proposedBy &&
          saved?.approvedBy === previous?.approvedBy &&
          calibration?.onsetRevision === expectedOnset.previousOnsetRevision;
        // After an acknowledged write, the newer approval can have reused the prior source.
        const superseded = !expectedOnset.restore && (saved || calibration?.onsetRevision) && !matchesExpected &&
          (!expectedOnset.interrupted || !unchanged);
        const ready = containment && !onset?.pending &&
          calibrationId === expectedOnset.calibrationId && report && report.pinnedOnset === saved?.date;
        if (ready && (
          confirmed || (superseded && explicitRefresh) || (unchanged && expectedOnset.interrupted)
        )) {
          onsetToConfirm.current = undefined;
          setUnconfirmedOnset(undefined);
          if (superseded)
            setStatus({ message: "The active onset changed. Review the refreshed look-back." });
        } else if (ready && superseded) {
          setError("The active onset changed. Refresh to review the current approval.");
        } else
          setError("The refreshed look-back has not confirmed the approved onset. Refresh before relying on this assessment.");
      }
      setContainment((previous) =>
        previous.unresolved ? { generation: previous.generation } : previous,
      );
      markDirty(false);
      setEditorVersion((value) => value + 1);
      return next;
    } catch (problem: unknown) {
      if (active.current && sequence === requestId.current) {
        if (problem instanceof StoragePendingError) {
          void recoverStorage(problem, {
            preserveStatus,
            onLoaded,
            explicitRefresh,
            useCurrentReadings,
            keepContainment,
          }, recovery);
          return;
        }
        const message = loadFailure(problem, mode);
        const platform = problem instanceof Error && problem.name === "PlatformReplyError";
        const delay =
          (platform
            ? retryAttempt.current < 2
            : mode === "panel" && message === PANEL_BUSY_RETRY_MESSAGE)
            ? PANEL_RETRY_DELAYS[retryAttempt.current]
            : undefined;
        if (delay !== undefined) {
          retryAttempt.current += 1;
          setAutoRetrying(true);
          setError("");
          retryTimer.current = setTimeout(() => {
            retryTimer.current = undefined;
            if (active.current)
              void load({
                preserveStatus,
                onLoaded,
                explicitRefresh,
                useCurrentReadings,
                keepContainment,
                automatic: true,
                recovery,
              });
          }, delay);
        } else {
          stopSlow();
          setAutoRetrying(false);
          setStorageWait("");
          retryAttempt.current = 0;
          if (mode === "panel") {
            clearContainment();
            setStatus(undefined);
            if (!pendingInvalidation.current) lotWrite.current?.confirm?.();
          }
          setError(message);
        }
      }
    } finally {
      if (active.current && sequence === requestId.current) setLoading(false);
    }
  }

  function stopStorageRetry(message: string) {
    setAutoRetrying(false);
    setStorageWait("");
    retryAttempt.current = 0;
    if (mode === "panel") {
      clearContainment();
      setStatus(undefined);
      if (!pendingInvalidation.current) lotWrite.current?.confirm?.();
    }
    setError(message);
  }

  /** Cold storage recovery: the same countdown and caps as the Configure page, re-issuing this read after prepareStorage. */
  async function recoverStorage(
    initial: StoragePendingError,
    options: Omit<LoadOptions, "automatic" | "recovery">,
    carried?: StorageRecoveryState,
  ) {
    const sequence = requestId.current;
    const stale = () => !active.current || sequence !== requestId.current;
    stopSlow();
    setAutoRetrying(true);
    setStorageWait("");
    setError("");
    const progressKey = (message: string) =>
      message.replace(/\s+Forge SQL DDL cooldown active \(\d+ s\)\.$/, "");
    let pending = initial;
    const state: StorageRecoveryState = carried ?? {
      lastProgress: progressKey(initial.message),
      unchanged: 0,
      cooldownWaits:
        initial.retryAfterSeconds && initial.retryAfterSeconds > 0 ? 1 : 0,
    };
    const countReply = (reply: StoragePendingError) => {
      const progress = progressKey(reply.message);
      const advanced = progress !== state.lastProgress;
      if (advanced) {
        state.unchanged = 0;
        state.lastProgress = progress;
      }
      if (reply.retryAfterSeconds && reply.retryAfterSeconds > 0) {
        if (++state.cooldownWaits > 10) {
          stopStorageRetry(reply.message);
          return false;
        }
        return true;
      }
      setStorageWait(reply.message);
      if (!advanced) state.unchanged++;
      if (state.unchanged === 3) {
        stopStorageRetry(reply.message);
        return false;
      }
      return true;
    };
    if (carried && !countReply(initial)) return;
    for (;;) {
      if (stale()) return;
      const seconds =
        pending.retryAfterSeconds && pending.retryAfterSeconds > 0
          ? Math.ceil(pending.retryAfterSeconds)
          : 0;
      if (seconds > 0) {
        for (let remaining = seconds; remaining > 0 && !stale(); remaining--) {
          setStorageWait(`${pending.message} Retrying in ${remaining} s…`);
          await pause(1000);
        }
        if (stale()) return;
      } else {
        setStorageWait(pending.message);
        await pause(3000);
        if (stale()) return;
      }
      try {
        await client.request("prepareStorage");
        if (stale()) return;
        retryAttempt.current = 0;
        setStorageWait(mode === "lab" ? progressKey(pending.message) : "");
        await load({ ...options, automatic: true, recovery: state });
        return;
      } catch (nextError: unknown) {
        if (stale()) return;
        if (!(nextError instanceof StoragePendingError)) {
          stopStorageRetry(loadFailure(nextError, mode));
          return;
        }
        pending = nextError;
        if (!countReply(pending)) return;
      }
    }
  }

  function refreshFrom(
    button: HTMLButtonElement,
    destination: "containment" | "impact-record",
  ) {
    if (busy || saving.current) return;
    // A fresh read replaces any "could not be read" warning left by a write.
    void load({
      explicitRefresh: true,
      onLoaded: () => {
        if (document.activeElement === button)
          document.getElementById(destination)?.focus();
      },
    });
  }

  function invalidate(preserveStatus = false) {
    if (!active.current) return;
    if (saving.current) {
      pendingInvalidation.current = true;
      return;
    }
    if (dirtyRef.current)
      setStatus({
        message:
          "The lab changed elsewhere. Your edits are preserved; save checks for conflicts.",
      });
    else void load({ preserveStatus });
  }

  useEffect(() => {
    active.current = true;
    void load();
    let stop: (() => Promise<void>) | undefined;
    const unavailable = () => {
      if (active.current)
        setLiveWarning(
          "Live updates are unavailable. Use Refresh after a change in another page.",
        );
    };
    void client
      .watch(() => invalidate(), unavailable)
      .then(async (unsubscribe) => {
        if (active.current) stop = unsubscribe;
        else await unsubscribe();
      })
      .catch(unavailable);
    return () => {
      active.current = false;
      requestId.current++;
      if (lotWrite.current?.saving) {
        saving.current = false;
        pendingInvalidation.current = false;
        setPendingAction("");
      }
      lotWrite.current = undefined;
      clearRetryTimer();
      retryAttempt.current = 0;
      if (stop) void stop().catch(unavailable);
    };
  }, [client, mode]);

  async function open(issueKey?: string, retry = false) {
    if (navigating.current || saving.current) return;
    if (!retry) {
      lotNavigationRequest.current = issueKey && panel?.lotContext
        ? requestId.current
        : undefined;
      const focused = document.activeElement;
      navigationOrigin.current = focused instanceof HTMLElement ? focused : null;
      setNavigationError(undefined);
    }
    navigating.current = true;
    setOpening(issueKey ? `Opening ${issueKey}…` : "Opening Lab…");
    try {
      if (issueKey) await client.openIssue(issueKey);
      else await client.openLab();
      if (retry && document.activeElement === retryNavigation.current)
        navigationOrigin.current?.focus();
      setNavigationError(undefined);
    } catch (problem: unknown) {
      setNavigationError({
        issueKey,
        message:
          problem instanceof Error
            ? problem.message
            : issueKey
              ? "The work item could not be opened."
              : "The Lab page could not be opened.",
      });
    } finally {
      navigating.current = false;
      setOpening("");
    }
  }

  async function publish(showProgress = true) {
    if (showProgress) setPendingAction("Syncing live updates…");
    try {
      await client.notify();
    } catch {
      setLiveWarning(
        "Live updates are unavailable; refresh other panels to check the latest evidence.",
      );
    }
  }

  async function save(edit: { record: LabRecord } | { rows: Measurement[] }) {
    if (!data || saving.current || navigating.current || pendingMeasurementSave.current)
      return;
    saving.current = true;
    const focused = document.activeElement;
    saveOrigin.current = focused?.closest(".csv-import") ? focused : null;
    setPendingAction(
      "rows" in edit ? "Saving measurements…" : "Saving record…",
    );
    setStatus(undefined);
    try {
      const input = { revision: data.revision, ...edit };
      let next: LabView;
      if ("rows" in edit) {
        const result = await client.request<LabView | MeasurementSavePending>("saveMeasurements", input)
          .catch((cause: unknown) => {
            if (cause instanceof MeasurementSaveOutcomeUnknown)
              return { measurementSave: "unknown" } as const;
            throw cause;
          });
        const pending = "measurementSave" in result;
        if (pending || !matchesMeasurements(result.lab.measurements, edit.rows)) {
          const acknowledged = pending && result.measurementSave === "reconciling";
          pendingMeasurementSave.current = { rows: edit.rows, previousRevision: data.revision, acknowledged };
          markDirty(false);
          setStatus({
            message: acknowledged
              ? "Measurements saved, still reconciling. Refresh to see the current lab evidence."
              : "Measurement save could not be confirmed. Check the current lab before importing again.",
            reconcilingMeasurements: true,
          });
          if (acknowledged) void publish(false);
          pendingInvalidation.current = false;
          await load({ preserveStatus: true });
          return;
        }
        next = result;
      } else {
        try {
          next = await client.request<LabView>("saveRecord", input);
          if (next.revision === data.revision && !data.records.some(({ ready, record }) =>
            ready && canonical(record) === canonical(edit.record)))
            throw new PlatformReplyError(PLATFORM_WRITE_ERROR);
        } catch (cause: unknown) {
          if (!(cause instanceof Error) || cause.name !== "PlatformReplyError") throw cause;
          setStatus({ message: PLATFORM_WRITE_ERROR });
          pendingInvalidation.current = false;
          await load({ preserveStatus: true });
          return;
        }
      }
      requestId.current++;
      setLoading(false);
      setData(next);
      markDirty(false);
      setEditorVersion((value) => value + 1);
      setStatus({
        message:
          "rows" in edit
            ? savedCorrectionMessage(mode === "lab" ? (data as LabView) : undefined, next)
            : "Saved. The Look-back tab shows the updated evidence.",
        savedRevision: next.revision,
      });
      await publish();
    } finally {
      saving.current = false;
      setPendingAction("");
      if (pendingInvalidation.current) {
        pendingInvalidation.current = false;
        invalidate(true);
      }
    }
  }

  async function contain(action: ContainmentAction, lotId: string, noticeIssueId?: string, resumeRevision?: string) {
    if (busy || saving.current || containment.unresolved) return;
    const current = panel;
    if (!current?.containment) return;
    const { report, revision } = current;
    const recovering = action === "recoverNotice";
    if (
      recovering
        ? !current.containment.historicalNoticeLots?.includes(lotId)
        : !report
    )
      return;
    saving.current = true;
    containmentOrigin.current = document.activeElement;
    // Supersede any read that started before the containment request.
    requestId.current++;
    setLoading(false);
    setContainment(({ generation }) => ({
      generation: generation + 1,
      unresolved: { lotId, action },
    }));
    setPendingAction(
      action === "holdLot"
        ? `Placing hold on ${lotId}…`
        : action === "signRelease"
          ? `Recording approval for ${lotId}…`
          : action === "recoverNotice"
            ? `Resuming notice for ${lotId}…`
            : action === "withdrawNotice"
              ? `Withdrawing draft for ${lotId}…`
              : `Drafting notice for ${lotId}…`,
    );
    const withdrawing = action === "withdrawNotice";
    const announce = (next: PanelData) => {
      keepRowInView(lotId);
      const current = next.revision === revision && next.report?.hash === report?.hash;
      const lot = current ? next.containment?.holds.find((entry) => entry.lotId === lotId) : undefined;
      if (withdrawing) {
        setStatus({ message: lot?.withdrawals?.some(({ issueId }) => issueId === noticeIssueId)
          ? "Customer notice withdrawn. The Jira draft and its edits are preserved."
          : PLATFORM_WRITE_ERROR });
        return;
      }
      if (!current) return;
      if (action === "holdLot" && lot?.held) {
        const approved = lot.approved === true && lot.gate === "approved";
        setStatus({
          message: lot.released
            ? approved
              ? "Hold recorded. Jira shows a release status. Second-person approval is recorded for the current evidence."
              : "Hold recorded. Jira shows a release status. A different person must approve the current evidence."
            : approved
              ? "Hold recorded. Second-person approval is recorded for the current evidence."
              : "Lot held. Release needs second-person approval.",
        });
      }
      if (action === "signRelease" && lot?.approved)
        setStatus({
          message: lot.released
            ? "Second-person approval recorded for the current evidence."
            : "Second-person approval recorded. The lot remains held until its release transition.",
        });
      if (action === "draftNotice" && lot?.noticeIssueKey)
        setStatus({
          message: "Customer notice drafted for human review and sending.",
        });
      if (
        recovering &&
        next.containment &&
        !next.containment.historicalNoticeLots?.includes(lotId)
      )
        setStatus({ message: "Historical notice completed." });
    };
    setError("");
    setStatus(undefined);
    let confirmed = false;
    try {
      await client.request(action, {
        lotId,
        ...(!recovering ? { hash: report!.hash } : {}),
        ...(noticeIssueId ? { noticeIssueId } : {}),
        ...(resumeRevision ? { resumeRevision } : {}),
        revision,
      });
      confirmed = true;
      await publish();
      pendingInvalidation.current = false;
      const next = (await load({
        preserveStatus: true,
        keepContainment: true,
        onLoaded: (loaded) => {
          // A pending invalidation reloads straight after; that read restores the row instead.
          if (!pendingInvalidation.current) announce(loaded as PanelData);
        },
      })) as PanelData | undefined;
      if (next || pendingInvalidation.current) return;
      // An automatic lease retry announces through onLoaded when it lands.
      if (retryTimer.current === undefined)
        // The write is confirmed, but nothing on screen may claim its result until a read succeeds.
        setStatus({
          message: withdrawing
            ? PLATFORM_WRITE_ERROR
            : "The change was saved, but the refreshed look-back could not be read. Refresh before relying on this lot.",
        });
    } catch (problem: unknown) {
      clearContainment();
      setContainment(({ generation }) => ({
        generation,
        unresolved: {
          lotId,
          action,
          error:
            problem instanceof Error
              ? problem.message
              : "The containment action could not be confirmed.",
        },
      }));
    } finally {
      saving.current = false;
      setPendingAction("");
      if (pendingInvalidation.current) {
        pendingInvalidation.current = false;
        if (!confirmed) invalidate();
        else void load({ preserveStatus: true, keepContainment: true }).then((next) => {
          if (next) keepRowInView(lotId);
        });
      }
    }
  }

  /** Hold, approve or clear one source's hold from the lot panel, bound to the displayed evidence. */
  async function actOnLot(action: LotAction, calibrationIssueId: string) {
    if (busy || saving.current) return;
    const lot = panel?.lotContext;
    const source = lot?.sources.find(({ issueId }) => issueId === calibrationIssueId);
    if (!lot?.revision || !source) return;
    const operation: NonNullable<typeof lotWrite.current> = { saving: true };
    lotWrite.current = operation;
    saving.current = true;
    requestId.current++;
    setLoading(false);
    setPendingAction(
      action === "holdLot"
        ? `Placing hold on ${lot.lotId}…`
        : action === "signRelease"
          ? `Recording approval for ${lot.lotId}…`
          : `Clearing stale hold on ${lot.lotId}…`,
    );
    const clearing = action === "clearStaleHold";
    const announce = (next?: PanelData) => {
      operation.confirm = undefined;
      if (!next) {
        setStatus({ message: clearing ? PLATFORM_WRITE_ERROR
          : "The change was saved, but the refreshed lot could not be read. Refresh before relying on this lot." });
        return;
      }
      keepRowInView(lot.lotId, calibrationIssueId);
      const nextLot = next.lotContext;
      const after = nextLot?.sources.find(({ issueId }) => issueId === calibrationIssueId);
      const sameLot = nextLot?.lotId === lot.lotId;
      if (sameLot && nextLot.revision && nextLot.revision !== lot.revision) {
        setStatus({ message: "The evidence changed. Review the refreshed lot." });
        return;
      }
      const sameRevision = sameLot && nextLot.revision === lot.revision;
      if (clearing) {
        const cleared = sameRevision && !after?.heldSource;
        setStatus({ message: !cleared ? PLATFORM_WRITE_ERROR : nextLot.held
          ? "Stale hold cleared. Another cause still holds this lot."
          : "Stale hold cleared. No hold remains on this lot." });
        return;
      }
      if (!sameRevision || !nextLot.held || !after?.heldSource || after.hash !== source.hash) {
        setStatus({ message: PLATFORM_WRITE_ERROR });
        return;
      }
      const approved = after.approval === "current" && after.approvedSource;
      if (action === "holdLot" && after.approval === "awaiting" && !after.approvedSource) {
        setStatus({ message: "Hold recorded for this source. Release needs second-person approval." });
      } else if (approved) {
        setStatus({ message: action === "signRelease"
          ? "Second-person approval recorded for this source. Release needs current approval of every outstanding cause."
          : "Saved. The refreshed lot shows the current state of this source." });
      } else {
        setStatus({ message: PLATFORM_WRITE_ERROR });
      }
    };
    setError("");
    setStatus(undefined);
    try {
      await client.request(action, {
        lotId: lot.lotId,
        calibrationIssueId,
        ...(action === "clearStaleHold" ? {} : { hash: source.hash }),
        revision: lot.revision,
      });
      if (lotWrite.current !== operation) return;
      await publish();
      if (lotWrite.current !== operation) return;
      operation.confirm = announce;
      pendingInvalidation.current = false;
      await load({ keepContainment: true });
    } catch (problem: unknown) {
      if (lotWrite.current !== operation) return;
      clearContainment();
      setError(
        `${problem instanceof Error ? problem.message : "The lot action could not be confirmed."} Refresh this lot before trying again.`,
      );
    } finally {
      if (lotWrite.current === operation) {
        operation.saving = false;
        saving.current = false;
        setPendingAction("");
        if (pendingInvalidation.current) {
          pendingInvalidation.current = false;
          invalidate();
        }
      }
    }
  }

  /** Propose a linked ticket as the saved onset, or approve a proposal as a different person. */
  async function changeOnset(
    action: "proposeOnset" | "approveOnset",
    input: OnsetActionInput,
  ) {
    if (!data || busy || saving.current || dirtyRef.current || containment.unresolved)
      return;
    saving.current = true;
    const proposal = panel?.containment?.onset?.proposal;
    const calibrationId = panel?.calibrationId;
    const calibration = panel?.lab.calibrations.find((row) =>
      row.id === calibrationId,
    ) as OnsetCalibration | undefined;
    const expected = action === "approveOnset" && proposal && calibrationId
      ? {
          calibrationId,
          issueKey: proposal.issueKey,
          date: proposal.date,
          generation: proposal.generation,
          restore: proposal.restore,
          revisionBound: Boolean(proposal.rationale),
          previousOnsetRevision: calibration?.onsetRevision,
          previous: calibration?.savedOnset,
        }
      : undefined;
    if (action === "approveOnset") {
      if (!expected) {
        saving.current = false;
        return;
      }
      setUnconfirmedOnset(expected);
      onsetToConfirm.current = expected;
      setContainment(({ generation }) => ({ generation: generation + 1 }));
      clearContainment();
    }
    requestId.current++;
    setLoading(false);
    setPendingAction(
      action === "proposeOnset" ? "Proposing onset…" : "Saving onset…",
    );
    setError("");
    setStatus(undefined);
    let confirmed = false;
    try {
      let result: OnsetView;
      do {
        result = await client.request(action, { ...input, revision: data.revision });
      } while (result.pending);
      confirmed = true;
      await publish();
      // This panel reloads below; the update it just announced is not pending.
      pendingInvalidation.current = false;
      const reloaded = await load({
        preserveStatus: true,
        keepContainment: true,
      });
      if (!reloaded) return;
      if (expected && onsetToConfirm.current) return;
      if (action === "proposeOnset") {
        const returned = result.proposal;
        const current = (reloaded as PanelData).containment?.onset;
        const refreshed = current?.proposal;
        if (!returned || !refreshed || current?.pending ||
          returned.generation !== refreshed.generation ||
          returned.issueKey !== refreshed.issueKey || returned.date !== refreshed.date ||
          returned.restore !== refreshed.restore || returned.rationale !== refreshed.rationale) {
          setError("The onset proposal could not be confirmed. Review the current onset before continuing.");
          return;
        }
      }
      setStatus({
        message:
          action === "proposeOnset"
            ? "Onset proposed. It applies only after a different person approves it."
            : expected?.restore
              ? "Unpinned assessment restored. Holds and approvals made on the earlier evidence need renewing."
              : "Onset saved. Holds and approvals made on the earlier evidence need renewing.",
      });
      keepPanelFocus();
    } catch (problem: unknown) {
      if (expected) onsetToConfirm.current = { ...expected, interrupted: true };
      clearContainment();
      setError(
        problem instanceof Error
          ? problem.message
          : "The onset could not be changed. Refresh and retry.",
      );
    } finally {
      saving.current = false;
      setPendingAction("");
      if (pendingInvalidation.current) {
        pendingInvalidation.current = false;
        if (!confirmed) invalidate();
        else void load({ preserveStatus: true, keepContainment: true }).then((next) => {
          if (next) keepPanelFocus();
        });
      }
    }
  }
  async function acceptCheck(
    issueId: string | undefined,
    proposal: CheckProposalView,
    checkStability?: "since-calibration",
  ) {
    if (!data || saving.current || navigating.current || dirtyRef.current || pendingMeasurementSave.current)
      return;
    saving.current = true;
    setPendingAction("Accepting check and rerunning the saved policy…");
    const accepted =
      "Check accepted. The saved policy was rerun; hypothetical errors and onset pins were not saved.";
    setError("");
    setStatus(undefined);
    let confirmed = false;
    try {
      await client.request("acceptCheckProposal", {
        ...(issueId ? { issueId } : {}),
        instrumentIssueId: proposal.issueId,
        revision: data.revision,
        proposalHash: proposal.hash,
        ...(checkStability ? { checkStability } : {}),
      });
      confirmed = true;
      if (mode === "lab") {
        setStatus({ message: accepted });
        await load({ preserveStatus: true });
        await publish();
      } else {
        await publish();
        pendingInvalidation.current = false;
        setStatus({ message: accepted });
        await load({ preserveStatus: true, keepContainment: true });
      }
    } finally {
      saving.current = false;
      setPendingAction("");
      if (pendingInvalidation.current) {
        pendingInvalidation.current = false;
        if (confirmed && mode === "panel")
          void load({ preserveStatus: true, keepContainment: true });
        else invalidate(true);
      }
    }
  }

  function dismissDisclosure(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Escape" || !(event.target instanceof HTMLElement))
      return;
    const disclosure =
      event.target.closest<HTMLDetailsElement>("details[open]");
    if (!disclosure) return;
    event.stopPropagation();
    disclosure.open = false;
    disclosure.querySelector<HTMLElement>(":scope > summary")?.focus();
  }

  const unresolved = containment.unresolved;
  const containmentFeedback = unresolved && (unresolved.error || error)
    ? {
        lotId: unresolved.lotId,
        content: (
          <div className="problem" ref={containmentProblem} tabIndex={-1}>
            <p role="alert">
              {unresolved.error} {error}{" "}
              {unresolved.error &&
                (unresolved.action === "holdLot"
                  ? "Refresh to check the lot. Try Hold again if needed."
                  : "Refresh to check the lot before trying again.")}
            </p>
            <button
              type="button"
              aria-disabled={busy}
              onClick={(event) =>
                refreshFrom(event.currentTarget, "containment")
              }
            >
              Refresh Look-back
            </button>
          </div>
        ),
      }
    : undefined;

  return (
    <main className="notebook" style={theme}>
      <header className="journey">
        <div className="toolbar">
          <span>{mode === "panel" ? "Computed evidence" : "Lab notebook"}</span>
          <nav className="actions" aria-label="Investigation">
            {mode === "panel" && (
              <button
                type="button"
                aria-disabled={Boolean(opening || pendingAction)}
                onClick={() => void open()}
              >
                Edit lab
              </button>
            )}
            {panel?.report && (
              <>
                <a
                  href="#containment"
                  onClick={(event) => jumpToSection(event, "containment")}
                >
                  Review containment
                </a>
                <a
                  href="#impact-record"
                  onClick={(event) => jumpToSection(event, "impact-record")}
                >
                  Impact record
                </a>
              </>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (saving.current) return;
                if (mode === "lab") setCaseRefreshVersion((value) => value + 1);
                void load({ explicitRefresh: true });
              }}
            >
              {dirty ? "Discard edits and refresh" : "Refresh"}
            </button>
          </nav>
        </div>
        {data?.records.some(
          ({ record }) =>
            record.kind === "calibration" && record.data.id === SAMPLES.thermal.failureId,
        ) && (
          <p>{THERMAL_SAMPLE_NAME}</p>
        )}
        {data && (
          <p>
            {panel?.report
              ? panel.containment?.corrections?.length
                ? panel.containment.corrections.at(-1)?.after.hash === panel.report.hash
                  ? "A correction is saved for this evidence. See What the correction changed below."
                  : "A correction is saved for earlier evidence. See What the correction changed below."
                : walkthroughState(panel, "panel")?.recoveries.some(({ deviation }) => deviation === "different-onset")
                  ? "Holds, notices and approvals are in Lots and customers below. Follow the saved-onset guidance above."
                  : "Holds, notices and approvals are in Lots and customers below. Follow the current step above."
              : mode === "panel"
                ? "Open Lab to find the failed calibration. On a fresh install, create the sample in Lab settings."
                : data.lab.instruments.length === 0
                  ? "No sample lab is set up. Follow the setup steps below."
                  : data.failures.length
                    ? "Use CSV import to compare corrected readings, then reopen the failed calibration to review containment."
                    : "To begin with fictional data, create the sample in Lab settings. Use Record edit to mark an existing calibration failed."}
          </p>
        )}
      </header>
      <Suspense fallback={<LabLoading message={loadMessage} />}>
        <Walkthrough data={data} busy={busy} mode={mode} available={!busy && !error && !containment.unresolved &&
          !unconfirmedOnset && !reconcilingMeasurements} />
        <div
          className="notebook-feedback"
          data-floating={Boolean(opening || pendingAction || (loading && data))}
        >
          {error && !containmentFeedback && (
            <div className="problem" role="alert">
              <p>{error}</p>
              {!dirty && !reconcilingMeasurements && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    retryOrigin.current = true;
                    void load({ explicitRefresh: true });
                  }}
                >
                  Retry
                </button>
              )}
            </div>
          )}
          {navigationProblem && (
            <div className="problem" role="alert">
              <p>{navigationProblem.message}</p>
              <button
                type="button"
                ref={retryNavigation}
                aria-disabled={Boolean(opening || pendingAction)}
                onClick={() => void open(navigationProblem.issueKey, true)}
              >
                {navigationProblem.issueKey
                  ? "Retry opening work item"
                  : "Retry opening Lab"}
              </button>
            </div>
          )}
          <p
            className="status"
            ref={activity}
            role="status"
            aria-live="polite"
            tabIndex={-1}
          >
            {progress}
          </p>
          {reconcilingMeasurements && (
            <button
              type="button"
              disabled={busy}
              ref={retryMeasurementSave}
              onClick={(event) => {
                saveOrigin.current = event.currentTarget;
                void load({ explicitRefresh: true });
              }}
            >
              Check saved measurements
            </button>
          )}
          {reconcilingMeasurements && status.mayUseCurrentReadings && (
            <button
              type="button"
              disabled={busy}
              onClick={(event) => {
                const button = event.currentTarget;
                void load({
                  useCurrentReadings: true,
                  onLoaded: () => {
                    if (document.activeElement === button) activity.current?.focus();
                  },
                });
              }}
            >
              Use current readings
            </button>
          )}
        </div>
        {returnIssue && (
          <button
            type="button"
            ref={continuation}
            aria-disabled={busy}
            onClick={() => {
              if (!busy) void open(returnIssue);
            }}
          >
            Return to failed calibration
          </button>
        )}
        {liveWarning && (
          <p className="muted live-warning" aria-live="polite">
            {liveWarning}
          </p>
        )}
        <div
          className="notebook-content"
          role="region"
          aria-label={mode === "panel" ? "Look-back content" : "Lab content"}
          aria-busy={(busy && (mode === "panel" || Boolean(data))) || reconcilingMeasurements}
          onKeyDown={dismissDisclosure}
        >
          {lot && <ReleaseBlockers lot={lot} released={releasedLot} />}
          {panel ? (
            <Panel
              data={releasedLot && lot && lotApprovalUnknown(lot)
                ? { ...panel, lotContext: { ...lot, releaseBlocked: undefined } }
                : panel}
              busy={busy}
              investigation={
                panel.report
                  ? {
                      client,
                      revision: panel.revision,
                      snapshotEpoch: editorVersion,
                      busy,
                      canAccept: !dirty,
                      onAccept: (proposal, stability) =>
                        acceptCheck(undefined, proposal, stability),
                    }
                  : undefined
              }
              onContainment={(action, lotId, noticeIssueId, resumeRevision) => void contain(action, lotId, noticeIssueId, resumeRevision)}
              onOnset={(action, input) => void changeOnset(action, input)}
              onLotAction={(action, calibrationIssueId) => void actOnLot(action, calibrationIssueId)}
              containmentFeedback={containmentFeedback}
              impact={{
                blocked: Boolean(unresolved || unconfirmedOnset || panel.containment?.onset?.pending),
                containmentGeneration: containment.generation,
                refresh: (button) => refreshFrom(button, "impact-record"),
              }}
              attachRecord={client.attachRecord}
              evidenceHistory={panel.evidenceCursor ? {
                evidence: currentHistory?.evidence,
                loadAll: () => loadAllEvidence(panel, sequence),
                controls: (
                  <>
                    {!currentHistory?.evidence && (
                      <button
                        type="button"
                        aria-disabled={busy || Boolean(currentHistory && !currentHistory.error)}
                        onClick={() => {
                          if (!busy && (!currentHistory || currentHistory.error))
                            void showHistory(panel, sequence);
                        }}
                      >
                        {currentHistory?.error
                          ? "Retry stored evidence"
                          : panel.evidence.length ? "Check for more stored evidence" : "Check for stored evidence"}
                      </button>
                    )}
                    <p className="muted" role="status">
                      {currentHistory?.evidence ? (
                        historyAddedEvidence ? "Stored evidence loaded." :
                          panel.evidence.length ? "No additional visible stored evidence found." :
                            "No visible stored evidence found."
                      ) :
                        currentHistory && !currentHistory.error ? "Loading stored evidence…" : ""}
                    </p>
                    {currentHistory?.error && <p role="alert">{currentHistory.error}</p>}
                  </>
                ),
              } : undefined}
              loadEvidence={(hash, receipt) =>
                client.request<FullEvidence>(
                  "storedEvidence",
                  receipt === undefined ? { hash } : { hash, receipt },
                )
              }
              openIssue={(key) => void open(key)}
            />
          ) : mode === "lab" ? (
            <LabChunkBoundary onRetry={() => setLabAttempt((n) => n + 1)}>
              <Lab
                focusHeading={labAttempt > 0}
                epoch={editorVersion}
                data={data as LabView | undefined}
                busy={busy || reconcilingMeasurements}
                loading={loading}
                exchangeRefreshVersion={exchangeRefreshVersion}
                caseRefreshVersion={caseRefreshVersion}
                client={client}
                canAccept={!dirty && !reconcilingMeasurements}
                acceptCheck={acceptCheck}
                onDirty={markDirty}
                saveRecord={(record: LabRecord) => save({ record })}
                saveMeasurements={(rows: Measurement[]) => save({ rows })}
                openIssue={(key) => void open(key)}
              />
            </LabChunkBoundary>
          ) : (
            !error && (
              <div className="loading-layout" aria-hidden="true">
                <div />
                <div />
                <div />
              </div>
            )
          )}
        </div>
      </Suspense>
      <footer>Computed evidence; disposition by a qualified person.</footer>
    </main>
  );
}
