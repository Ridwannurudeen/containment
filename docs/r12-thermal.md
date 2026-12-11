# R12 item 6: thermal sample selectable at Create (lanes B and A)

Scope: agreed plan section 3, R12 item 6. Lane B: `shared/sample-lab.ts`,
`remote/test/engine.test.ts`. Lane A: `forge/src/{index,service,setup}.ts`,
`forge/static/admin.*`, `forge/test/*`. No manifest, scope, dependency or
remote-source change.

The metrology review has not happened. Mass (`mass-v2`) stays the default.
`sampleLabThermal()` becomes selectable at Create, labelled "unreviewed
sample" wherever it is offered. Nothing claims it was reviewed.

## Problem

The sample is bound in the `LabService` constructor, and production builds
three default (mass) instances: admin/lab, read-only and agent. R9's thermal
test passes only because it constructs the service with `SAMPLES.thermal`.
On a site seeded with thermal through a default instance, `publishNotebook`
would return without publishing, `notebook()` would refuse ("Finish creating
the sample measurements"), and bootstrap, `runLookBack` and Self-test would
look for the mass failure id.

## Design

**Registry (`shared/sample-lab.ts`).** Each `Sample` gains `name` and
`events`. `SAMPLE_THERMAL_EVENTS` adds two fictional dated items on REF-PRT
(ids `EV-PRT-…`, no overlap with v3's `EV-0…`), both inside thermal's suspect
window (after the 8 July ice point, before the 7 October failure):

- a maintenance entry on 21 July (bath fluid replaced, probe inspected);
- a deviation on 2 September: the probe slipped from its stand during a bath
  transfer, with a visual check only. It is after TP-AC2's 12 August
  adjustment, so pinning onset there clears AC2-03. Summaries state what was
  recorded, not a cause.

`SampleId` names the registry keys. `SELECTABLE_SAMPLES = ["mass-v2",
"thermal"]` lists what Create offers (v3 waits for its own flip).
`DEFAULT_SAMPLE_ID = "mass-v2"` and `DEFAULT_SAMPLE =
SAMPLES[DEFAULT_SAMPLE_ID]`; the switch is that one id line. Thermal's
"unreviewed sample" wording is in its `name` line.

**Site sample, not build sample (`forge/src/service.ts`).** A new exported
`sampleOf(records, preferred)` returns `preferred` when every stored record
identity belongs to it, else the first registered sample that holds all of
them, else `preferred`. Mass and thermal share no identity, so a thermal site
always resolves to thermal. `publishNotebook`, `notebook()`, and Create's
event seeding use it (events come from `sample.events`, not a v3 id test). The
sample is never stored in settings: settings are part of the published
notebook, and the default's revision and hashes must not move.

**Create.** `createSample(site, sample = this.sample)`. The admin resolver
reads `payload.sample`: absent means the default; otherwise it must be one of
`SELECTABLE_SAMPLES` exactly, or Create refuses with nothing written. The
admin loop sends the choice on every step. Create still refuses a notebook
holding another sample ("Reset sample lab, then create it again").

**Reset.** Reset already accepts every registered sample's records. Its
lost-create rule changes from "holds a sample other than the constructor's"
to "holds no selectable sample": an interrupted thermal create is refused
with "Retry Create sample lab", and Create with thermal recovers it by
identity label, exactly as within mass. A site holding a non-selectable
sample (the R9 flip case) still recovers and drops as before. `db.reset`
already clears runs, results, measurements, checks, containment, the event
ledger and records for the site.

**Admin (`forge/src/index.ts`, `forge/static/admin.*`).** Bootstrap computes
`ready` and the failure from `sampleOf(records)`, and returns `samples`
(selectable ids and names), `defaultSample` and `sample.id`. `runLookBack`
uses the site sample's failure id. The page gets a Sample select outside the
settings form: options from bootstrap, preselected with the site's sample,
else the default; disabled while sample records exist (Reset first).
**Self-test (`forge/src/setup.ts`)** checks against `sampleOf(records)`.

## Collision analysis

- Record identities, identity labels (`sha256(kind:id)`), measurement, check,
  lot and failure ids: thermal shares none with either mass sample. A test
  asserts this, beside R9's "shared id means identical content" test.
- Event labels hash the standard's issue id, instrument id and event id; the
  SQL event ledger is keyed by site and standard issue id. REF-PRT is its own
  work item, and event ids are disjoint.
- Runs, results, evidence and containment are keyed by Calibration or lot
  issue ids, which Reset deletes with their items.

## Tests (failing first)

- Engine: thermal events on REF-PRT inside the window, in order; pinning onset
  at the deviation moves AC2-03 to "still conforms".
- Forge, both record modes: a default-constructed service creates thermal
  only via the Create argument; run gives 21/4/0; panel, whatIf and
  `investigationContext` (candidates equal the two events) work through a
  second default instance; re-Create is idempotent; Reset leaves no Jira item
  and no SQL residue; mass then thermal and the reverse on one site.
- Refusals both ways; a lost thermal create refused by Reset, recovered by
  Create.
- Disjoint ids; Create with no payload keeps the default counts and hash.
- Admin resolver: payload validation and bootstrap for a thermal site. Admin
  page: the select, its default and lock.

## Removal

One revert of the implementation commit (this note can stay or go with it):
the registry fields, events, `sampleOf`, the Create argument and the select
all live in it. No data migration, but Reset every thermal-seeded site
before deploying the removal: the reverted event-anchor check would stop the
old build's Reset at REF-PRT's event ledger (see Implementation corrections).

**forge lint deferred.** No deploy, login, live test, VPS or Marketplace
action. `remote/src/agent.ts` and the bench path stay mass-only (lane D).

## Implementation corrections

- **Selectable list.** `SELECTABLE_SAMPLES` is derived: the default first,
  then `OPTIONAL_SAMPLES = ["thermal"]`. Reset's reachable set is the
  constructor's sample plus `OPTIONAL_SAMPLES`, so R9's flip tests (a v3
  build resetting a v2 site) keep their recover-and-drop behaviour unchanged.
  Setting `DEFAULT_SAMPLE_ID = "thermal"` then offers thermal alone; keeping
  mass on offer is a second line, adding `"mass-v2"` to `OPTIONAL_SAMPLES`.
- **Event anchor.** REF-PRT is an `instrument`-kind reference: the engine
  signs a `standard`'s as-found differently, so its kind cannot change.
  `jira.ts` `eventSetup` now accepts any sample instrument record as the
  event anchor, instead of only `standard` kind. Project, sample label, SQL
  ledger and ownership checks are unchanged.
