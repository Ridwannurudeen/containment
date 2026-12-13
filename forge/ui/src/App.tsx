import { useEffect, useRef, useState } from "react";
import type { Measurement } from "../../../shared/engine.ts";
import type { LabRecord } from "../../src/records.ts";
import type {
  CheckProposalView,
  EvidencePage,
  FullEvidence,
  LabView,
  PanelView,
} from "../../src/service.ts";
import type { Client } from "./client.ts";
import { Lab } from "./Lab.tsx";
import { Panel, type ContainmentAction, type PanelData } from "./Panel.tsx";
import { theme } from "./theme.ts";

export function App({
  mode,
  client,
}: {
  mode: "panel" | "lab";
  client: Client;
}) {
  const [data, setData] = useState<LabView | PanelData>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [liveWarning, setLiveWarning] = useState("");
  const [agentSync, setAgentSync] = useState<
    "pending" | "ready" | "unverified"
  >();
  const [dirty, setDirty] = useState(false);
  const [editorVersion, setEditorVersion] = useState(0);
  const dirtyRef = useRef(false);
  const saving = useRef(false);
  const pendingInvalidation = useRef(false);
  const requestId = useRef(0);
  const active = useRef(true);

  function markDirty(value: boolean) {
    dirtyRef.current = value;
    setDirty(value);
  }

  function clearContainment() {
    setData((current) =>
      current && "containment" in current
        ? { ...current, containment: undefined }
        : current,
    );
  }

  async function load(preserveStatus = false) {
    const sequence = ++requestId.current;
    if (mode === "panel") {
      clearContainment();
      if (!preserveStatus) setStatus("");
    }
    setBusy(true);
    setError("");
    try {
      const next = await client.request<LabView | PanelView>(
        mode === "panel" ? "panelSnapshot" : "labSnapshot",
      );
      if ("evidence" in next && next.evidenceCursor) {
        const byHash = new Map(next.evidence.map((entry) => [entry.hash, entry]));
        let cursor: string | undefined = next.evidenceCursor;
        while (cursor) {
          if (!active.current || sequence !== requestId.current) return;
          const page: EvidencePage = await client.request("panelSnapshot", { evidenceCursor: cursor });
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
        next.evidence = [...byHash.values()].sort((a, b) => a.hash.localeCompare(b.hash));
      }
      if (!active.current || sequence !== requestId.current) return;
      setData(next);
      markDirty(false);
      setEditorVersion((value) => value + 1);
      if (!preserveStatus) setStatus("");
      return next;
    } catch (problem: unknown) {
      if (active.current && sequence === requestId.current) {
        if (mode === "panel") setStatus("");
        setError(
          problem instanceof Error
            ? problem.message
            : "The lab could not be loaded. Retry the request.",
        );
      }
    } finally {
      if (active.current && sequence === requestId.current && !saving.current)
        setBusy(false);
    }
  }

  function invalidate(preserveStatus = false) {
    if (!active.current) return;
    if (saving.current) {
      if (mode === "panel") {
        requestId.current++;
        clearContainment();
        setStatus("");
      }
      pendingInvalidation.current = true;
      return;
    }
    if (dirtyRef.current)
      setStatus(
        "The lab changed elsewhere. Your edits are preserved; save checks for conflicts.",
      );
    else void load(preserveStatus);
  }

  useEffect(() => {
    active.current = true;
    const stopAgentSync = client.onAgentSync?.(setAgentSync);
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
      stopAgentSync?.();
      requestId.current++;
      if (stop) void stop().catch(unavailable);
    };
  }, [client, mode]);

  async function save(
    name: "saveRecord" | "saveMeasurements",
    payload: Record<string, unknown>,
  ) {
    if (!data) return;
    saving.current = true;
    setBusy(true);
    setStatus("");
    try {
      const next = await client.request<LabView>(name, {
        revision: data.revision,
        ...payload,
      });
      requestId.current++;
      setData(next);
      markDirty(false);
      setEditorVersion((value) => value + 1);
      setStatus("Saved. The Look-back tab shows the updated evidence.");
      try {
        await client.notify();
      } catch {
        setLiveWarning(
          "Saved. Live updates are unavailable; refresh other panels to see this change.",
        );
      }
    } finally {
      saving.current = false;
      setBusy(false);
      if (pendingInvalidation.current) {
        pendingInvalidation.current = false;
        invalidate(true);
      }
    }
  }

  async function contain(action: ContainmentAction, lotId: string) {
    if (!data || saving.current) return;
    const { report, containment, revision } = data as PanelData;
    if (!containment) return;
    const recovering = action === "recoverNotice";
    if (recovering ? !containment.historicalNoticeLots?.includes(lotId) : !report)
      return;
    saving.current = true;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await client.request(action, {
        lotId,
        ...(!recovering ? { hash: report!.hash } : {}),
        revision,
      });
      try {
        await client.notify();
      } catch {
        setLiveWarning(
          "Saved. Live updates are unavailable; refresh other panels to see this change.",
        );
      }
      pendingInvalidation.current = false;
      const next = (await load()) as PanelData | undefined;
      if (
        pendingInvalidation.current ||
        next?.revision !== revision ||
        next.report?.hash !== report?.hash
      )
        return;
      const lot = next.containment?.holds.find((entry) => entry.lotId === lotId);
      if (action === "holdLot" && lot?.held)
        setStatus("Lot held. Release needs second-person approval.");
      if (action === "signRelease" && lot?.approved)
        setStatus(
          "Second-person approval recorded. The lot remains held until its release transition.",
        );
      if (action === "draftNotice" && lot?.noticeIssueKey)
        setStatus("Customer notice drafted for human review and sending.");
      if (
        recovering &&
        next.containment &&
        !next.containment.historicalNoticeLots?.includes(lotId)
      )
        setStatus("Historical notice completed.");
    } catch (problem: unknown) {
      clearContainment();
      setError(
        problem instanceof Error
          ? problem.message
          : "The containment action failed. Refresh and retry.",
      );
    } finally {
      saving.current = false;
      setBusy(false);
      if (pendingInvalidation.current) {
        pendingInvalidation.current = false;
        invalidate();
      }
    }
  }

  /** Propose a linked ticket as the saved onset, or approve a proposal as a different person. */
  async function changeOnset(
    action: "proposeOnset" | "approveOnset",
    input: { issueKey?: string; generation?: string },
  ) {
    if (!data || saving.current || dirtyRef.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await client.request(action, { ...input, revision: data.revision });
      try {
        await client.notify();
      } catch {
        setLiveWarning(
          "Saved. Live updates are unavailable; refresh other panels to see this change.",
        );
      }
      // This panel reloads below; the update it just announced is not pending.
      pendingInvalidation.current = false;
      const reloaded = await load(true);
      if (!reloaded) return;
      setStatus(
        action === "proposeOnset"
          ? "Onset proposed. It applies only after a different person approves it."
          : "Onset saved. Holds and approvals made on the earlier evidence need renewing.",
      );
    } catch (problem: unknown) {
      clearContainment();
      setError(
        problem instanceof Error
          ? problem.message
          : "The onset could not be changed. Refresh and retry.",
      );
    } finally {
      saving.current = false;
      setBusy(false);
      if (pendingInvalidation.current) {
        pendingInvalidation.current = false;
        invalidate();
      }
    }
  }

  async function acceptCheck(
    issueId: string | undefined,
    proposal: CheckProposalView,
    checkStability?: "since-calibration",
  ) {
    if (!data || saving.current || dirtyRef.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await client.request("acceptCheckProposal", {
        ...(issueId ? { issueId } : {}),
        instrumentIssueId: proposal.issueId,
        revision: data.revision,
        proposalHash: proposal.hash,
        ...(checkStability ? { checkStability } : {}),
      });
      setStatus(
        "Check accepted. The saved policy was rerun; hypothetical errors and onset pins were not saved.",
      );
      await load(true);
      try {
        await client.notify();
      } catch {
        setLiveWarning(
          "Saved. Live updates are unavailable; refresh other panels to see this change.",
        );
      }
    } finally {
      saving.current = false;
      setBusy(false);
      if (pendingInvalidation.current) {
        pendingInvalidation.current = false;
        invalidate(true);
      }
    }
  }

  return (
    <main className="notebook" style={theme} aria-busy={busy}>
      <div className="toolbar">
        <span>{mode === "panel" ? "Computed evidence" : "Lab notebook"}</span>
        <div className="actions">
          <button type="button" disabled={busy} onClick={() => void load()}>
            {dirty ? "Discard edits and refresh" : "Refresh"}
          </button>
          {mode === "panel" && (
            <button
              type="button"
              onClick={() =>
                void client
                  .openLab()
                  .catch((problem: unknown) =>
                    setError(
                      problem instanceof Error
                        ? problem.message
                        : "The Lab page could not be opened.",
                    ),
                  )
              }
            >
              Edit lab
            </button>
          )}
        </div>
      </div>
      {error && (
        <div className="problem" role="alert">
          <p>{error}</p>
          <button type="button" disabled={busy} onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}
      <p className="status" role="status" aria-live="polite">
        {busy ? (data ? "Updating lab…" : "Loading lab…") : status}
      </p>
      {liveWarning && <p className="muted live-warning">{liveWarning}</p>}
      {agentSync && agentSync !== "ready" && (
        <p className="muted" role="status" aria-live="polite">
          {agentSync === "pending"
            ? "Agent synchronization is pending. Native Lab and Look-back remain available."
            : "Agent synchronization could not be verified. Native Lab and Look-back remain available. Refresh to check again."}
        </p>
      )}
      {data ? (
        mode === "panel" ? (
          <Panel
            data={data as PanelData}
            busy={busy}
            investigation={
              (data as PanelData).report
                ? {
                    client,
                    revision: data.revision,
                    snapshotEpoch: editorVersion,
                    busy,
                    canAccept: !dirty,
                    onAccept: (proposal, stability) =>
                      acceptCheck(undefined, proposal, stability),
                  }
                : undefined
            }
            onContainment={(action, lotId) => void contain(action, lotId)}
            onOnset={(action, input) => void changeOnset(action, input)}
            attachRecord={client.attachRecord}
            loadEvidence={(hash, receipt) =>
              client.request<FullEvidence>(
                "storedEvidence",
                receipt === undefined ? { hash } : { hash, receipt },
              )
            }
            openIssue={(key) =>
              void client
                .openIssue(key)
                .catch((problem: unknown) =>
                  setError(
                    problem instanceof Error
                      ? problem.message
                      : "The work item could not be opened.",
                  ),
                )
            }
          />
        ) : (
          <Lab
            epoch={editorVersion}
            data={data as LabView}
            busy={busy}
            client={client}
            canAccept={!dirty}
            acceptCheck={acceptCheck}
            onDirty={markDirty}
            saveRecord={(record: LabRecord) => save("saveRecord", { record })}
            saveMeasurements={(rows: Measurement[]) =>
              save("saveMeasurements", { rows })
            }
            openIssue={(key) =>
              void client
                .openIssue(key)
                .catch((problem: unknown) =>
                  setError(
                    problem instanceof Error
                      ? problem.message
                      : "The work item could not be opened.",
                  ),
                )
            }
          />
        )
      ) : (
        !error && (
          <div className="loading-layout" aria-hidden="true">
            <div />
            <div />
            <div />
          </div>
        )
      )}
      <footer>Computed evidence; disposition by a qualified person.</footer>
    </main>
  );
}
