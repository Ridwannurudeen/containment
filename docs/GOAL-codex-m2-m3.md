# Codex goal: Containment M2 and M3, the judge-ready build (2 to 15 Dec 2026)

**Goal:** turn Containment from a remote agent that posts one text comment into a Jira-native product a Codegeist judge can see, touch and verify. Work through the nine checkpoints below in order. Each must be green before the next starts. The hard stop is **Tue 15 Dec 18:00 UTC** (19:00 Lagos), the manifest and scope freeze.

This build decides whether Containment is a grand-prize entry for Atlassian Codegeist 2026 (Specialized Industries; deadline 22 Dec), so aim for the best result: real, complete, tested code with no stubs, no TODOs and no placeholder UI.

Repo: `codegeist-2026/app/` (open this folder in the Codex app). Read these first, in this order:
1. `../ROADMAP.md`: the whole plan. You own the code in Phases 2 and 3 and the code parts of Phases 0 and 1.
2. `README.md` and `docs/m1-review-fixes.md`: what M1 is and why it is built that way.
3. `../research/08-rules-and-grand-prize-audit.md`, sections 2 and 3: the risks and changes behind every checkpoint.
4. `../research/08-raw/fable-redteam.md`, section 5: the metrology errors you fix in checkpoint 2.
5. `../research/07-assignability-test-plan.md`: what is already proven live (assignment, question and resume, workflow-transition trigger, 55- and 65-minute tasks, posting as the app).

## What Containment is (one paragraph)

When a reference standard or instrument fails calibration, Containment re-judges every past measurement down the traceability chain. It gives each result one of three verdicts: still conforms, now fails, or indeterminate. Verdicts are rolled up per lot and per customer. It uses three drift-onset models (step, linear, bounded) and the ILAC G8 decision rule. M1 runs the engine (`remote/src/engine.ts`, pure TypeScript) inside a Rovo `rovo:agentConnector` remote agent (A2A 1.0 JSON-RPC, FIT tokens) on a VPS. Today the lab lives in VPS SQLite and the output is one Jira comment. M2 and M3 make Jira the lab notebook, run the engine on Forge as well, draw the look-back, add the release gate, and give the remote agent the job only it can do: standing beside the instrument.

## Start condition

Start only after the orchestrator says the M1 base commit is on `master`. Then:

```
git switch -c codex/m2-m3
```

Make **one local commit per checkpoint** on that branch (a design-note commit inside a checkpoint is fine).

At the start of each checkpoint, if `master` has moved, run `git merge master`. The orchestrator is finishing the M1 pre-deploy review on `master` in parallel. Resolve conflicts in favour of `master`'s fixes.

## Hard rules

**Git:**
- Never push.
- Never commit to or rewrite `master`.
- Commit messages are plain and describe the change.
- No AI, Claude, Anthropic, Codex or OpenAI attribution, and no `Co-Authored-By` line, anywhere: code, comments, commits or docs.

**Forge and hosts (off-limits):**
- No `forge deploy`, `forge install`, `forge tunnel`, `forge login`, `forge register`, `forge settings` or `forge providers`. `forge lint` is allowed and required.
- Never change `app.id`, the connector key `asfound-balance` or the endpoint key `a2a-json-rpc`. Changing them breaks the judges' install link.
- No SSH, no VPS access, no DNS, no Marketplace actions, no network calls to any Jira or Confluence site or tenant, no logins, no calls to the VPS host. Reading public Atlassian documentation and API specs (developer.atlassian.com and similar) is allowed, read-only and unauthenticated (owner, 11 Dec 2026).

**Secrets and data:**
- Never read or print `remote/deploy/asfound.env` (only the `.example`), Forge credentials, tokens or anything under `~/.config/forge`.
- Never copy anything from `remote/logs/` into fixtures, docs or tests: it holds real account ids and site URLs.
- Fictional fixtures only. Before using any sample company name, check it is not a real medical-device or lab firm. If in doubt, use an obviously invented name.

**Scopes:**
- Prefer no new scopes. Each new scope forces admin re-consent on every install.
- If a checkpoint truly needs one (for example `storage:app`), add it, and list it with the reason under "Scope changes" in the report.
- Keep `manage:jira-configuration` out. Use existing work-item types and an admin-chosen software space. The owner approved `write:project:jira` alongside the existing `read:project:jira` solely for the opt-in fresh software space action, subject to all staging admission checks passing.

**Dependencies:**
- Pin exact versions.
- Use no package with a licence that forbids commercial distribution.
- Record every new dependency, and its licence, in the report.

**Privacy (never loosen):**
- No account ids, work-item text or message previews at rest or in logs on the VPS (roadmap 1.3).
- The confirmer is named in the Jira comment, not stored by us.
- "Reset lab" is admin-only.

