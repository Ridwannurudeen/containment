# R12 item 5: real serial balance

Historical checkpoint. See [current data flows](data-flows.md) for the recorded-check handoff and [NOTICE](../NOTICE) for the bench bridge dependencies.

Scope: agreed plan section 3 R12 item 5 ("Real serial balance; the build never
waits for delivery") on top of R10 lane D. Only `bench-bridge/*`, one existing
helper in `remote/test/bench.test.ts`, this note and `docs/r-report.md` change.
`remote/src`, Forge, the manifest, scopes and both app lockfiles are untouched.
No hardware was connected; no cloud lint, login, deployment, live test, VPS or
Marketplace access. forge lint deferred.

## Contract before code

- Opt-in only. The deterministic virtual instrument stays the default. Serial
  is selected by `--serial <port>` or `BENCH_BRIDGE_SERIAL=<port>`; it cannot be
  combined with `--protocol virtual`, `--line`, stdin input or `--at`.
- Ports are allowlisted: `COM1`-`COM255` on Windows, `/dev/ttyUSB<n>`,
  `/dev/ttyACM<n>` and `/dev/ttyS<n>` on Linux. Anything else is refused before
  any device is opened.
- Settings are enumerated. Defaults are 9600 baud, 8 data bits, no parity,
  1 stop bit, no flow control: the commonly documented MT-SICS factory setting,
  which each instrument's own manual must confirm. Flags `--baud`
  (1200-115200 standard rates), `--data-bits 7|8`, `--parity none|even|odd`,
  `--stop-bits 1|2`, `--handshake none|xon-xoff` and `--timeout-ms` (100-60000,
  default 5000).
- MT-SICS: the bridge attaches its reader, then writes `S\r\n` (send stable
  weight). The first non-empty reply line is the answer. Only `S S <value>
<unit>` parsed by the existing `parseWeightLine` is accepted. `S I` (not
  stable), `S D`, `S +`/`S -` (overload/underload), `ES`/`ET`/`EL` and garbage
  are refused; no retry, no rounding.
- Generic: listen only, no request is sent (there is no common command). Lines
  beginning `US,` (unstable, continuous output) are skipped until a stable
  `ST,` line parses; any other line is refused.
- Lines end at LF with one optional CR. Chunks may split a line or a CRLF, or
  carry several lines. More than 258 buffered bytes without a terminator is
  refused, matching the stdin path. Timeout, `end`, `close`, `error` or a
  failed write before an accepted line all refuse. The port is destroyed on
  every path so the process exits.
- The reading is an ordinary `BenchReading` (`mt-sics` or `generic`, exact
  received line) stamped with the acquisition time (`--at` is refused: the
  bridge, not the user, knows when the line arrived). It is signed by the
  unchanged `signBenchReading` and verified by the unchanged remote verifier.
  The remote cannot distinguish a serial reading from a captured `--line`; the
  docs claim nothing more.
- Failures print only the fixed usage message; the port name, OS error text and
  received bytes are never echoed.

## Dependency

`@serialport/stream` 13.0.0 and `@serialport/bindings-cpp` 13.0.0 (MIT; native
binding loaded through N-API prebuilds), pinned exactly in
`bench-bridge/package.json` with its own lockfile. They are loaded by dynamic
`import()` inside the serial branch only, so the virtual and captured-line
paths, and every test, work without `bench-bridge/node_modules`. The remote and
Forge dependency sets, their lockfiles and `NOTICE` do not change;
`scripts/check-notice.mjs` covers only `remote` and `forge`, so the bridge's
licences are recorded in `docs/r-report.md`.

## Verification

Failing-first tests in `bench-bridge/serial.test.ts` (run with
`node --test bench-bridge/serial.test.ts`) drive the transport through an
in-process stream pair replaying the recorded captures, with mocked timers:
every capture, split/CRLF/multi-line chunks, unstable, overload, error and
garbage replies, generic unstable-then-stable, timeouts, `end`/`close`/`error`
disconnects, write failure, oversized lines, setting and port validation, and
sign-then-verify through `createBenchVerifier`. CLI tests cover the opt-in
rules and a missing port failing closed with the fixed message. Gates: remote
`npm test`, bench-bridge tests, Forge build then test, notice check, Prettier
and `git diff --check`.

## Removal

The design note is one commit; all code, tests, the dependency manifest and
lockfile, USAGE and report changes are a second single commit. `git revert`
of that commit (and optionally this note's) removes serial support completely
and leaves the virtual bridge exactly as R10 lane D shipped it.
