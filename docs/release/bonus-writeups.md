# Bonus prize write-ups (for owner review)

**Status.** Draft only. Nothing has been selected or submitted. Written against commit `025e5b4`. Each write-up has an inclusion gate: the things that must be true, and verified on the exact judged build, before the owner selects that bonus in the form. Bracketed numbers point to the source list at the end.

All lab, lot and customer names below come from the fictional `mass-v3` sample.

## The rules that shape the choice

- The rules list four bonus prizes: Best Agents, Best app with Atlassian MCP, Best Teamwork Graph integration, and Best Marketplace published app [R1].
- A submission names its bonus prizes and gives "any applicable write-up" for each one selected [R2].
- One submission can win at most one grand prize and one bonus prize [R3].
- Whether the form accepts more than one bonus has not been checked, because the form has not been opened [R4]. [OWNER: check when you open the form]

## Recommendation

**Owner's current pick: Best Agents.** Its qualifying modules are in the manifest today, and its remaining proof is the lightest: an in-product Rovo check on the judged build. MCP's modules are also in the manifest, but its proof needs an external OAuth client plus the live enforcement test, and Graph and Marketplace need evidence or paperwork that does not exist yet.

| Bonus | Qualifying text (rules) | What the app has today | Supported now? |
| --- | --- | --- | --- |
| Best Agents | `rovo:agent`, `rovo:agentConnector`, or reusable `rovo:skill` and `rovo:action` modules other agents can invoke as tools [R1] | `rovo:agent`, `rovo:skill` and four actions [1][2] | Modules present; live invocation `[VERIFY LIVE]` |
| Best app with Atlassian MCP | Exposes tools through the Atlassian MCP server with `rovo:mcp`; may add open-source skill.md files [R1] | `rovo:mcp` with the same four tools [3] | **Not yet supported**: live MCP test open [6] |
| Best Teamwork Graph integration | Connects data into the graph and/or consumes data from the Teamwork Graph API [R1] | Optional read of linked work items as the current user [4][7] | **Not yet supported**: keep criterion unproven [8] |
| Best Marketplace published app | Published to the Marketplace, or submitted for listing, with the listing or review-ticket link [R1] | Nothing listed or submitted | **Not yet supported**: no review ticket |

If the form accepts several bonuses, the order is Best Agents, then any other bonus whose gate has passed. If it accepts one, Best Agents.

---

## 1. Best Agents (recommended)

### Draft write-up

As-Found ships a native Rovo agent, **As-Found look-back**, with one Rovo skill and four Rovo actions [1][2]. They answer the questions a quality team asks right after a calibration fails, from the evidence the person asking is allowed to see:

- `run_lookback`: compute the current look-back for a failed Calibration, by Jira key, under the saved onset policy. It returns the evidence revision and a hash for follow-up questions.
- `list_suspect_results`: page through the failed and indeterminate results.
- `explain_verdict`: explain one measurement or one lot, including the lot's recorded approval state, kept separate from the evidence revision.
- `check_fit_for_use`: read an instrument's recorded refusal conditions, such as failed or suspect calibration ancestry.

The skill, `asfound-lookback-review`, depends only on those four tools [2], so it is built to be reused by other agents. [VERIFY LIVE: confirm reuse on the judged build before claiming it]

The design choice that matters: every action is read-only (`actionVerb: GET`) [2]. The agent can tell you that GP-26Q4 needs review and why, and what release needs. It cannot hold the lot, approve it, draft a notice or release it. Those stay human actions in the Forge panel, and the Jira workflow validator enforces the second-person rule on the transition itself [5][9]. That split is deliberate: an agent explains the evidence; people make the decision; Jira enforces it.

Where it helps in the sample: after the two-reading correction, the totals stay at 49 still conform, 8 now fail and 8 indeterminate, but Customer B leaves the review list and GP-26Q4 goes from 7 to 8 results needing review [10]. Asked about GP-26Q4, the agent returns the current evidence revision and that the lot's recorded approval no longer matches it. [VERIFY LIVE: confirm the exact answer on the judged build before quoting it]

The agent reads under the asking person's own Jira access. User-scoped Jira checks gate the evidence before any protected data is read, and holder and approver IDs are left out of replies [9].

