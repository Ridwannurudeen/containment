# Bonus prize write-ups (for owner review)

**Status.** Draft only. Nothing has been selected or submitted. Pinned to commit `5d0fa68`. Each write-up has an inclusion gate: the things that must be true, and verified on the exact judged build, before the owner selects that bonus in the form. Bracketed numbers point to the source list at the end.

All lab, lot and customer names below come from the fictional `mass-v3` sample.

## The rules that shape the choice

- The rules list four bonus prizes: Best Agents, Best app with Atlassian MCP, Best Teamwork Graph integration, and Best Marketplace published app [R1].
- A submission names its bonus prizes and gives "any applicable write-up" for each one selected [R2].
- One submission can win at most one grand prize and one bonus prize [R3].
- Whether the form accepts more than one bonus has not been checked, because the form has not been opened [R4]. [OWNER: check when you open the form]

## Recommendation

**Recommendation under the decision rule: Best Teamwork Graph integration, unless Rovo is shown live by Sun 21:00 WAT.**

Teamwork Graph is built and passed its staging check: "Teamwork Graph found 1 candidate that direct links did not" (verified on staging candidate 3, 19 Dec 2026) [26]. Its write-up goes into the form only once its gate passes on the judged build. [VERIFY LIVE] (checklist row 27)

Best Agents is blocked on the owner enabling Rovo: the staging site showed no Rovo entry point (verified on staging candidate 4, 19 Dec 2026), so live invocation is unproven [27]. [VERIFY LIVE] (checklist row 27)

Decision rule: if Rovo is not shown live by Sun 21:00 WAT, recommend the Best Teamwork Graph integration bonus. If Rovo is shown live by that time, Best Agents' gate can pass and it joins the pick.

MCP's proof needs an external OAuth client plus the live enforcement test, and Marketplace needs paperwork that does not exist yet.

| Bonus | Qualifying text (rules) | What the app has today | Supported now? |
| --- | --- | --- | --- |
| Best Agents | `rovo:agent`, `rovo:agentConnector`, or reusable `rovo:skill` and `rovo:action` modules other agents can invoke as tools [R1] | `rovo:agent`, `rovo:skill` and four actions [1][2] | Modules present; **gate blocked on the owner enabling Rovo**: no Rovo entry point on staging candidate 4, 19 Dec 2026 [27]; live invocation `[VERIFY LIVE]` (checklist row 27) |
| Best app with Atlassian MCP | Exposes tools through the Atlassian MCP server with `rovo:mcp`; may add open-source skill.md files [R1] | `rovo:mcp` with the same four tools [3] | **Not yet supported**: live MCP test open [6] |
| Best Teamwork Graph integration | Connects data into the graph and/or consumes data from the Teamwork Graph API [R1] | Consumes Teamwork Graph as the current user: linked items, parent and siblings, and items two links away, each source-labelled; one Graph-only clue in the fictional sample [4][8][23] | Built; staging PASS on candidate 3, 19 Dec 2026 ("Teamwork Graph found 1 candidate that direct links did not") [26]; judged-build gate `[VERIFY LIVE]` (checklist row 27) (section 3 gate) |
| Best Marketplace published app | Published to the Marketplace, or submitted for listing, with the listing or review-ticket link [R1] | Nothing listed or submitted | **Not yet supported**: no review ticket |

If the form accepts several bonuses, select Best Teamwork Graph integration and Best Agents, each only once its gate has passed, then any other bonus whose gate has passed. If it accepts one, select Best Teamwork Graph integration unless Best Agents' gate has passed by Sun 21:00 WAT.

---

## 1. Best Agents (blocked on owner enabling Rovo)

**Gate status, 19 Dec 2026: blocked on the owner enabling Rovo.** The staging site showed no Rovo entry point (verified on staging candidate 4, 19 Dec 2026), so live invocation has not been shown [27]. If Rovo is not shown live by Sun 21:00 WAT, recommend the Best Teamwork Graph integration bonus. [VERIFY LIVE] (checklist row 27)

### Draft write-up

Containment ships a native Rovo agent, **Containment look-back**, with one Rovo skill and four Rovo actions [1][2]. They answer the questions a quality team asks right after a calibration fails, from the evidence the person asking is allowed to see:

- `run_lookback`: compute the current look-back for a failed Calibration, by Jira key, under the saved onset policy. It returns the evidence revision and a hash for follow-up questions.
- `list_suspect_results`: page through the failed and indeterminate results.
- `explain_verdict`: explain one measurement or one lot, including the lot's recorded approval state, kept separate from the evidence revision.
- `check_fit_for_use`: read an instrument's recorded refusal conditions, such as failed or suspect calibration ancestry.

