# Development

How to build and check this repository. Only `forge/` and `shared/` are deployed.

## Verify a checkout

Use Node 24, the Forge CLI 16.1.0 and the locked dependencies. The build uses the CLI's bundler offline and never logs in.

```bash
npm install -g @forge/cli@16.1.0
cd forge
npm ci
npm run build
npm run check:manifest
npm run check:ui-budget
npm test
npm run test:lifecycle
cd ../bench-bridge
npm ci
npm test
cd ..
node scripts/check-notice.mjs
node --test scripts/judge-rehearsal/rehearsal.test.mjs
node scripts/check-submission.mjs
node scripts/check-claims.mjs
```