**Honesty in the product:**
- Never print "compliant", "ILAC-approved", "certified" or "first".
- Verdict text says "computed evidence; disposition by a qualified person".
- Every assumption (onset model, decision rule, link scale) appears in the evidence.

**Out of scope:**
- Do not edit `README.md`, `../ROADMAP.md`, anything under `../research/`, or the video and submission texts. The orchestrator writes those against your report.

**Unfinished work:**
- If a checkpoint cannot be finished well before the hard stop, revert that checkpoint's partial work.
- Leave every finished checkpoint intact and say so in the report.
- Never leave half a module in the manifest.

**Cleanup:** remove any temp or verification folders you create.

## Checkpoints (in this order)

### 1. M1 loose ends (target Thu 3 Dec)

Files: `remote/src/agent.ts`, `report.ts`, `request.ts`, `brand.ts`, both `package.json` files.
- Close M1's three open items, using `docs/m1-review-fixes.md` for intent:
  - the "at load" evidence text;
  - link validation (reject a calibration link whose standard or instrument is unknown, or whose time ordering is impossible, with a clear message);
  - the ambiguous-instrument question (two ids in one request leads to one INPUT_REQUIRED question, never a guess).
- Rename the packages from `asfound-spike` / `asfound-spike-remote` to `asfound` / `asfound-remote`, and update the "(spike)" descriptions. Keep the product name only in `brand.ts` and the manifest, so the final rename stays a two-line change.
- Logging: remove account ids, site URLs and message previews from logs; keep request ids and timings.
- Tests: one per open item, plus a test asserting that the log lines carry no account id or work-item text.

### 2. Metrology fixes and an honest sample lab (target Sat 5 Dec)

Files: `remote/src/engine.ts`, `sample-lab.ts`, `units.ts`, `test/engine.test.ts`. Fix every point in red team section 5, items 1 to 8:
- **Pass rows are not zero error.** Use the as-found value and U on pass rows as knots, bounded by them. Stop treating a pass as exactly zero.
- **Inheritance only through adjustment.** A child inherits the parent's error only when that calibration adjusted the child to the parent. Add `adjusted: boolean` to `Calibration` (default `true` for back-compatibility of the sample data, shown in the evidence). A verify-only link bounds the child's error by the parent's U instead.
- **Decision rule per result.** Store the decision rule agreed for each measurement (`simple` or `guarded`, with guard band) and re-judge under that same rule. Do not re-judge a simple-acceptance release under a guarded rule (ISO/IEC 17025 7.1.3). Show the rule in the evidence.
- **Interim checks.** An interim check bounds the error within its own U; it does not reset it to zero. Add a check record type and a control-chart series (value, limits, time) that checkpoint 8 will draw.
- **Notation.** u is standard uncertainty and U = k·u. Fix the `U = sqrt(u² + U_b²)` notation in code comments and evidence text so the arithmetic is GUM-correct, and keep k shown.
- **A sample chain where depth matters.** Keep the balance opening (a reference mass, then balances, then something downstream), but choose a lower accuracy ratio so the third level can change verdicts. Alternatively, add a second chain (reference thermometer, then chamber probes, then sterilisation lots) if that is the only honest way.
- **Realistic numbers.** A balance whose resolution can actually show the error, and a realistic lot specification, not 100 g ± 2 mg. Every number must be one a quality manager would believe; state its source in a comment.
- **Standards cited correctly:** ISO 9001 "(2026 edition)" with no clause number unless you can confirm it; "ISO/IEC 17025:2017"; "the FDA QMSR incorporates ISO 13485:2016 by reference". No "ISO impact assessment".

Tests:
- Rewrite the worked rows for the new lab, with the arithmetic in comments.
- Keep the bounded-dominance, sign-flip, depth, hash-stability and roll-up properties.
- Add tests for each fix above.

**Stop-and-report rule:** if a fix changes the verdict of an existing M1 worked row, keep going, but explain each change in the commit message. Put the new headline counts (per verdict, step policy) and the linear and bounded counts in the report. The orchestrator makes them the one number set everywhere (roadmap 0.6).

### 3. Jira is the lab notebook, and the engine on Forge (target Tue 8 Dec)

First commit: `docs/m2-data-model.md`, a short design note covering:
- the record shapes;
- which entity properties you use;
- the Forge SQL tables;
- the trigger;
- the share-the-engine mechanism;
- scopes.

Then build it. Do not wait for review; the orchestrator reviews it asynchronously and may send corrections.
- **Records.** Instrument, Calibration and Lot are ordinary work items of existing types in one admin-chosen **software** space. The agent is missing from the assignee picker in service-management spaces, so never use one. Each item carries an entity property `asfound` with its kind and data:
  - as-found value, U, k, link scale, adjusted, decision rule;
  - lot specification and customer.

  Items are joined by issue links: Calibration → Instrument; Calibration → Standard instrument; Lot → Instrument used. Measurement rows live in Forge SQL, keyed by site and issue id.
