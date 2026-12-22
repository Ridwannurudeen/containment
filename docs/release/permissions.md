# Permissions and scopes

What the app asks for and what each person needs, from [forge/manifest.yml](../../forge/manifest.yml).

## Manifest scopes

| Scope | Use |
| --- | --- |
| `read:app-data:jira`, `write:app-data:jira` | Forge SQL coordination and app properties |
| `read:jira-work` | Read Jira work items and related work data |
| `read:jira-user` | Read Jira user context |
| `write:jira-work` | Write app-owned work items, properties, labels, comments, links and transitions, and create notice drafts |
| `write:project:jira` | Create the optional fresh team-managed software space from Configure (**Create Jira space**); runs as the Jira administrator running setup |
| `read:workflow:jira` | Read Jira workflow configuration |
| `read:project:jira` | Read Jira project context |
| `write:workflow:jira` | Install the release gate validator in Jira workflows |
| `read:graph:issue:jira` | Read Teamwork Graph issue links for optional onset candidates; declared while Graph ships |
| `report:personal-data` | Report Atlassian accounts for the hourly privacy worker |

The manifest also sets the content style `unsafe-inline`, used for inline styles only (React style props in Custom UI); scripts stay under the default Forge CSP.

## Modules declared

- `rovo:agent` (key `asfound-agent`, name **Containment look-back**)
- `rovo:skill` (key `asfound-lookback-review`)
- `rovo:mcp` (key `asfound-tools`, name **Containment**) exposing the five tools
- five `action` modules, all with `actionVerb: GET`: `check_fit_for_use`, `run_lookback`, `list_suspect_results`, `explain_verdict` and `list_open_investigations`
- `jira:workflowValidator` (key `asfound-release-gate`, name **Containment release gate**)
- `jira:issuePanel` (key `asfound-lookback`, title **Look-back**)
- `jira:issueContext` (keys `asfound-instrument-context` and `asfound-lot-context`, both titled and labeled **Containment**; **Instrument** and **Lot** are status lozenges)
- `jira:projectPage` (key `asfound-lab`, title **Lab**)
- `jira:adminPage` (key `asfound-lab-settings`, title **Containment**, Configure and Get started)
- SQL module `lab-notebook` (MySQL engine)
- triggers: `asfound-calibration-updated` (issue updated), `asfound-calibration-reconcile` (every five minutes) and `asfound-privacy-report` (hourly)

## Jira permissions for people

| Role or action | Jira permissions |
| --- | --- |
| Install and consent | An organization administrator installs and consents while `read:graph:issue:jira` is declared |
| Configure and guided setup | The person running setup needs **Administer Jira**, Browse in the selected space, access to all mapped sample items and Transition on GP-26Q4 for the chosen release transition. The app role needs Browse, Create, Edit, Link, Add comments and Transition in the space. |
| Browse and review | Browse in the space and access to all mapped work items and any drafts shown in the panel |
| Full walkthrough route | In addition to Browse and review: Create in the space, Edit in the space and on both lots and the new draft, Add comments on both lots and the draft, Link on GP-26Q2 and its draft, and Transition on **GP-26Q4** to move the lot |
| Hold and approve GP-26Q4 | Edit and Add comments on **GP-26Q4**. **Approve release** records the second-person approval in Containment; **Transition** in Jira moves the lot. A real human hold needs two distinct authorized people; in the fictional sample walkthrough the fictional technician holds GP-26Q4, so one judge approves under that marker. |
| Import the correction | Edit in the software space and on both mapped lot work items, **GP-26Q2** and **GP-26Q4** |
| Draft a notice | Create in the software space plus Browse, Edit, Add comments and Link on the selected lot and the new draft |

A fresh installation from the distribution link was observed on app version 4.5.0 with a different account (`S8-new-site-install` in [live-receipts.md](live-receipts.md)). It has not been repeated on the judged build.