[OWNER: add one sentence and a timestamp for where the agent appears in the video.]

### Inclusion gate (all must be true before selecting it)

1. The judged production build is deployed and installed from the final link. [OWNER]
2. `node scripts/check-manifest-schema.mjs` passes with a Forge CLI that accepts `app.rovo`, and the result is kept with the manifest SHA-256 [11]. Atlassian requires `app.rovo` for deployments with `rovo:skill` or `rovo:mcp` from 5 January 2027, the opening day of judging, and the CLI installed when this was written rejects the field [12].
3. On that build, a person opens Rovo, finds **As-Found look-back**, asks about the sample failure and gets an answer that matches `docs/numbers.md` and cites the current evidence hash [13]. Self-test's **Rovo/MCP handlers** row is not enough: it calls the app's own handler, not Rovo chat [14]. [VERIFY LIVE]
4. A restricted user gets a refusal, not data, for evidence they cannot see [15]. [VERIFY LIVE]
5. The agent makes no write during the check: no comment, property or status change [9]. [VERIFY LIVE]
6. The video shows the agent answering on the judged build. [OWNER]

### Do not claim

- That the agent is assignable, can be @mentioned, or picks up work items. The connector and assignment path were removed from this release [16].
- That the agent takes physical readings or generates recorded checks [16].
- That the agent approves, holds or releases anything.

---

## 2. Best app with Atlassian MCP (not yet supported)

### Draft write-up

As-Found exposes the same four read-only tools through Atlassian MCP with the `rovo:mcp` module [3]. An administrator turns the tools on under Connected apps, and an authorized MCP client can ask As-Found for a look-back, the suspect results, a verdict explanation or an instrument's refusal conditions before it acts on a measurement [17].

The strongest version of this entry is not the tool list. It is the refusal: an external agent using Atlassian's separate Jira MCP server tries to release held lot GP-26Q4, and Jira refuses because the As-Found validator finds no current second-person approval [6]. The MCP tools tell the agent why. [VERIFY LIVE]

