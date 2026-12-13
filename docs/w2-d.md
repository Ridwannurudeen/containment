# Lane D: remote agent access and data (design)

Problem: the remote read Jira and notebook evidence with the app's system token, so the assigned agent could see evidence the invoking person cannot. It also stored data while the manifest declares compute only.

## Access
1. The actor is the Forge-signed `principal` claim of the invocation token. A task is bound to the digest of that account. `GetTask`, `ListTasks`, `SubscribeToTask`, resume and follow-up replies answer "not found" to anyone else.
2. Every Jira read made for a task uses the invoking person's token (`x-forge-oauth-user`). The system token is never used to read evidence. Without a user token, or when `/myself` under that token is not the principal, the task refuses before any read.
3. Jira then applies issue security. A 401, 403 or 404 on any notebook source, anchor, property or work item gives the same refusal text, so a refusal never reveals whether the item exists. One unreadable source blocks the whole notebook (same rule as `docs/access-contract.md`).
4. The app token still writes (comment, evidence handoff, proposal), but only after `mypermissions` under the user token grants ADD_COMMENTS or EDIT_ISSUES on that work item. Its only reads are `/myself` (the app's own account) and the app's own comment lookup for retry de-duplication, which returns a boolean only.
5. The confirmer named in a handoff is the signed principal. A `userAccountId` in message data is ignored for identity.

## Acceptance
- Authorized assignment only: three-principal tests (user with access, user without project access, system-only assigned agent) in `remote/test/access.test.ts`.
- Restart recovery: continuation and task rows are keyed by namespace and actor; recovery re-reads the notebook as the same actor and runs once (`access.test.ts`).
- Virtual proposals are preview only. No `asfound-check-proposal` is written for the `virtual` reading, so it cannot be accepted as evidence (`bench-agent.test.ts`).
- Stale revision: the pinned Forge revision must equal the loaded one before any run or write, including a yes after a re-pin (`remote-data.test.ts`).
- No duplicate summary comment: claim hashes and app comment lookup (`checkpoint6.test.ts`, lost response and restart retries).

## Data
- Inventory and retention: `docs/remote-data.md`.
- Rows now carry `actor_hash` (SHA-256 of site ID and account ID) and `created_at`. Rows older than the retention window are deleted by a sweep at start and hourly. The log file is trimmed by age.
- Deletion signals: `POST /notebook-trust` with a null revision (reset) and the new `POST /data-deletion` (uninstall or erase) delete the installation's rows.

## Manifest truth (not edited here)
The remote stores task state and hashes on disk, so `compute` alone is not true. Declare storage for the remote and classify it for end-user data (see `docs/remote-data.md`). A Forge function must call `/data-deletion` on uninstall or erase. A Forge function must call `/notebook-trust` with a null revision on sample reset. No new Forge scope: `read:jira-user` (already in the manifest) covers `myself`, and `read:jira-work` covers `mypermissions` and the evidence reads.