The skill, `asfound-lookback-review`, depends only on those four tools [2], so it is built to be reused by other agents. [VERIFY LIVE: confirm reuse on the judged build before claiming it.] (checklist row 27)

The design choice that matters: every action is read-only (`actionVerb: GET`) [2]. The agent can tell you that GP-26Q4 needs review and why, and what release needs. It cannot hold the lot, approve it, draft a notice or release it. Those stay human actions in the Forge panel, and the Jira workflow validator enforces the second-person rule on the transition itself [5][9]. That split is deliberate: an agent explains the evidence; people make the decision; Jira enforces it.

Where it helps in the sample: after the two-reading correction, the totals stay at 49 still conform, 8 now fail and 8 indeterminate, but Customer B leaves the review list and GP-26Q4 goes from 7 to 8 results needing review [10]. Asked about GP-26Q4, the agent returns the current evidence revision and that the lot's recorded approval no longer matches it. [VERIFY LIVE: confirm the exact answer on the judged build before quoting it.] (checklist row 27)

The agent reads under the asking person's own Jira access. User-scoped Jira checks gate the evidence before any protected data is read, and holder and approver IDs are left out of replies [9].

An offline evaluation suite puts 34 judge-style questions to the agent's real handlers over the fictional sample [25]. Every reply is checked to cite the evidence revision, give a concrete next step, state `saved: false`, contain no account ID, and claim no save, change, hold, approval, release or notice. The suite audits that every SQL statement is a read and every Jira request is a GET without comment or transition paths. A separate test walks `list_suspect_results` across pages by `continuationHash` and refuses to continue after an edit mid-walk [25].

[OWNER: add one sentence and a timestamp for where the agent appears in the video.]

### Inclusion gate (all must be true before selecting it)

1. The judged production build is deployed and installed from the final link. [OWNER]
2. `node scripts/check-manifest-schema.mjs` passes with a Forge CLI that accepts `app.rovo`, and the result is kept with the manifest SHA-256 [11]. Atlassian requires `app.rovo` for deployments with `rovo:skill` or `rovo:mcp` from 5 January 2027, the opening day of judging, and the CLI installed when this was written rejects the field [12].
3. On that build, a person opens Rovo, finds **Containment look-back**, asks about the sample failure and gets an answer that matches `docs/numbers.md` and cites the current evidence hash [13]. Self-test's **Rovo/MCP handlers** row is not enough: it calls the app's own handler, not Rovo chat [14]. [VERIFY LIVE] (checklist row 27)
4. A restricted user gets a refusal, not data, for evidence they cannot see [15]. [VERIFY LIVE] (checklist row 27)
5. The agent makes no write during the check: no comment, property or status change [9]. [VERIFY LIVE] (checklist row 27)
6. The video shows the agent answering on the judged build. [OWNER]

### Do not claim

- That the agent is assignable, can be @mentioned, or picks up work items. The connector and assignment path were removed from this release [16].
- That the agent takes physical readings or generates recorded checks [16].
- That the agent approves, holds or releases anything.

---

## 2. Best app with Atlassian MCP (not yet supported)

### Draft write-up

Containment exposes the same four read-only tools through Atlassian MCP with the `rovo:mcp` module [3]. An administrator turns the tools on under Connected apps, and an authorized MCP client can ask Containment for a look-back, the suspect results, a verdict explanation or an instrument's refusal conditions before it acts on a measurement [17].

The strongest version of this entry is not the tool list. It is the refusal: an external agent using Atlassian's separate Jira MCP server tries to release held lot GP-26Q4, and Jira refuses because the Containment validator finds no current second-person approval [6]. The MCP tools tell the agent why. [VERIFY LIVE] (checklist row 27)

