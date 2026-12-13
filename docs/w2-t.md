# w2-t: no DOM nodes in test equality asserts

## Cause
Forge UI test runs grew to 10-42 GB (watchdog log). A failing `assert.equal` or `assert.deepEqual` on a
JSDOM element makes node:test inspect and diff the node. React-rendered nodes carry enumerable
`__reactFiber$...` and `__reactProps$...` keys that lead into the whole fiber tree, so one failure
serialises the entire app.

## Change
- 48 DOM-node equality asserts became boolean asserts, with the same condition:
  - `assert.equal(view.queryByRole(...), null)` is now `assert.ok(view.queryByRole(...) === null)`.
  - `assert.equal(document.activeElement, tab)` is now `assert.ok(document.activeElement === tab)`.
- Files: `forge/ui/test/{amend,components,r10-components,r12-impact}.test.tsx` and
  `forge/test/admin-ui.test.ts`. No test was added or removed, so the count is unchanged.
- Gate: `forge/scripts/check-dom-asserts.mjs` scans `forge/test` and `forge/ui/test` and fails on any
  `assert.equal/strictEqual/deepEqual/deepStrictEqual/notEqual/...` whose first or second argument ends in a
  node expression (`querySelector(All)`, `queryBy*/getBy*/findBy*`, `getElementById`, `closest`,
  `activeElement`, `parentElement`, `firstChild`, `children`, `childNodes`, `container`, `document.body`, ...).
  `forge/scripts/check-manifest.mjs` (`npm run check:manifest`, run by every gate) calls it.
  It also runs on its own: `node scripts/check-dom-asserts.mjs` from `forge/`.

## Limit
The gate reads expressions, not types. A node held in a variable (`assert.equal(button, other)`) is not
caught. Write `assert.ok(button === other)` in that case.

## Proof
Scratch test (deleted) rendered 2000 list rows with React and compared two `<li>` nodes:
- `assert.equal(nodeA, nodeB)`: failed after 9.5 s, peak 1797 MB (total node processes), and grows with DOM size.
- `assert.ok(nodeA === nodeB)`: failed after 2.1 s, peak 447 MB (that is the node + jsdom + React baseline).
