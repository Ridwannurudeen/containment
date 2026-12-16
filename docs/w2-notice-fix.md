# W2 Notice Fix

- **Goal**: Make `scripts/check-notice.mjs` verify the native release (`forge` and `bench-bridge`) without requiring archived `remote/node_modules`, and regenerate `NOTICE`.
- **License text sources**: Replace `remote/node_modules/*` standard license reads with verified `forge/node_modules` paths:
  - MIT: `forge/node_modules/@babel/code-frame/LICENSE`
  - ISC: `forge/node_modules/@statsig/js-client/LICENSE`
  - Apache-2.0: `forge/node_modules/@opentelemetry/api/LICENSE`
- **Inventory scope**: Iterate `["forge", "bench-bridge"]` instead of `["remote", "forge", "bench-bridge"]`, and update `NOTICE` header/summary wording accordingly.
- **Verification**: Extend `forge/test/native-release.test.ts` to run `scripts/check-notice.mjs` in a native-only temp tree (no `remote/node_modules`), reject stale `NOTICE`, and reject a disallowed license (`GPL-3.0-only`).
