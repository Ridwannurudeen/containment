/**
 * Simulates Jira's calls end to end against a locally started service:
 * a locally signed FIT, Atlassian's documented ISSUE_ASSIGNMENT payload over SendStreamingMessage,
 * the work item read, a contextId-only chat reply, the look-back stream, and the comment write-back to a fake Jira API.
 *
 * With SIM_TARGET=https://asfound.gudman.xyz it instead probes a deployed service for T3
 * (unsigned and tampered tokens must get 401); valid tokens there can only come from Forge.
 */
import { jsonLinesLogger } from "../src/log.js";
import { RPC_PATH } from "../src/server.js";
import { healthAuthorization, healthSecretFrom } from "../src/health.js";
import {
  assignmentRequest,
  chatReply,
  eventState,
  eventText,
  type JsonRpcEnvelope,
  makeKeys,
  parseSse,
  signFit,
  sseEvents,
  startHarness,
  unsignedToken,
} from "../test/helpers.js";

const started = Date.now();
const failures: string[] = [];

function say(line: string): void {
  console.log(`[+${((Date.now() - started) / 1000).toFixed(1)}s] ${line}`);
}

function check(condition: boolean, label: string): void {
  say(`${condition ? "PASS" : "FAIL"} ${label}`);
  if (!condition) failures.push(label);
}

async function probeTarget(target: string): Promise<void> {
  const post = (authorization?: string) =>
    fetch(`${target.replace(/\/$/, "")}${RPC_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(authorization ? { authorization } : {}),
      },
      body: JSON.stringify(assignmentRequest("SendMessage")),
    });
  const health = await fetch(`${target.replace(/\/$/, "")}/healthz`, {
    headers: {
      authorization: healthAuthorization(healthSecretFrom(process.env)),
    },
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  check(health.status === 204, `GET /healthz -> ${health.status}`);
  const none = await post();
  check(none.status === 401, `no Authorization -> ${none.status}`);
  const unsigned = await post(`Bearer ${unsignedToken()}`);
  check(
    unsigned.status === 401,
    `unsigned (alg none) token -> ${unsigned.status}`,
  );
  const stranger = await makeKeys();
  const forged = await post(`Bearer ${await signFit(stranger.privateKey)}`);
  check(
    forged.status === 401,
    `token signed by a non-Atlassian key -> ${forged.status}`,
  );
}

async function simulate(): Promise<void> {
  const logFile = process.env.LOG_FILE ?? "logs/simulate.jsonl";
  const harness = await startHarness({ log: jsonLinesLogger(logFile) });
  say(`service on ${harness.url}, fake Jira API on ${harness.jira.baseUrl}`);
  try {
    const unsigned = await fetch(`${harness.url}${RPC_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${unsignedToken()}`,
      },
      body: JSON.stringify(assignmentRequest("SendStreamingMessage")),
    });
    check(
      unsigned.status === 401,
      `unsigned request rejected (${unsigned.status})`,
    );

    say(
      `-> CAL-7 is assigned; its summary is "${harness.jira.issues["CAL-7"].summary}"`,
    );
    const assignedAt = Date.now();
    const assignment = await harness.rpc(
      assignmentRequest("SendStreamingMessage"),
    );
    const opening = parseSse(await assignment.text());
    for (const event of opening)
      say(`<- ${eventState(event)} "${eventText(event)}"`);
    const task = opening[0]?.result?.task;
    check(
      Date.now() - assignedAt < 2000,
      `ack in ${Date.now() - assignedAt} ms (< 2000)`,
    );
    check(
      harness.jira.reads.includes("CAL-7"),
      "work item read through the API",
    );
    check(
      eventState(opening.at(-1) as JsonRpcEnvelope) ===
        "TASK_STATE_INPUT_REQUIRED",
      "agent asks to confirm the failure",
    );

    say(`-> user answers "yes" in Rovo chat (contextId only)`);
    const resume = await harness.rpc(
      chatReply("SendStreamingMessage", task.contextId, "yes"),
    );
    const resumed: JsonRpcEnvelope[] = [];
    for await (const event of sseEvents(resume)) {
      resumed.push(event);
      say(
        `<- ${eventState(event)} "${(eventText(event) ?? "").split("\n")[0]}"`,
      );
    }
    const finalText = eventText(resumed.at(-1) as JsonRpcEnvelope) ?? "";
    check(
      finalText.startsWith(
        "REF-100G look-back: 42 still conform, 4 now fail, 11 indeterminate.",
      ),
      "verdict counts match the hand-worked sample lab",
    );
    for (const [row, verdict] of [
      ["BAL01-B-02", "NOW FAILS"],
      ["BAL01-B-03", "INDETERMINATE"],
    ])
      check(
        finalText
          .split("\n")
          .some(
            (line) =>
              line.startsWith(`- ${row} on BAL-01 (`) &&
              line.endsWith(`Overall: ${verdict}.`),
          ),
        `worked row ${row} is ${verdict}`,
      );
    check(
      /DOSE01-03 on DOSE-01 \(REF-100G -> BAL-01 -> DOSE-01\)[^\n]*step:[^;\n]* -> fails[^\n]*Overall: NOW FAILS\./.test(
        finalText,
      ),
      "third-level worked row DOSE01-03 now fails",
    );
    check(
      !finalText.includes("BAL01-B-01 on"),
      "worked row BAL01-B-01 still conforms (not listed)",
    );
    console.log(
      `\n----- final message -----\n${finalText}\n-------------------------\n`,
    );

    check(harness.jira.comments.length === 1, "one comment posted on CAL-7");
    check(
      harness.jira.comments[0]?.authorization ===
        "Bearer system-token-for-test",
      "comment used the app system token",
    );
    check(
      !harness.logs.some((record) =>
        JSON.stringify(record).includes("token-for-test"),
      ),
      "no token values in the log",
    );
  } finally {
    await harness.close();
  }
}

const target = process.env.SIM_TARGET;
await (target ? probeTarget(target) : simulate());
say(
  failures.length ? `${failures.length} check(s) failed` : "all checks passed",
);
process.exitCode = failures.length ? 1 : 0;