- **Admin page.** A `jira:adminPage` with `useAsConfig: true`:
  - pick the software space;
  - "Create sample lab", which builds the checkpoint 2 lab as real work items, links and properties, and is idempotent;
  - "Reset sample lab" (admin only);
  - per-site settings: policy onset model, write-back mode.
- **Engine on Forge.** One source of truth. `engine.ts`, `units.ts` and the types move to `app/shared/`, imported by both `remote/` and `forge/`. If the Forge bundler cannot import from outside `forge/`, use a copy step with a test that fails when the copies differ (hash compare).
- **Forge look-back.** A Forge function runs the look-back on Forge and writes:
  - verdicts per measurement to Forge SQL;
  - roll-ups to the Calibration item's property;
  - one summary comment as the app.
- **Trigger.** A product event (`avi:jira:updated:issue`) fires when a Calibration item moves to a status named "Failed" or is marked failed in its property. It needs no agent and no Rovo credits. The remote agent remains a second door: assigning it the failed Calibration item runs the same look-back.
- Run `forge lint` and fix every error.
- **Live behaviour you cannot test:** system-token create, link and property writes on a real site. Write `scripts/verify-site.md`, a five-minute manual checklist the orchestrator runs after deploy. Keep a fallback flag `ASFOUND_RECORDS=forge-storage`: the records go in Forge SQL only, and just the failure, lot and notice items are mirrored into Jira (roadmap decision trigger 3).
- **Tests:** unit-test the property schema (validation and versioning), sample-lab creation idempotency (with Jira calls mocked), and engine parity between the Forge and remote paths (same input gives the same hash).

### 4. The remote agent reads Jira and keeps no lab (target Wed 9 Dec)

Files: `remote/src/agent.ts`, `store.ts`, `jira.ts`, `server.ts`, `config.ts`.
- The agent reads the lab from Jira at task time, using the system token: links, properties and the measurement rows. M1's SQLite keeps only task state and look-back hashes, with no lab data, account ids or text at rest.
- **The trigger is a structured item, not a sentence.** When assigned, or when the workflow trigger fires on, a Calibration item whose property says failed, the agent reads the property. Free-text parsing stays only as a fallback for chat.
- **Task state is durable.** It survives a service restart mid-task, including a paused INPUT_REQUIRED task. The starter says production "must use durable storage".
- **Context.** Honour the "Space Instructions" Jira sends. Cite the "Relevant Context for This Task" links (procedure, certificate) in the evidence (roadmap 3.5).
- **Multi-app allow-list.** The service accepts a list of app ids (env `ALLOWED_APP_IDS`), so the Marketplace twin works from the same host.
- Per-site settings are read from the Forge config (passed in context or read through the API), not from global env vars.
- **Tests:**
  - restart mid-task resumes;
  - a structured trigger with no text works;
  - a twin app id is accepted and an unknown one gets 401;
  - nothing personal is written to SQLite (assert on the schema and rows).

### 5. Draw the look-back (target Fri 11 Dec)

A `jira:issuePanel` on Calibration items, built in Custom UI (React with Vite, inside `forge/`). Design is a scored fifth of judging, so this has to look like a real product: calm and dense like a calibration certificate. Use the Atlassian Design System tokens (`@atlaskit/tokens`) so it works in light and dark mode.
- **Chain tree** from the failed standard down to every affected instrument, with counts per node.
- **Timeline** from the last pass to the failure, with one dot per measurement coloured by verdict.
- **Onset switch** (step / linear / bounded) that recolours the timeline live, with the policy model marked.
- **Drill-down** per measurement showing the arithmetic: v, the correction, U′, the limits, the rule and the verdict for each model.
- **Lots and customers table** with **Hold** and **Draft notice** buttons (they call checkpoint 6).
- A **Lab page** (`jira:projectPage` or a global page) to edit instruments, calibrations and measurements, plus CSV import. A judge must be able to change one value and watch the panel move within seconds; use Forge Realtime if available, otherwise a refresh on save.
- **States:** loading, empty ("No failed calibration on this item"), error, and keyboard access.
- **Tests:** component tests for the switch recolouring, the drill-down arithmetic matching the engine, and the empty and error states.

### 6. Containment and the release gate (target Sat 12 Dec)

