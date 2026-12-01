# As-Found

When a reference standard or instrument fails calibration, As-Found re-judges every measurement it touched down the traceability chain. It reports which ones still conform, now fail or are indeterminate, and which lots and customers need review.

It is a Rovo agent for Jira, built for Codegeist 2026. Assign it a work item, @mention it, or add it to a workflow transition, and it runs the look-back and posts the result on the work item.

- `forge/`: the Forge app. It has one `rovo:agentConnector` ("As-Found", key `asfound-balance`, kept from the spike so existing installs stay valid) speaking A2A 1.0 JSON-RPC with streaming. Its endpoint `a2a-json-rpc` goes to remote `asfound-remote` at `https://asfound.gudman.xyz`.
- `remote/`: the A2A 1.0 service, written in Node 24 and TypeScript on `@a2a-js/sdk` 1.3.0, with storage in `node:sqlite`.
- `docs/m1-review-fixes.md`: the design behind the gate-review fixes.

## What the agent does

1. **It acknowledges at once.** On a trigger (assignment, @mention, workflow transition, or a Rovo chat message), it replies with a Task in `TASK_STATE_WORKING`.
2. **It reads the request.**
   - For a work item, it reads the item with the app's system token, because trigger messages carry only the title.
   - In chat, it reads the message itself.
   - The parser is deterministic, with no LLM, so every number comes from what the person wrote. Example: `REF-100G failed calibration on 2026-11-02, as-found +0.80 mg ± 0.10 mg at 100 g`. The date and the load are optional.
3. **It handles anything that isn't a clean failure.** It completes at once with one line:
   - an unknown instrument;
   - a unit that cannot convert;
   - a sign given in words ("light by");
   - two instruments on one line;
   - a non-ISO date;
   - a work item it could not read;
   - or nothing to do.
4. **It restates the failure and asks to confirm** (`TASK_STATE_INPUT_REQUIRED`). The question includes:
   - the date and its source;
   - the physical meaning ("REF-100G is 0.8 mg above its assigned value and instruments adjusted against it read low");
   - the suspect window and how the as-found is applied;
   - failures recorded for other items that change this result;
   - any earlier look-back this run would replace;
   - the person's own words.

   When the same item already has a failure recorded under another work item or chat, and it has not been recalibrated since, the answer is "replace", "add" or "no" instead of yes/no.
   - "replace" means the new failure corrects the old one. The old record is kept, marked superseded.
   - "add" means it is a further as-found of the same failure.

   If the records change while the question is open, it asks again.
5. **On confirmation, it runs the look-back.** It streams one progress line per affected instrument, then posts the summary and evidence on the work item.
   - Re-running an unchanged item replays the stored result with the same hash and does not post again. A result identical to one already posted for that item is not posted again either.
   - A changed answer supersedes the earlier look-back, which stays on record, and the reply says so.
   - The reply names any as-founds recorded elsewhere that the result rests on, and other look-backs that the new failure makes out of date.
6. **"reset lab" in chat** (the whole message) asks before restoring the sample lab.

Each Jira site (`cloudId`) gets its own lab, seeded with a sample lab on first use.

### The look-back

- **Sign convention.** For a standard, the as-found is d = actual − assigned. For an instrument, it is E = indication − true.
- **Inheritance.** Errors are carried across each calibration link: a relative (span) error scales with the reading, and an offset error is constant. Every error is an affine end b = a + k·v with its expanded uncertainty.
- **Three onset models.**
  - Step: the as-found existed from just after the last known state.
  - Linear: the error moved in a straight line between known states.
  - Bounded: the error was anywhere between the as-left state and each recorded as-found.
- **Known states.** Recorded failures of the same item and of its parents become known states, so the order in which failures arrive doesn't change the answer.
- **Verdicts.** Verdicts follow ILAC G8:09/2019 non-binary rules, with U = sqrt(u² + U_b²) at k = 2, judged at each end of the range.
- **Overall labels.**
  - Out of tolerance at release.
  - Still conforms.
  - Not made worse.
  - Now fails (decided by the policy model: step by default, or `POLICY_MODEL=linear`).
  - Indeterminate.
- **Roll-ups.**
  - Lots, worst first.
  - Shipped lots per customer (a missing customer is shown, never dropped).
  - Unshipped lots to hold.
  - A SHA-256 hash of the lab and the result.
- **Assumptions.** Every assumption is printed in the evidence.

With the sample lab, REF-100G +0.80 mg ± 0.10 mg gives 52 still conform, 3 now fail and 2 indeterminate:
- Acme Medical lots 2289 and 2291, and Nimbus Diagnostics lot 2290, need review.
- Lot 2292 should be held.

## Deploy the service on the VPS

The nginx vhost and TLS for `asfound.gudman.xyz` are live and proxy to `127.0.0.1:8791`. The spike service (`asfound-spike`) used the same port, so stop it first.

```bash
sudo systemctl disable --now asfound-spike
sudo mkdir -p /opt/asfound && sudo cp -r remote /opt/asfound/   # without node_modules, dist, logs, data
cd /opt/asfound/remote
sudo npm ci && sudo npm run build && sudo npm prune --omit=dev
sudo mkdir -p logs data && sudo chown -R asfound:asfound logs data
sudo cp deploy/asfound.env.example /etc/asfound.env               # set FORGE_APP_ID
sudo chown root:asfound /etc/asfound.env && sudo chmod 640 /etc/asfound.env
sudo cp deploy/asfound.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now asfound
curl -s -o /dev/null -w '%{http_code}\n' https://asfound.gudman.xyz/healthz   # 204
```

Task state is held in memory, so a restart drops a paused task. Labs and look-backs live in `DB_FILE`.

There is no schema migration. When a release changes the schema or the evidence wording, start from a fresh `DB_FILE` (move the old one aside): otherwise stored look-backs no longer replay and are re-posted as superseded.

## Deploy the Forge app

From `forge/`, run `forge deploy -e production`. The keys are unchanged, so existing installs stay valid; only the agent's name and description change.

## Local tests

```bash
cd remote && npm ci
npm test            # engine, store, parser, FIT, JSON-RPC and SSE tests
npm run simulate    # end-to-end Jira simulation with a locally signed FIT and a fake Jira API
SIM_TARGET=https://asfound.gudman.xyz node dist/scripts/simulate-jira.js   # unsigned and forged tokens must get 401
```

## Platform facts this relies on (verified on 18 Nov 2026)

- **Invocation types.** Assignment, @mention, workflow-transition "Add agent" and Rovo chat all reach the agent. Automation rules cannot target a remote agent. Source: `../research/07-assignability-test-plan.md`.
- **Trigger messages.** Trigger messages carry only the work item title, so the agent reads the item itself.
- **Long tasks.** Jira re-attaches about every 2 minutes through `GetTask` and `SubscribeToTask`. A 65-minute task completed.
- **Tokens and scopes.** The app's system token can read and comment with `read:jira-work` / `write:jira-work`. The manifest declares the token `auth` block on both the remote and the endpoint.
- **Replies in chat.** Chat replies carry only `contextId`. A middleware maps them to the paused task in that context.
