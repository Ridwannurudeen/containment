import assert from "node:assert/strict";
import { afterEach, test, type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { build } from "esbuild";
import type { Measurement, Model } from "../../../shared/engine.ts";
import { SAMPLES, type SampleId } from "../../../shared/sample-lab.ts";
import { compareAmendment } from "../../src/amend.ts";
import { reportForCalibration } from "../../src/core.ts";
import type { LabRecord } from "../../src/records.ts";
import { sampleRecords } from "../../src/service.ts";
import { App } from "../src/App.tsx";
import {
  MeasurementSaveOutcomeUnknown,
  StoragePendingError,
  type Client,
} from "../src/client.ts";
import { MODELS, type PanelData } from "../src/Panel.tsx";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://fictional.invalid",
});
class TestResizeObserver implements ResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe() {
    this.callback(
      [{ contentRect: { width: 600 } } as ResizeObserverEntry],
      this,
    );
  }
  unobserve() {}
  disconnect() {}
}
Object.defineProperties(globalThis, {
  window: { value: dom.window, configurable: true },
  document: { value: dom.window.document, configurable: true },
  navigator: { value: dom.window.navigator, configurable: true },
  HTMLElement: { value: dom.window.HTMLElement, configurable: true },
  FormData: { value: dom.window.FormData, configurable: true },
  ResizeObserver: { value: TestResizeObserver, configurable: true },
});
const { cleanup, fireEvent, render, within, act } =
  await import("@testing-library/react");
afterEach(cleanup);

const bridgeBundle = await build({
  entryPoints: ["ui/src/bridge.ts"],
  bundle: true,
  write: false,
  format: "iife",
  globalName: "bridge",
  plugins: [
    {
      name: "local-bridge",
      setup(plugin) {
        plugin.onResolve({ filter: /^@forge\/bridge(?:\/realtime)?$/ }, () => ({
          path: "bridge",
          namespace: "fixture",
        }));
        plugin.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          contents:
            "export const invoke = (...args) => __firstLoadHost.invoke(...args); export const router = __firstLoadHost.router; export const view = __firstLoadHost.view; export const requestJira = (...args) => __firstLoadHost.requestJira(...args); export const requestTeamworkGraph = () => {}; export const Jira = { Project: 'project' }; export const realtime = {};",
        }));
        // The bundled bridge and rendered App must share error class identities.
        plugin.onResolve({ filter: /^\.\/client\.ts$/ }, () => ({
          path: "client",
          namespace: "client",
        }));
        plugin.onLoad({ filter: /.*/, namespace: "client" }, () => ({
          contents:
            "export const { MeasurementSaveOutcomeUnknown, StoragePendingError } = __firstLoadHost;",
        }));
      },
    },
  ],
});
const bridgeCode = bridgeBundle.outputFiles[0].text;

type Invoke = (
  name: string,
  payload?: Record<string, unknown>,
) => Promise<unknown>;

function bridged(
  app: ReturnType<typeof fixture>,
  invoke: Invoke,
  host: {
    router?: Record<string, unknown>;
    view?: Record<string, unknown>;
    requestJira?: (...args: unknown[]) => Promise<unknown>;
  } = {},
): Client {
  const bridge = new Function(
    "__firstLoadHost",
    `${bridgeCode}; return bridge.client;`,
  )({
    invoke,
    MeasurementSaveOutcomeUnknown,
    StoragePendingError,
    router: host.router ?? {},
    view: host.view ?? {},
    requestJira: host.requestJira ?? (async () => {
      throw new Error("unexpected Jira request");
    }),
  }) as Client;
  return {
    ...app.client,
    request: <T,>(name: string, payload?: Record<string, unknown>) =>
      bridge.request<T>(name, payload),
    openIssue: bridge.openIssue,
    openLab: bridge.openLab,
    graph: bridge.graph,
    attachRecord: bridge.attachRecord,
  };
}

