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
- Gate: `forge/scripts/check-dom-asserts.mjs` builds a TypeScript program from `forge/tsconfig.json` and
  fails on any `assert.equal/strictEqual/deepEqual/deepStrictEqual/notEqual/...` (including
  `partialDeepStrictEqual` and bare imports) whose first or second argument has a DOM type: Node/Element,
  Window, NodeList, HTMLCollection, alone or inside a union, array, tuple or object literal. Variables,
  `querySelector<T>()`, casts, `await`, indexing and wrappers are all covered, and comments, strings and
  non-DOM `.children`/`.container` properties are not flagged. It scans every `.ts/.tsx` file under
  `forge/test` and `forge/ui/test` (recursively) and fails if either directory contributes no file.
  `forge/scripts/check-manifest.mjs` (`npm run check:manifest`, run by every gate) calls it, and also runs a
  self-check of 23 bad/good samples, so a gate that stops detecting fails the build.
  Standalone: `node scripts/check-dom-asserts.mjs` from `forge/`.

## Limit
Values typed `any` or `unknown` are not detected. Write `assert.ok(a === b)` for nodes in that case.
## Proof
Scratch test (deleted) rendered 2000 list rows with React and compared two `<li>` nodes:
- `assert.equal(nodeA, nodeB)`: failed after 9.5 s, peak 1797 MB (total node processes), and grows with DOM size.
- `assert.ok(nodeA === nodeB)`: failed after 2.1 s, peak 447 MB (that is the node + jsdom + React baseline).
