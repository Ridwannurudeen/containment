# Verify a checkout

These checks run offline from the repository root with Node 24, the locked dependencies and, for `forge/`, the globally installed Forge CLI.

```bash
cd forge
npm run build
npm run check:manifest
npm run check:ui-budget
npm test
npm run test:lifecycle
cd ../bench-bridge
npm test
cd ..
node scripts/check-notice.mjs
node --test scripts/judge-rehearsal/rehearsal.test.mjs
node scripts/check-submission.mjs
```

`node scripts/check-submission.mjs` must exit 0 with 0 errors. Live Jira behavior on the judged build is tracked as pending live proof in `README.md` and `docs/release/checklist.md`; `docs/release/claims-ledger.md` maps release copy to its evidence. The archived `remote/` package is excluded from the native release gates.
