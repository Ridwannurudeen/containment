# Remote agent data

Lane D implementation notes. See [current data flows](data-flows.md) for the release inventory and [manifest status](release/manifest-truth.md) for applied egress declarations. A trusted notebook anchor is a raw numeric Jira ID stored in the hash table. The installation deletion endpoint has no Forge uninstall caller.

This is what the Containment remote agent (`remote/`) keeps, where, and for how long. Paths are relative to `remote/src`. The remote reads Jira only as the invoking person (see `docs/w2-d.md`). It never stores Jira content, lab records, task text, Space Instructions, citations, tokens or display names on disk.

## On disk

### State database (`DB_FILE`, default `data/asfound.db`)

SQLite, opened at `task-store.ts:108` with `secure_delete = ON` and `journal_mode = DELETE`, so deleted rows are overwritten and no write-ahead copy remains. Legacy lab tables from older versions are dropped and the file vacuumed on start (`task-store.ts:112-137`).

| Table | Created | Columns kept | Personal data | Why it is needed |
| --- | --- | --- | --- | --- |
| `tasks` | `task-store.ts:140` | installation digest, site digest, task UUID, context UUID, task state number, status time, last update time, actor digest | Actor digest: SHA-256 of the site ID and the Forge-signed account ID. Pseudonymous. | Lets the owner poll or list a task after a restart. Blocks everyone else. |
| `continuations` | `task-store.ts:147` | installation digest, task UUID, context UUID, a descriptor, update time, actor digest | Actor digest. The descriptor (`task-store.ts:373-382`) holds the work item key, phase, request time, site ID, context UUID, invocation type, and SHA-256 hashes of the open question and context. It holds no text. | Resumes a paused task once, as the same person, after a restart. |
| `lookback_hashes` | `task-store.ts:153` | installation digest, key digest, value, created time, a `retain` flag. The value holds a receipt hash, claim hash, notebook revision hash or raw numeric Jira anchor ID. | An anchor ID links the state to a Jira work item, which can contain personal data. | Evidence receipts and claim hashes stop a retry from writing a second summary comment or handoff. The notebook revision pin and anchor ID (`retain = 1`) let the remote refuse a notebook Forge has not authenticated. |

Rows written before tasks were bound to a person are deleted on start (`task-store.ts:177`).

### Invocation log (`LOG_FILE`, default `logs/invocations.jsonl`)

JSON lines appended at `log.ts:17`. Each `invocation` line (`invocationRecord` in `server.ts`) holds the time, RPC method, request ID, invocation type, work item key, task UUID, FIT issue and expiry times, whether user and system tokens were present, and the trace ID. Other lines record events such as rejected authentication, write-back status, retention failures and deletions, with counts or error class only. Every line is also written to the process standard output (`log.ts:18`), which the retention trim does not touch. The host must rotate or discard that stream within `LOG_RETENTION_DAYS`. Logs hold no token, account ID, task text, request body or IP address (tested in `test/log.test.ts`).

## In memory only

Lost on restart. Nothing here is written to disk.

| Item | Where | Cleared |
| --- | --- | --- |
| Running task sessions, including the notebook read as the person and an in-memory lab copy | `agent.ts:439`, `agent.ts:1575-1579` | When the task ends, on reset, or on erase (`agent.ts:480`). |
| Full task objects for `GetTask` replies (task text and evidence report, not size-capped) | `task-store.ts:185` | With their rows by the retention sweep, on reset and on erase. |
| Sample lab and look-back copy for the default store | `store.ts` (in-memory database) | On erase (`LabStore.eraseLab`). |
| Context to task mapping, write-back queue | `agent.ts:441-442` | When the task ends, on reset, or on erase. |
| Bench reading nonces | `bench.ts:150` | When they expire. At most 2048. |
| The working lab store | `store.ts:156` (`:memory:`) | On restart. |

## Retention

Defaults are in `retention.ts:14`. Each can be set by environment variable (`config.ts:60-65`).

| Data | Default | Variable |
| --- | --- | --- |
| Tasks, continuations and the in-memory task copy, measured from the last update | 30 days | `TASK_RETENTION_DAYS` |
| Evidence receipts and claim hashes with `retain = 0` | 90 days | `HASH_RETENTION_DAYS` |
| Invocation log lines | 14 days | `LOG_RETENTION_DAYS` |
| Sweep interval | 60 minutes | `RETENTION_SWEEP_MINUTES` |

The sweep runs at start and then on the interval, using `DurableTaskStore.purgeExpired` and `trimLog`. The trim also drops log lines without a readable timestamp. The sweep skips `retain = 1` rows. That includes current notebook pins and anchors and legacy rows marked retained on upgrade because the migration cannot distinguish older pins or anchors from receipts. Forge can replace the pin and anchor with their project keys. Retained legacy receipts and claims survive both the sweep and Reset and require explicit installation erasure for bulk removal.

## Deletion signals

| Signal | Endpoint | Effect |
| --- | --- | --- |
| Sample or notebook reset | `POST /notebook-trust` with `revision: null` and `anchorIssueId: null` | Deletes the target project's pin and anchor and the installation's continuations and live tasks. Task metadata remains subject to its retention window, and any paused task is cancelled. Receipts and claims stay so Forge can verify existing handoffs. |
| Explicit installation erase | `POST /data-deletion` with `{"scope":"installation"}` | Deletes the installation's tasks, continuations, receipts, claims, pins, anchors and in-memory sessions. Returns the counts. |

Both endpoints accept only a Forge Invocation Token from the app's own Forge functions (`lab-resolver`, `lab-ui-resolver`, `lab-issue-updated`, `lab-reconcile`). The A2A agent module gets 403. Log lines are not split by installation. They age out within `LOG_RETENTION_DAYS`.

## What the manifest and privacy policy should say

The remote stores the data above. A `compute`-only declaration is not accurate. See `docs/w2-d.md` for the manifest change and the Forge calls still needed.