async function flush() {
  await act(async () => {
    for (let index = 0; index < 32; index++) await Promise.resolve();
  });
}

async function advance(t: TestContext, ms: number) {
  await act(async () => {
    t.mock.timers.tick(ms);
    for (let index = 0; index < 32; index++) await Promise.resolve();
  });
}

function fixture(sampleId: SampleId = "mass-v2") {
  const sample = SAMPLES[sampleId];
  const records = sampleRecords(sample).map((record, index) => ({
    record,
    issueId: String(10000 + index),
    issueKey: `LAB-${index + 1}`,
    ready: true,
  }));
  const flags = {
    failRead: false,
    failSave: false,
    failNotify: false,
    failWatch: false,
    empty: false,
    failContainment: false,
    secondPerson: false,
  };
  const calls: { name: string; payload?: Record<string, unknown> }[] = [];
  const watchers = new Set<() => void>();
  const evidence: PanelData["evidence"] = [];
  let version = 1;
  const held = new Set<string>();
  const signed = new Set<string>();
  const notices = new Set<string>();
  const measurements = sample.lab().measurements;
  const failure = records.find(({ record }) => record.data.id === sample.failureId)!;
  function snapshot(): PanelData {
    const lab = sample.lab();
    lab.instruments = records.flatMap(({ record }) =>
      record.kind === "instrument" ? [record.data] : [],
    );
    lab.calibrations = records.flatMap(({ record }) =>
      record.kind === "calibration" ? [record.data] : [],
    );
    lab.measurements = measurements;
    const calibration = lab.calibrations.find(
      (row) => row.id === sample.failureId,
    )!;
    const reports = Object.fromEntries(
      MODELS.map((model) => [
        model,
        reportForCalibration(lab, calibration, model),
      ]),
    ) as Record<Model, ReturnType<typeof reportForCalibration>>;
    return structuredClone({
      revision: version.toString(16).padStart(64, "0"),
      settings: {
        projectId: "10000",
        issueTypeId: "10001",
        linkTypeId: "10002",
        policy: "step",
        writeBack: "system",
        recordsMode: "jira",
      },
      lab,
      records,
      calibrationId: sample.failureId,
      failures: [
        { id: sample.failureId, issueId: failure.issueId, issueKey: failure.issueKey },
      ],
      report: flags.empty ? null : reports.step,
      reports: flags.empty ? null : reports,
      lookBacks: flags.empty
        ? []
        : [{ failureId: sample.failureId, report: reports.step }],
      lots: records.flatMap(({ record, issueId, issueKey }) =>
        record.kind === "lot"
          ? [{ id: record.data.id, issueId, issueKey }]
          : [],
      ),
      containment: {
        holds: records.flatMap(({ record }) =>
          record.kind === "lot"
            ? [
                {
                  lotId: record.data.id,
                  held: held.has(record.data.id),
                  approved: signed.has(record.data.id),
                  maySign:
                    held.has(record.data.id) &&
                    !signed.has(record.data.id) &&
                    flags.secondPerson,
                  ...(notices.has(record.data.id)
                    ? { noticeIssueId: "99901", noticeIssueKey: "LAB-99" }
                    : {}),
                },
              ]
            : [],
        ),
      },
      evidence,
    });
  }
  const client: Client = {
    async request<T>(
      name: string,
      payload?: Record<string, unknown>,
    ): Promise<T> {
      calls.push({ name, payload: structuredClone(payload) });
      if (name === "onsetCandidates")
        return { onsetCandidates: [], checkProposals: [] } as T;
      if (["holdLot", "signRelease", "draftNotice"].includes(name)) {
        if (flags.failContainment)
          throw new Error("The evidence changed. Reload before continuing.");
        const lotId = String(payload?.lotId);
        if (name === "holdLot") held.add(lotId);
        if (name === "signRelease") signed.add(lotId);
        if (name === "draftNotice") notices.add(lotId);
      }
      if (name === "previewAmendment")
        return compareAmendment(snapshot(), payload!.rows, new Map()) as T;
      if (name.endsWith("Snapshot") && flags.failRead)
        throw new Error("Jira permission denied. Check access and retry.");
      if (name.startsWith("save")) {
        if (flags.failSave)
          throw new Error(
            "Lab save interrupted. Reload and retry saving.",
          );
        if (payload?.revision !== snapshot().revision)
          throw new Error("The lab changed. Reload before saving.");
        if (name === "saveRecord") {
          const record = payload.record as LabRecord;
          records.find(
            (entry) =>
              entry.record.kind === record.kind &&
              entry.record.data.id === record.data.id,
          )!.record = structuredClone(record);
        } else {
          for (const row of payload.rows as Measurement[]) {
            const index = measurements.findIndex(
              (entry) => entry.id === row.id,
            );
            if (index < 0) measurements.push(row);
            else measurements[index] = row;
          }
        }
        version++;
      }
      return snapshot() as T;
    },
    async watch(onChange) {
      if (flags.failWatch) throw new Error("Realtime unavailable");
      watchers.add(onChange);
      return async () => {
        watchers.delete(onChange);
      };
    },
    async notify() {
      if (flags.failNotify) throw new Error("Realtime unavailable");
      watchers.forEach((notify) => notify());
    },
    async openIssue(key) {
      calls.push({ name: "openIssue", payload: { key } });
    },
    async openLab() {
      calls.push({ name: "openLab" });
    },
  };
  return {
    client,
    calls,
    flags,
    evidence,
    snapshot,
    watchers,
    externalChange: () => {
      version++;
      watchers.forEach((notify) => notify());
    },
  };
}