[OWNER: link a public skill.md for third-party agents, if you publish one. The repository's `docs/SKILL.md` describes an older internal integration contract and needs rewriting against the four shipped tool schemas before it is public.]

### Inclusion gate

1. The release checklist's G4 row passes on the judged build: tools enabled in Connected apps, an authorized external client connected through OAuth, a live verdict and explanation from Containment, and an attempted `transitionJiraIssue` on held GP-26Q4 that Containment refuses with the Jira status history unchanged [6]. The checklist itself says to gate the bonus on that observed result, and that a tool or permission error leaves enforcement unproven [6].
2. Denied evidence access is tested and refused [6].
3. The `app.rovo` schema check in the Best Agents gate passes [11][12].
4. Any public skill.md matches the shipped tool names and inputs exactly [2].

Until all four pass, leave this bonus out of the form and out of the video.

---

## 3. Best Teamwork Graph integration (staging PASS; judged-build gate open)

**Staging status, 19 Dec 2026: PASS on candidate 3.** The Linked onset candidates check found one Graph-only clue: "Teamwork Graph found 1 candidate that direct links did not." The clue was labelled "Teamwork Graph: two links away" [26]. A staging receipt is not proof on the judged build; run the gate below there. [VERIFY LIVE] (checklist row 27)

### Draft write-up

Containment consumes data from the Teamwork Graph to help answer one hard question in a calibration investigation: when did the fault begin? The failed standard's own Jira links show only what someone remembered to link. Starting from the failed standard, Containment asks the Teamwork Graph, as the person looking, for nearby work: items linked to it, its parent and that parent's other children, and items one further link away [8]. Each candidate is labelled with where it came from (`Direct Jira link`, `Teamwork Graph: linked`, `Teamwork Graph: same parent`, `Teamwork Graph: two links away`), and Forge re-reads every one under that person's own Jira access before it is shown [23]. Candidate lists are not stored [7].

In the fictional sample, the graph finds one item that direct links miss: a maintenance follow-up dated 14 July, noting that labels were logged on reference weights during an asset audit. It is linked to the asset-tag ticket, not to the failed standard, so it sits two links away. The panel says so: "Teamwork Graph found 1 candidate that direct links did not." Selecting it previews the look-back under a 14 July onset, and review falls from 16 to 11 [24]. Graph finds are clues for a person to weigh. Only a directly linked event can be proposed as the saved onset, and saving still needs a second person [23][18].

When the graph is unavailable, refused or empty, the panel says which, and any direct-link candidates still show [23][24].

[OWNER: add the video timestamp where the Graph-only clue appears.]

### Inclusion gate (all must be true before selecting it)

Run the Teamwork Graph live-check list (steps 1 to 12 in the Graph change's build report, section 'Exact live-check list for the owner's Install Test 1') on the exact judged build.

1. Installed from the final link as the site's organization administrator; `read:graph:issue:jira` consent text recorded; **Administer Jira** confirmed for configuration (step 1) [19].
2. Fresh sample (Reset, then Create or Run guided setup): 22 work items including the four dated event tickets; `EV-0714-LABEL` links only to `EV-0714-TAG`, with no link or hierarchy relation to REF-100G (steps 2 and 3).
3. Hero figures unchanged: 71, 65, 49 / 8 / 8, 16, customers B and C (step 4).
4. The Graph-only clue appears exactly once, labelled `Teamwork Graph: two links away`, under `Jira links read. Teamwork Graph found 1 candidate that direct links did not. It can omit items without saying so.` (step 5).
5. Selecting it previews 16 to 11 (54 / 4 / 7); only its marker is pressed; it offers no proposal form (step 8).
6. Latency recorded; Self-test's **Teamwork Graph** row reads `ready` inside its 10 s timeout (step 9). An empty answer is not confirmed, not proof of access [14].
7. Missing consent: the panel says Graph returned nothing and any direct candidates still show; restoring consent brings the clue back (step 10).
8. Reset removes all four event tickets with no orphan link; recreating shows the clue exactly once (step 12).
9. The privacy policy's Teamwork Graph section matches the merged wording (query shapes, 200-id cap, four fictional sample work items) [20].
10. The video shows the Graph-only clue on the judged build.

Conditional sentences:
- Keep "its parent and that parent's other children" and the `Teamwork Graph: same parent` label only if steps 6 and 7 pass (PARENT and CHILD accepted on the live site). Otherwise write "items linked to it, and items one further link away" and drop that label.
- If step 11 (a restricted user cannot see `EV-0714-LABEL`) passes, the write-up may add: "A person never sees a graph find they could not open in Jira." Do not add it otherwise.

### Do not claim

- That the Graph clue changes the look-back result. It gives the same 16 to 11 preview as the directly linked asset-tag ticket on the same date.
- That a Graph find can be saved as the onset.
- That the graph returns everything. The panel itself says it can omit items.
- That the app writes data into the graph or ships a Teamwork Graph connector.

---

## 4. Best Marketplace published app (not yet supported)

### Draft write-up

[OWNER: write only once a listing or review ticket exists.] Containment is [listed on / submitted for listing on] the Atlassian Marketplace: [OWNER: listing link or Marketplace review ticket link].

### Inclusion gate

1. A separate Marketplace app identity is used. The judged build stays link-shared and unlicensed, because Atlassian bars link-sharing for an app with manifest licensing or a pending Marketplace submission [21].
2. The listing is submitted only with the owner's explicit approval, and the actual review ticket or listing link is kept [21].
3. The listed app's behaviour matches the submitted build, including test data and optional-feature limits [22].
4. Listing prerequisites are complete: Developer Space publication, billing, partner identity checks, support contact, privacy and security answers [22]. [OWNER]

Nothing for this bonus exists at `5d0fa68`.

---

## Sources

**Pinning note.** These citations are pinned to commit `5d0fa68`, the merged lane head on 20 Dec 2026. Re-pin every citation to the final release head, and re-check each line, before anything is pasted into the form.

App repository, at commit `5d0fa68`:

1. `forge/manifest.yml:22-37`: `rovo:agent` "Containment look-back" with four actions and the skill.
2. `forge/manifest.yml:38-122`: `rovo:skill` `asfound-lookback-review` depending on the four tools; the four `action` modules, each `actionVerb: GET`.
3. `forge/manifest.yml:14-21`: `rovo:mcp` exposing the four tools.
4. `forge/manifest.yml:249`: `read:graph:issue:jira` scope.
5. `forge/manifest.yml:123-130`: `jira:workflowValidator` requiring current second-person approval before release of a held lot.
6. `docs/release/checklist.md:31`: G4 MCP proof, including `transitionJiraIssue` refusal, denied access, and gating the bonus on the observed result.
7. `docs/data-flows.md:17`: Teamwork Graph queried as the user, candidates checked against Jira access, transient.
8. Teamwork Graph change: `forge/ui/src/graph.ts:13-66`, `:124-158` and `:218-236` (curated linked, parent and child queries as the user; two-hop pass; 200-item cap).
9. `docs/data-flows.md:20-21`: workflow enforcement; native Rovo and MCP read-only, user-scoped checks, holder and approver IDs omitted.
10. `docs/numbers.md:41-48`: per-lot review counts, shipped customers, totals unchanged after the correction.
11. `docs/release/checklist.md:14`: manifest schema check with a CLI that supports `app.rovo`.
12. `docs/release/manifest-truth.md:11`: `app.rovo` required from 5 January 2027; installed CLI 16.1.0 schema rejects it.
13. `docs/release/judge-guide.md:61` and `:82`: installer role while the Graph scope ships; asking the agent and checking its evidence hash.
14. `docs/release/checklist.md:38`: Self-test Rovo/MCP handler row is not a Rovo chat or Connected apps check; empty Graph result is not confirmed.
15. `docs/release/checklist.md:17`: ordinary and restricted-user access across panel, Rovo and MCP.
16. `docs/release/remote-keep-or-remove.md:15` and `:18`: assignment and @mention removed from release claims; physical acquisition outside release claims.
17. `docs/release/readme-proposed-changes.md:142`: Connected apps enablement and MCP client steps.
18. `docs/numbers.md:101-105`: onset proposed by one person and approved by another, then used by holds, notices and the gate.
19. Teamwork Graph change: `docs/release/judge-guide.md:61` (install as the site's organization administrator; Administer Jira for configuration).
20. `docs/privacy-policy-draft.md:15`: what the policy says about linked evidence and Teamwork Graph.
21. `docs/release/checklist.md:51`: judge build unlicensed and link-shared; separate Marketplace identity; owner approval; keep the review ticket.
22. `docs/release/checklist.md:48-49`: Marketplace twin verification and listing fields.
23. Teamwork Graph change: `forge/ui/src/Panel.tsx:116-121` and `:388-394` (source labels; proposal only for direct Jira-link events); `forge/src/service.ts:2030-2219` (every Graph id re-read under the caller's Jira access).
24. Teamwork Graph change: `docs/release/judge-guide.md:74` and `:80` (the two-hop clue, its label and status line, and its 16 to 11 preview).
25. Offline Rovo evaluation: `forge/test/rovo-eval.test.ts:749-774` (reply rubric), `:956-2238` (34 questions), `:2249-2270` (per-question loop), `:2272-2328` (paged walk and mid-walk edit refusal), `:2330-2358` (coverage test).
26. Staging results, 19 and 20 Dec 2026: `docs/release/judge-guide.md:22` and `:80` (candidates 3 to 9; candidate 3: Linked onset candidates, the label `Teamwork Graph: two links away`, and its status line); `docs/release/judge-guide.md:94` (onset approval).
27. Staging results, 19 Dec 2026: `docs/release/judge-guide.md:36` (candidate 4: no Rovo entry point on the site).

Rules (planning folder beside the app repository, `research/`):

- R1. `research/01-ground-truth.md:92-95`: the four bonus prizes and their qualifying text.
- R2. `research/01-ground-truth.md:102` and `:140`: select bonus prizes and provide the write-up.
- R3. `research/01-ground-truth.md:117`: one grand prize and one bonus prize per submission.
- R4. `research/08-rules-and-grand-prize-audit.md:178` and `:187`: multi-bonus behaviour and form fields not verified.