[OWNER: link a public skill.md for third-party agents, if you publish one. The repository's `docs/SKILL.md` describes an older internal integration contract and needs rewriting against the four shipped tool schemas before it is public.]

### Inclusion gate

1. The release checklist's G4 row passes on the judged build: tools enabled in Connected apps, an authorized external client connected through OAuth, a live verdict and explanation from As-Found, and an attempted `transitionJiraIssue` on held GP-26Q4 that As-Found refuses with the Jira status history unchanged [6]. The checklist itself says to gate the bonus on that observed result, and that a tool or permission error leaves enforcement unproven [6].
2. Denied evidence access is tested and refused [6].
3. The `app.rovo` schema check in the Best Agents gate passes [11][12].
4. Any public skill.md matches the shipped tool names and inputs exactly [2].

Until all four pass, leave this bonus out of the form and out of the video.

---

## 3. Best Teamwork Graph integration (not yet supported)

### Draft write-up

As-Found consumes data from the Teamwork Graph. When a team is working out when a fault began, the Look-back panel queries linked work items for the failed calibration through the Teamwork Graph as the current user [4][7]. Forge then checks every candidate against that user's own Jira access before showing it, and the candidates are not stored [7]. A dated work item found this way, such as an asset-tag ticket, can be previewed as a possible onset and, if a second person approves it, saved [18]. Direct Jira links remain the fallback whenever the graph returns nothing [8].

[OWNER: add the concrete case from staging: the work item the graph found that direct links did not, its date, and what it changed in the look-back.]

### Inclusion gate

1. The keep criterion is met on the judged build: the same user verifies at least one eligible dated onset candidate from the graph that is absent from direct Jira links, with the source work item, its date, and results for a permitted and a denied user recorded [8].
2. Installation and consent are verified with an organization administrator, which the Graph scope needs while it ships [13][19].
3. Self-test's **Teamwork Graph** row returns a confirmed result. An empty answer counts as not confirmed, not as proof of access [14]. [VERIFY LIVE]
4. The privacy policy's Teamwork Graph section matches what the build sends [20].

The current release file recommends dropping Graph unless staging proves an additional candidate [8]. [OWNER: record your current keep or drop decision here.] If Graph is dropped, delete this write-up.

---

## 4. Best Marketplace published app (not yet supported)

### Draft write-up

[OWNER: write only once a listing or review ticket exists.] As-Found is [listed on / submitted for listing on] the Atlassian Marketplace: [OWNER: listing link or Marketplace review ticket link].

### Inclusion gate

1. A separate Marketplace app identity is used. The judged build stays link-shared and unlicensed, because Atlassian bars link-sharing for an app with manifest licensing or a pending Marketplace submission [21].
2. The listing is submitted only with the owner's explicit approval, and the actual review ticket or listing link is kept [21].
3. The listed app's behaviour matches the submitted build, including test data and optional-feature limits [22].
4. Listing prerequisites are complete: Developer Space publication, billing, partner identity checks, support contact, privacy and security answers [22]. [OWNER]

Nothing for this bonus exists at `025e5b4`.

---

## Sources

App repository, at commit `025e5b4`:

1. `forge/manifest.yml:22-37`: `rovo:agent` "As-Found look-back" with four actions and the skill.
2. `forge/manifest.yml:38-122`: `rovo:skill` `asfound-lookback-review` depending on the four tools; the four `action` modules, each `actionVerb: GET`.
3. `forge/manifest.yml:14-21`: `rovo:mcp` exposing the four tools.
4. `forge/manifest.yml:249`: `read:graph:issue:jira` scope.
5. `forge/manifest.yml:123-130`: `jira:workflowValidator` requiring current second-person approval before release of a held lot.
6. `docs/release/checklist.md:31`: G4 MCP proof, including `transitionJiraIssue` refusal, denied access, and gating the bonus on the observed result.
7. `docs/data-flows.md:15`: Teamwork Graph queried as the user, candidates checked against Jira access, transient.
8. `docs/release/graph-keep-or-drop.md:3`: recommended drop unless staging proves an additional candidate; the keep test.
9. `docs/data-flows.md:18-19`: workflow enforcement; native Rovo and MCP read-only, user-scoped checks, holder and approver IDs omitted.
10. `docs/numbers.md:41-48`: per-lot review counts, shipped customers, totals unchanged after the correction.
11. `docs/release/checklist.md:14`: manifest schema check with a CLI that supports `app.rovo`.
12. `docs/release/manifest-truth.md:11`: `app.rovo` required from 5 January 2027; installed CLI 16.1.0 schema rejects it.
13. `docs/release/judge-guide.md:8` and `:27`: installer role while the Graph scope ships; asking the agent and checking its evidence hash.
14. `docs/release/checklist.md:38`: Self-test Rovo/MCP handler row is not a Rovo chat or Connected apps check; empty Graph result is not confirmed.
15. `docs/release/checklist.md:17`: ordinary and restricted-user access across panel, Rovo and MCP.
16. `docs/release/remote-keep-or-remove.md:15` and `:18`: assignment and @mention removed from release claims; physical acquisition outside release claims.
17. `docs/release/readme-proposed-changes.md:130`: Connected apps enablement and MCP client steps.
18. `docs/numbers.md:101-105`: onset proposed by one person and approved by another, then used by holds, notices and the gate.
19. `docs/release/manifest-truth.md:43`: Graph kept for the owner's staging decision; organization administrator while the scope ships.
20. `docs/privacy-policy-draft.md:15`: what the policy says about linked evidence and Teamwork Graph.
21. `docs/release/checklist.md:51`: judge build unlicensed and link-shared; separate Marketplace identity; owner approval; keep the review ticket.
22. `docs/release/checklist.md:48-49`: Marketplace twin verification and listing fields.

Rules (planning folder beside the app repository, `research/`):

- R1. `research/01-ground-truth.md:92-95`: the four bonus prizes and their qualifying text.
- R2. `research/01-ground-truth.md:102` and `:140`: select bonus prizes and provide the write-up.
- R3. `research/01-ground-truth.md:117`: one grand prize and one bonus prize per submission.
- R4. `research/08-rules-and-grand-prize-audit.md:178` and `:187`: multi-bonus behaviour and form fields not verified.