- **Hold.** Puts a Lot item into a held state (a property and a label; a status transition if one exists) with the evidence link.
- **Draft notice.** Creates a customer-notice work item, linked to the lot, from a deterministic template filled with engine numbers only, with no LLM. It is a draft for a human to send.
- **Release gate.** A `jira:workflowValidator` that blocks the transition to a status named "Released" (configurable) on a held lot until a second person signs. The signer must not be the person who placed the hold; the check uses the comment author or a property, never stored account ids on the VPS. The validator must be wired into the sample space's workflow by the admin page if the API allows it. Otherwise "Start here" (checkpoint 7) shows the two-click manual step.
- **Instrument refusal.** When assigned a measurement task while its calibration has lapsed or a standard above it has failed, the remote agent declines, completes with the reason, and posts it. This is the "refuses work" claim in the pitch; it must be real.
- **Tests:** the validator blocks without a second signer and passes with one; the same person cannot sign twice; the notice text matches the engine output; refusal fires on lapsed and suspect status.

### 7. Durability, setup and paperwork code (target Sun 13 Dec)

- **Service unit and health:** `remote/deploy/asfound.service` gets `Restart=always`. Add a `/healthz` that checks the DB and the engine self-test.
- **Probe:** a `scripts/probe.ts` the orchestrator schedules externally. It sends a signed health check and an unsigned request (expects 401) and exits non-zero on failure.
- **"Start here" page.** Steps for a non-contributor judge: install, then create the sample lab, then fail a calibration, then watch. Include a self-test button that checks scopes, space type, links, property write and SQL, and says exactly what to fix.
- **`docs/privacy-policy-draft.md`.** A factual draft of every data flow, taken from the code:
  - what reaches the VPS (tokens, work-item fields, site URL, account ids in transit);
  - what is stored and for how long;
  - what is logged;
  - which third parties are involved.

  The owner finalises it with the host country (roadmap 1.2, Developer Terms 9.5).
- **`NOTICE`.** Every runtime dependency with its licence (roadmap 1.6).
- **Tests:** health and probe exit codes; each self-test failure path gives its message.

### 8. The agent beside the instrument (target Mon 14 Dec)

First commit: `docs/m3-bench.md`, a short design note. The remote agent runs on the VPS and cannot see a USB port, so you need a **bench bridge**: a small Node process on the lab PC that connects **outbound** to the service and is authenticated (per-site pairing code, then a scoped token). It reads the balance over USB serial and relays the readings.
- Support the MT-SICS-style `SI` / `S` stable-weight commands, and one other common protocol if it is simple. Use a pinned serial library.
- Add a **virtual balance** mode (deterministic, with configurable error and noise) as the default, so judges can run it with no hardware.

Then build:
- **Daily check.** Assigned "Daily check BAL-01", the agent asks for the check weight (INPUT_REQUIRED), reads the balance through the bridge, writes the reading to Forge SQL, and the panel's control chart (checkpoint 2 series) updates.
- **Long investigation task.** After a failure, the agent runs the investigation as a long task: it gathers interim-check records, requests re-weighs through the bridge, and narrows indeterminate rows where new evidence allows, never inventing data. It ends with a reviewable result, posted as one comment with a link to the panel.
- **Tests:** the bridge protocol parser (with recorded byte fixtures you write), pairing and authentication, the virtual balance determinism, a daily check end to end with a mocked bridge, and investigation narrowing.

### 9. Engine as tools (optional; only if 1 to 8 are green, target Tue 15 Dec 12:00 UTC)

- Read-only Rovo actions: `check_fit_for_use`, `run_lookback`, `list_suspect_results`, `explain_verdict`.
- A `rovo:skill` that drafts the impact assessment with numbers locked to engine output.
- If the module is available outside EAP, a `rovo:mcp` server with a public `SKILL.md`.
- Adding a skill or MCP module **requires `app.rovo`** in the manifest (enforced 5 Jan 2027). Verify the exact syntax against the Forge docs and changelog. No Forge LLM calls (they are billed to us).
- Skip anything EAP: judges cannot install it. If any part is uncertain, leave it out and say why.

## Verify before each commit

Run before every commit, and all of them again before the last one:
- in `remote/`: `npm test` and `npm run simulate`;
- in `forge/`: the UI tests, the build and `forge lint`;
- the shared-engine parity test.

Never skip or delete a test to get green. If a test is wrong, fix it and explain why in the commit message.

## Report: `docs/GOAL-codex-m2-m3-REPORT.md`

Keep it short. For each checkpoint, give:
- the commit hash;
- the files changed;
- the test counts before and after;
- anything not done, and why.

Then add:
- **New headline numbers** from checkpoint 2 (step, linear and bounded counts on the sample lab).
- **Scope changes**, with the reason for each.
- **New dependencies**, with their licences.
- **Live checks the orchestrator must run** after deploy (from `scripts/verify-site.md`).
- One line per checkpoint on what a reviewer should look at hardest.
