# Containment

**Approved lot. Changed evidence. Jira refuses the release.**<br>When a lab's reference weight fails calibration, Containment finds what it touched so you can hold the affected lots in Jira. If a reading changes after approval, the approval stops counting.

[![Film cover: a barrier stops an approved lot before the delivery truck, with the words Jira says no](docs/images/film-cover.png)](https://www.youtube.com/watch?v=3Y_zpKr3iXI)

[Watch the 2:47 film](https://www.youtube.com/watch?v=3Y_zpKr3iXI)

Containment is for calibration labs and regulated manufacturers that manage product release in Jira. One failed weight can put dozens of readings, several lots and shipped customers in doubt. Containment traces them, a second person approves each hold, and the release check runs inside Jira's own workflow.

Codegeist 2026, Apps for Specialized Industries. Built on Forge for Jira with Rovo, Atlassian MCP and Teamwork Graph, and no server of my own. All data here is fictional.

## See it work

A 100 g reference weight fails calibration: 65 of 71 measurements are in scope and 16 results need review. Lot `GP-26Q4` is held, then approved. Later, two swapped readings are corrected (`GP-BAL01-03` and `GP-BAL01-17`). The totals have not moved: 49 still conform, 8 now fail and 8 indeterminate.

![Containment compares the correction: equal totals on the left, and on the right the approved lot gaining a failing reading](docs/images/same-totals.png)

| | Before | After |
| --- | --- | --- |
| Results needing review | 16 | 16 |
| Shipped customers needing review | B and C | C only |
| Results needing review in `GP-26Q4` | 7 | 8 |
| Approval on `GP-26Q4` | Current | Out of date |

Same totals, different answer. GP-26Q2 goes from 1 to 0, so Fictional Customer B leaves review and Fictional Customer C stays in review. GP-26Q4 goes from 7 to 8, so its approval no longer counts and Jira refused the move to **Done**.

![Jira's message says the recorded approval covers earlier evidence; the lot stays in To Do and its panel reads Approval out of date](docs/images/refusal.png)

I tried every swap between lots among the 23 readings taken on one balance. There are 151, and all 151 keep the totals, yet 52 exchanges (36 + 16) change which measurements require review and 16 change which shipped customers need review. [See every swap](docs/validation/swap-experiment.md).

## What it does

- **Traces** a failed calibration to its readings, lots and customers.
- **Holds** the lots you choose, and needs a different person to approve each hold.
- **Checks** every move to a configured release status inside Jira's workflow.
- **Previews** a correction and shows which answers change before you save it.
- **Drafts** customer notices for a person to review and send.
- **Records** the evidence for print, download or a Jira attachment.

![Look-back panel for the failed weight: verdict counts, what to do next, and the path from readings to lots to shipped customers](docs/images/look-back.png)

## Try it (judge quickstart)

You need to be an organization admin on a test Jira site with a blank team-managed software project. Use the installation link provided in the Devpost testing instructions.

1. Open Jira Settings (the gear) > Marketplace apps > Take me there, which opens a new tab. In the three-dot menu on the **Containment** row, choose **Configure**, which opens another.
2. Choose a **Software space**, **Work-item type** and **Work-item link type**, then **Run guided setup**.
3. Choose **Open failed calibration**. If the panel is not on the page, click the **View app actions** icon under the title and choose **Look-back**. The first open can take up to about 30 seconds; wait, no click is needed.
4. In **Look-back**, choose **Review containment**, then open lot `GP-26Q4` and try **Done**: Jira refuses. In the lot's **Containment** panel choose **Approve release**, but do not move the lot yet.
5. Choose **Open source calibration**, then **Edit lab** > **CSV import** > **Load corrected export** > **Preview import** > **Import 2 measurements**. This file corrects readings 03 and 20; the story above and the film use 03 and 17, with the same totals. Import this exact file. If you save any other change, the repaired hold becomes yours and a second Jira account must approve it.
6. Go back to `GP-26Q4` and try **Done** again: Jira refuses the old approval. Choose **Repair hold**, then **Approve release**, then move it to **Done**.

The [judge guide](docs/release/judge-guide-final.md) has the full walkthrough and a troubleshooting table.

## How it works

```mermaid
flowchart LR
  A[Failed calibration] --> B[Readings] --> C[Lots] --> D[Customers]
  C --> E[Hold] --> F[Second-person approval] --> G{Release gate}
  G -->|evidence unchanged| H[Done]
  G -->|evidence changed| E
```

| Atlassian product or Forge module | What it does here | Code |
| --- | --- | --- |
| `jira:workflowValidator` | Checks that the approval covers the current evidence before a release | [containment.ts](forge/src/containment.ts) |
| Forge SQL | Stores readings, holds and approvals, each approval tied to a SHA-256 evidence hash | [database.ts](forge/src/database.ts) |
| Custom UI | Panels on the calibration, instrument and lot, plus the Lab page | [App.tsx](forge/ui/src/App.tsx) |
| Rovo agent and skill | Answers what failed, what is held and why | [prompt.md](forge/agent/prompt.md), [skill](forge/skills/asfound-lookback-review/SKILL.md) |
| `rovo:mcp` | Gives outside agents five read-only `GET` tools: `list_open_investigations`, `run_lookback`, `list_suspect_results`, `explain_verdict` and `check_fit_for_use` ([connect yours](SKILL.md)) | [mcp.ts](forge/src/mcp.ts) |
| Teamwork Graph | Finds linked work that helps date the fault | [graph.ts](forge/ui/src/graph.ts) |

## Proof

The judged build is app version 4.6.0, observed on 22 Dec 2026. Each receipt id is a row in [live-receipts.md](docs/release/live-receipts.md).

| What | Result | Receipt or source |
| --- | --- | --- |
| Changed evidence | Jira refused the stale approval, seen live on the judged build | `L14-stale-refusal` |
| Two of my Jira accounts | One repaired the hold and could not approve it, and the other completed the two-account release, seen live on the judged build | `L17-own-hold-block`, `L18-two-account-release` |
| One account, new site | The one-account route reached Done, seen live on the judged build | `L21-one-account-release` |
| Outside tool | Jira refused two release attempts through Atlassian MCP, seen live on the judged build | `L9-mcp-refusal`, `L15-mcp-stale-refusal` |
| Self-test | Six of six, seen live on the judged build | `L2-self-test` |
| New site install | Under a minute, and guided setup in about two minutes, on app version 4.5.0 | `S8-new-site-install`, `S9-guided-setup` |
| Platform | "Runs on Atlassian" badge in Atlassian Administration, on app version 4.3.0 | `S19-atlassian-badge` |
| Automated tests | 3,005 tests in 29 suites pass, including 305 sequences of interrupted writes and recovery | [Evidence](docs/release/evidence.md) |
| Every swap, both action orders | 302 of 302 runs completed in an offline simulation | [Evidence](docs/release/evidence.md) |

![A release attempt through Atlassian's MCP server returns TRANSITION_FAILED, 400: the recorded approval covers earlier evidence](docs/images/mcp-refused.png)

## Repository

| Path | Contents |
| --- | --- |
| `forge/` | The app: manifest, backend, Custom UI, admin page, Rovo prompt and skill, tests |
| `shared/` | The look-back engine and sample labs |
| `docs/` | [Guides, receipts and validation](docs/README.md) |
| `scripts/` | Offline checks and the judge rehearsal |
| `bench-bridge/` | Optional local tool that signs balance readings |

Build and test commands are in [docs/development.md](docs/development.md).

[Scope and limits](docs/release/scope-and-limits.md) · [Permissions](docs/release/permissions.md) · [Data flows](docs/data-flows.md) · [Privacy](https://ridwannurudeen.github.io/containment-legal/privacy) · [Terms](https://ridwannurudeen.github.io/containment-legal/terms) · [Support](https://ridwannurudeen.github.io/containment-legal/) · [MIT licence](LICENSE) · [Third-party notices](NOTICE)