const HOST_TEXT = "HOST-ONLY upstream function crashed at /var/task/handler.js";
const READ_SENTENCE =
  "Forge did not return a reply. This can happen on the first open after install or an update.";
const WRITE_SENTENCE =
  "Forge did not confirm this action. Refresh to see whether it finished before trying again.";
const SLOW_SENTENCE =
  "Still loading. The first open after install or an update can take up to 30 seconds.";

test("a first panel open whose invoke rejects once retries by itself and renders without an error box", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const invoked: string[] = [];
  const client = bridged(app, async (name, payload) => {
    invoked.push(name);
    if (
      name === "panelSnapshot" &&
      invoked.filter((entry) => entry === "panelSnapshot").length === 1
    )
      throw new Error(HOST_TEXT);
    return { ok: true, value: await app.client.request(name, payload) };
  });
  const view = render(<App mode="panel" client={client} />);
  try {
    await flush();
    assert.equal(invoked.filter((entry) => entry === "panelSnapshot").length, 1);
    assert.equal(view.getByRole("status").textContent, "Updating evidence…");
    assert.ok(view.queryByRole("alert") === null);
    await advance(t, 1999);
    assert.equal(invoked.filter((entry) => entry === "panelSnapshot").length, 1);
    await advance(t, 1);
    assert.equal(invoked.filter((entry) => entry === "panelSnapshot").length, 2);
    assert.ok(view.getByRole("heading", { name: "Look-back: REF-100G" }));
    assert.ok(view.queryByRole("alert") === null);
    assert.doesNotMatch(view.container.textContent!, /HOST-ONLY|handler\.js/);
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("a panel first open whose invoke rejects every time shows the fixed read sentence after three attempts", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const invoked: string[] = [];
  const client = bridged(app, async (name) => {
    invoked.push(name);
    if (name === "panelSnapshot") throw new Error(HOST_TEXT);
    return { ok: true, value: await app.client.request(name) };
  });
  const view = render(<App mode="panel" client={client} />);
  try {
    await flush();
    await advance(t, 2000);
    await advance(t, 4000);
    assert.equal(invoked.filter((entry) => entry === "panelSnapshot").length, 3);
    const alert = view.getByRole("alert");
    assert.equal(alert.querySelector("p")?.textContent, READ_SENTENCE);
    assert.equal(alert.querySelector("p")?.textContent?.includes("TypeError"), false);
    assert.doesNotMatch(view.container.textContent!, /HOST-ONLY|handler\.js/);
    await advance(t, 20000);
    assert.equal(invoked.filter((entry) => entry === "panelSnapshot").length, 3);
    assert.ok(view.queryByText("Updating evidence…") === null);
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("a rejected holdLot shows the fixed write sentence and invoke is called exactly once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const invoked: string[] = [];
  const client = bridged(app, async (name, payload) => {
    invoked.push(name);
    if (name === "holdLot") throw new Error(HOST_TEXT);
    return { ok: true, value: await app.client.request(name, payload) };
  });
  const view = render(<App mode="panel" client={client} />);
  try {
    await flush();
    const row = view.getByRole("rowheader", { name: "GP-26Q4" }).closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "Hold lot GP-26Q4" }));
    await flush();
    assert.equal(invoked.filter((entry) => entry === "holdLot").length, 1);
    const alert = within(row).getByRole("alert");
    assert.match(alert.textContent!, new RegExp(WRITE_SENTENCE.replace(/[.]/g, "\\.")));
    assert.doesNotMatch(view.container.textContent!, /HOST-ONLY|handler\.js/);
    await advance(t, 20000);
    assert.equal(
      invoked.filter((entry) => entry === "holdLot").length,
      1,
      "a rejected write is never retried automatically",
    );
    assert.ok(view.queryByText(/Held ·/) === null);
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("a Lab first open whose invoke rejects once retries by itself like the panel", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const invoked: string[] = [];
  const client = bridged(app, async (name, payload) => {
    invoked.push(name);
    if (
      name === "labSnapshot" &&
      invoked.filter((entry) => entry === "labSnapshot").length === 1
    )
      throw new Error(HOST_TEXT);
    return { ok: true, value: await app.client.request(name, payload) };
  });
  const view = render(<App mode="lab" client={client} />);
  try {
    await flush();
    assert.equal(invoked.filter((entry) => entry === "labSnapshot").length, 1);
    assert.equal(view.getByRole("status").textContent, "Updating evidence…");
    assert.ok(view.queryByRole("alert") === null);
    await advance(t, 1999);
    assert.equal(invoked.filter((entry) => entry === "labSnapshot").length, 1);
    await advance(t, 1);
    assert.equal(invoked.filter((entry) => entry === "labSnapshot").length, 2);
    assert.ok(view.getByRole("tab", { name: "Look-back" }));
    assert.ok(view.queryByRole("alert") === null);
    assert.doesNotMatch(view.container.textContent!, /HOST-ONLY|handler\.js/);
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("the slow-load line appears after 8 s with no data and disappears when data arrives", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  let finish: ((value: unknown) => void) | undefined;
  const client: Client = {
    ...app.client,
    request: <T,>() =>
      new Promise<T>((resolve) => {
        finish = (value) => resolve(value as T);
      }),
  };
  const view = render(<App mode="panel" client={client} />);
  try {
    await flush();
    assert.equal(view.getByRole("status").textContent, "Loading Look-back…");
    await advance(t, 7999);
    assert.equal(view.getByRole("status").textContent, "Loading Look-back…");
    await advance(t, 1);
    assert.equal(view.getByRole("status").textContent, SLOW_SENTENCE);
    assert.ok(view.queryByRole("alert") === null);
    await act(async () => finish!(app.snapshot()));
    await flush();
    assert.ok(view.getByRole("heading", { name: "Look-back: REF-100G" }));
    assert.doesNotMatch(view.getByRole("status").textContent!, /Still loading/);
    assert.ok(view.queryByRole("alert") === null);
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("a null panelSnapshot reply shows the fixed read sentence and never the decode TypeError", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const invoked: string[] = [];
  const client = bridged(app, async (name) => {
    invoked.push(name);
    if (name === "panelSnapshot") return null;
    return { ok: true, value: await app.client.request(name) };
  });
  const view = render(<App mode="panel" client={client} />);
  try {
    await flush();
    await advance(t, 2000);
    await advance(t, 4000);
    assert.equal(invoked.filter((entry) => entry === "panelSnapshot").length, 3);
    const alert = view.getByRole("alert");
    assert.equal(alert.querySelector("p")?.textContent, READ_SENTENCE);
    assert.doesNotMatch(view.container.textContent!, /Cannot use|in operator|search for 'body'|TypeError/);
    await advance(t, 20000);
    assert.equal(invoked.filter((entry) => entry === "panelSnapshot").length, 3);
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("a malformed holdLot reply shows the fixed write sentence and invoke is called once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const invoked: string[] = [];
  const client = bridged(app, async (name, payload) => {
    invoked.push(name);
    if (name === "holdLot") return { body: null };
    return { ok: true, value: await app.client.request(name, payload) };
  });
  const view = render(<App mode="panel" client={client} />);
  try {
    await flush();
    const row = view.getByRole("rowheader", { name: "GP-26Q4" }).closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "Hold lot GP-26Q4" }));
    await flush();
    assert.equal(invoked.filter((entry) => entry === "holdLot").length, 1);
    const alert = within(row).getByRole("alert");
    assert.match(alert.textContent!, new RegExp(WRITE_SENTENCE.replace(/[.]/g, "\\.")));
    assert.doesNotMatch(view.container.textContent!, /Cannot use|in operator|search for 'body'/);
    await advance(t, 20000);
    assert.equal(invoked.filter((entry) => entry === "holdLot").length, 1);
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("a host navigation rejection through the bridge shows the fixed opening sentence and never host text", async () => {
  const app = fixture("mass-v3");
  const client = bridged(
    app,
    async (name, payload) => ({ ok: true, value: await app.client.request(name, payload) }),
    {
      router: {
        open: async () => {
          throw new Error(HOST_TEXT);
        },
        navigate: async () => {
          throw new Error(HOST_TEXT);
        },
      },
    },
  );
  const view = render(<App mode="lab" client={client} />);
  try {
    await flush();
    fireEvent.click(view.getByRole("tab", { name: "CSV import" }));
    const key = app.snapshot().failures[0].issueKey!;
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: `Open ${key}` }));
    });
    await flush();
    const alert = view.getByRole("alert");
    assert.ok(alert.textContent!.includes(WRITE_SENTENCE));
    assert.doesNotMatch(view.container.textContent!, /HOST-ONLY|handler\.js/);
  } finally {
    view.unmount();
  }
});

for (const mode of ["panel", "lab"] as const) {
  test(`the slow-load line appears during platform backoff when the ${mode} retry hangs`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const app = fixture("mass-v3");
    const requested = mode === "panel" ? "panelSnapshot" : "labSnapshot";
    let calls = 0;
    let finish: ((value: unknown) => void) | undefined;
    const client = bridged(app, (name, payload) => {
      if (name !== requested)
        return app.client.request(name, payload).then((value) => ({ ok: true, value }));
      calls += 1;
      if (calls === 1) return Promise.reject(new Error(HOST_TEXT));
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const view = render(<App mode={mode} client={client} />);
    try {
      await flush();
      assert.equal(calls, 1);
      assert.equal(view.getByRole("status").textContent, "Updating evidence…");
      await advance(t, 2000);
      assert.equal(calls, 2);
      assert.equal(view.getByRole("status").textContent, "Updating evidence…");
      await advance(t, 5999);
      assert.equal(view.getByRole("status").textContent, "Updating evidence…");
      await advance(t, 1);
      assert.equal(view.getByRole("status").textContent, SLOW_SENTENCE);
      assert.ok(view.queryByRole("alert") === null);
      await act(async () => finish!({ ok: true, value: app.snapshot() }));
      await flush();
      assert.doesNotMatch(view.getByRole("status").textContent!, /Still loading/);
      assert.ok(view.queryByRole("alert") === null);
      if (mode === "panel") assert.ok(view.getByRole("heading", { name: "Look-back: REF-100G" }));
      else assert.ok(view.getByRole("tab", { name: "Look-back" }));
    } finally {
      view.unmount();
      t.mock.timers.reset();
    }
  });

  test(`a resolved ${mode} refusal carrying the read sentence stops immediately`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const app = fixture("mass-v3");
    const requested = mode === "panel" ? "panelSnapshot" : "labSnapshot";
    let calls = 0;
    const client = bridged(app, async (name, payload) => {
      if (name !== requested)
        return { ok: true, value: await app.client.request(name, payload) };
      calls += 1;
      return { ok: false, error: READ_SENTENCE };
    });
    const view = render(<App mode={mode} client={client} />);
    try {
      await flush();
      assert.equal(calls, 1);
      const alert = view.getByRole("alert");
      assert.equal(alert.querySelector("p")?.textContent, READ_SENTENCE);
      assert.doesNotMatch(view.getByRole("status").textContent ?? "", /Updating evidence/);
      await advance(t, 20000);
      assert.equal(calls, 1, "an explicit resolved refusal is never retried");
    } finally {
      view.unmount();
      t.mock.timers.reset();
    }
  });
}


test("a successful panel or lab snapshot reply with a malformed value shows the fixed read sentence", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const mode of ["panel", "lab"] as const) {
    for (const value of [null, {}, { revision: "x" }]) {
      const app = fixture("mass-v3");
      const requested = mode === "panel" ? "panelSnapshot" : "labSnapshot";
      let calls = 0;
      const client = bridged(app, async (name, payload) => {
        if (name !== requested) return { ok: true, value: await app.client.request(name, payload) };
        calls += 1;
        return { ok: true, value };
      });
      const view = render(<App mode={mode} client={client} />);
      try {
        await flush();
        await advance(t, 2000);
        await advance(t, 4000);
        assert.equal(calls, 3, `${mode} malformed value retries as a failed read`);
        const alert = view.getByRole("alert");
        assert.equal(alert.querySelector("p")?.textContent, READ_SENTENCE);
        assert.doesNotMatch(view.container.textContent!, /reading '|TypeError|Cannot read/);
      } finally {
        view.unmount();
        t.mock.timers.reset();
        t.mock.timers.enable({ apis: ["setTimeout"] });
      }
    }
  }
  t.mock.timers.reset();
});

test("the slow-load line survives a mixed setup-lease and platform retry sequence", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  let calls = 0;
  let finish: ((value: unknown) => void) | undefined;
  const client = bridged(app, (name, payload) => {
    if (name !== "panelSnapshot")
      return app.client.request(name, payload).then((value) => ({ ok: true, value }));
    calls += 1;
    if (calls === 1)
      return Promise.resolve({
        ok: false,
        error: "Lab setup or another operation is running; retry shortly.",
      });
    if (calls === 2) return Promise.reject(new Error(HOST_TEXT));
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const view = render(<App mode="panel" client={client} />);
  try {
    await flush();
    assert.equal(calls, 1);
    assert.equal(view.getByRole("status").textContent, "Updating evidence…");
    await advance(t, 2000);
    assert.equal(calls, 2);
    assert.equal(view.getByRole("status").textContent, "Updating evidence…");
    await advance(t, 4000);
    assert.equal(calls, 3);
    assert.equal(view.getByRole("status").textContent, "Updating evidence…");
    await advance(t, 1999);
    assert.equal(view.getByRole("status").textContent, "Updating evidence…");
    await advance(t, 1);
    assert.equal(view.getByRole("status").textContent, SLOW_SENTENCE);
    assert.ok(view.queryByRole("alert") === null);
    await act(async () => finish!({ ok: true, value: app.snapshot() }));
    await flush();
    assert.doesNotMatch(view.getByRole("status").textContent!, /Still loading/);
    assert.ok(view.getByRole("heading", { name: "Look-back: REF-100G" }));
    assert.ok(view.queryByRole("alert") === null);
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("the slow-load line clears on terminal failure after a mixed retry sequence", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  let calls = 0;
  let fail: ((error: unknown) => void) | undefined;
  const client = bridged(app, (name, payload) => {
    if (name !== "panelSnapshot")
      return app.client.request(name, payload).then((value) => ({ ok: true, value }));
    calls += 1;
    if (calls === 1)
      return Promise.resolve({
        ok: false,
        error: "Lab setup or another operation is running; retry shortly.",
      });
    if (calls === 2) return Promise.reject(new Error(HOST_TEXT));
    return new Promise((_resolve, reject) => {
      fail = reject;
    });
  });
  const view = render(<App mode="panel" client={client} />);
  try {
    await flush();
    await advance(t, 2000);
    await advance(t, 4000);
    await advance(t, 2000);
    assert.equal(view.getByRole("status").textContent, SLOW_SENTENCE);
    await act(async () => fail!(new Error(HOST_TEXT)));
    await flush();
    assert.equal(calls, 3);
    const alert = view.getByRole("alert");
    assert.equal(alert.querySelector("p")?.textContent, READ_SENTENCE);
    assert.doesNotMatch(view.container.textContent!, /Still loading|HOST-ONLY/);
    await advance(t, 20000);
    assert.equal(calls, 3);
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("R2-05: nested malformed snapshot values show the fixed read guidance in Look-back and Lab", async (t) => {
  for (const mode of ["panel", "lab"] as const) {
    const app = fixture("mass-v3");
    const snapshot = app.snapshot();
    const action = mode === "panel" ? "panelSnapshot" : "labSnapshot";
    const control = bridged(app, async (name, payload) => ({
      ok: true,
      value: await app.client.request(name, payload),
    }));
    const valid = render(<App mode={mode} client={control} />);
    try {
      await flush();
      if (mode === "panel")
        assert.ok(valid.getByRole("heading", { name: "Look-back: REF-100G" }));
      else assert.ok(valid.getByRole("tab", { name: "Look-back" }));
          assert.ok(!valid.queryByRole("alert"));
    } finally {
      valid.unmount();
    }

    const malformed = {
      records: { records: [null] },
      failures: { failures: [null] },
      ...(mode === "lab"
        ? { lookBacks: { lookBacks: [null] } }
        : { holds: { containment: { holds: [null] } } }),
    };
    for (const [field, override] of Object.entries(malformed)) {
      await t.test(`${mode} ${field}`, async (subtest) => {
        subtest.mock.timers.enable({ apis: ["setTimeout"] });
        const reads: string[] = [];
        const client = bridged(app, async (name, payload) => {
          if (name !== action)
            return { ok: true, value: await app.client.request(name, payload) };
          reads.push(name);
          return { ok: true, value: { ...snapshot, ...override } };
        });
        const view = render(<App mode={mode} client={client} />);
        try {
          await flush();
          await advance(subtest, 2000);
          await advance(subtest, 4000);
          assert.deepEqual(reads, [action, action, action]);
          assert.equal(view.getByRole("alert").querySelector("p")?.textContent, READ_SENTENCE);
          assert.doesNotMatch(view.container.textContent!, /Cannot read|TypeError/);
        } finally {
          view.unmount();
          subtest.mock.timers.reset();
        }
      });
    }
  }
});

test("R2-07: an empty Lab write receipt never claims a save or replays the write", async (t) => {
  for (const action of ["saveMeasurements", "saveRecord"] as const) {
    await t.test(action, async (subtest) => {
      subtest.mock.timers.enable({ apis: ["setTimeout"] });
      const app = fixture("mass-v3");
      const invoked: { name: string; payload?: Record<string, unknown> }[] = [];
      const client = bridged(app, async (name, payload) => {
        invoked.push({ name, payload });
        if (name === action) return { ok: true, value: {} };
        return { ok: true, value: await app.client.request(name, payload) };
      });
      const view = render(<App mode="lab" client={client} />);
      try {
        await flush();
        if (action === "saveMeasurements") {
          fireEvent.click(view.getByRole("tab", { name: "CSV import" }));
          fireEvent.click(view.getByRole("button", { name: "Load corrected export" }));
          fireEvent.click(view.getByRole("button", { name: "Preview import" }));
          await flush();
          fireEvent.click(view.getByRole("button", { name: "Import 2 measurements" }));
          await flush();
          const saveAt = invoked.findIndex(({ name }) => name === action);
          const rows = invoked[saveAt]?.payload?.rows;
          assert.ok(Array.isArray(rows));
          assert.equal(rows.length, 2);
          assert.ok(invoked.slice(saveAt + 1).some(({ name }) => name === "labSnapshot"));
          assert.ok(view.getByText("Measurement save could not be confirmed. Check the current lab before importing again."));
          assert.ok(view.getByRole("button", { name: "Check saved measurements" }));
        } else {
          fireEvent.click(view.getByRole("tab", { name: "Record edit" }));
          fireEvent.click(view.getByRole("button", { name: "Calibrations" }));
          fireEvent.change(view.getByLabelText("Calibration valid until (ISO, optional)"), {
            target: { value: "2027-01-01T00:00:00.000Z" },
          });
          fireEvent.click(view.getByRole("button", { name: "Save changes" }));
          await flush();
          assert.ok(view.getByText(WRITE_SENTENCE));
        }
        assert.ok(!view.queryByRole("button", { name: "Return to failed calibration" }));
        assert.doesNotMatch(view.container.textContent!, /(?:^|\s)Saved\.|Measurements saved/);
        await advance(subtest, 30000);
        assert.equal(invoked.filter(({ name }) => name === action).length, 1);
      } finally {
        view.unmount();
        subtest.mock.timers.reset();
      }
    });
  }
});

test("R2-08: an empty GP-26Q4 hold receipt leaves the lot unresolved when its refresh fails", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const invoked: { name: string; payload?: Record<string, unknown> }[] = [];
  const client = bridged(app, async (name, payload) => {
    invoked.push({ name, payload });
    if (name === "holdLot") return { ok: true, value: {} };
    if (name === "panelSnapshot" && invoked.some((call) => call.name === "holdLot"))
      return { ok: false, error: "Jira permission denied. Check access and retry." };
    return { ok: true, value: await app.client.request(name, payload) };
  });
  const view = render(<App mode="panel" client={client} />);
  try {
    await flush();
    const row = view.getByRole("rowheader", { name: "GP-26Q4" }).closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "Hold lot GP-26Q4" }));
    await flush();
    const holdAt = invoked.findIndex(({ name }) => name === "holdLot");
    assert.equal(invoked[holdAt]?.payload?.lotId, "GP-26Q4");
    assert.ok(!view.container.textContent?.includes("The change was saved"));
    assert.ok(within(row).getByRole("alert").textContent?.includes(WRITE_SENTENCE));
    fireEvent.click(within(row).getByRole("button", { name: "Refresh Look-back" }));
    await flush();
    assert.ok(invoked.slice(holdAt + 1).some(({ name }) => name === "panelSnapshot"));
    assert.match(within(row).getByRole("alert").textContent!, /Jira permission denied/);
    assert.ok(!/The change was saved|Held ·/.test(view.container.textContent ?? ""));
    await advance(t, 20000);
    assert.equal(invoked.filter(({ name }) => name === "holdLot").length, 1);
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});
