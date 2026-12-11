# Local bench bridge

Requires Node 24 or newer. This CLI makes no network calls. Its optional serial
transport (below) is implemented and tested against a simulated port only; it
has not been exercised on physical hardware. `captures.json` contains fictional
protocol examples for offline tests. It does not establish that physical
hardware was connected or that a reading was acquired from a balance.

Provide `BENCH_BRIDGE_SECRET` through the process environment using your secret
manager. The shared secret must contain at least 32 UTF-8 bytes. The CLI has no
secret flag and never prints the secret. An unconfigured remote refuses signed
envelopes; its explicitly selected local virtual path remains a simulation.

Copy the challenge UUID from the waiting check task and provide its intended
reading timestamp in UTC ISO format. Replace the illustrative challenge and
timestamp below with the current task's challenge and the actual current reading
time. Both the reading and its signature must be within 120 seconds of intake;
historical readings cannot be backdated into the look-back. The default is the deterministic fictional
BAL-01 / REF-B indication of 100000.0 mg:

```powershell
node bench-bridge/run.ts --challenge 6e959e2e-872a-4416-9a57-22cd62594768 --at 2026-12-11T12:00:00.000Z
```

For a recorded stable line, select its protocol. The default instrument and
reference IDs are BAL-01 and REF-B; both can be supplied explicitly:

```powershell
node bench-bridge/run.ts --challenge 6e959e2e-872a-4416-9a57-22cd62594768 --at 2026-12-11T12:00:00.000Z --protocol mt-sics --line 'S S     100.0000 g' --instrument-id BAL-01 --reference-id REF-B
'ST, +100000.0 mg' | node bench-bridge/run.ts --challenge 6e959e2e-872a-4416-9a57-22cd62594768 --at 2026-12-11T12:00:00.000Z --protocol generic
```

The parser accepts a single MT-SICS stable `S S` line or generic stable `ST,`
line with a decimal weight and `mg`, `g`, `kg` or `ug`. Signs may be separated
from the digits by spaces. Stdin may end in one LF or CRLF; embedded or multiple
lines, unstable status, overload, exponents, unknown units and lines longer than
256 UTF-8 bytes are rejected. IDs are 1–64 ASCII letters, digits, `.`, `_`, `:`
or `-`, beginning with a letter or digit. Timestamps must be a real UTC ISO date
with seconds and optional three-digit milliseconds.

Success prints exactly one JSON envelope to stdout. Paste the complete envelope
as the authenticated follow-up to the waiting task within 120 seconds of signing.
Failure exits with status 1 and writes only a fixed usage message to stderr.
The envelope is not a request to a remote service and does not save or accept a
check by itself.

The envelope has exactly `{body, authorization}`. `body` is the exact JSON string
of a reading with `{challenge, instrumentId, referenceId, at, protocol, line}`.
Authorization is `AsFoundBench <unix-seconds>:<32-lowercase-hex-nonce>:<64-lowercase-hex-hmac>`.
The HMAC is SHA-256 over the UTF-8 bytes of
`AsFoundBench\n<unix-seconds>\n<nonce>\n<exact-body>` using the environment secret.
The verifier permits at most five seconds of clock skew into the future, rejects
reused nonces and refuses additional readings if all 2048 replay slots are live.
Expired slots are pruned; live slots are never evicted to make room.

## Optional serial balance

The virtual instrument stays the default. Serial is opt-in: pass
`--serial <port>` or set `BENCH_BRIDGE_SERIAL=<port>`. Install the bridge's own
pinned driver once (`@serialport/stream` and `@serialport/bindings-cpp` 13.0.0,
MIT, with N-API prebuilds); it is loaded only on this path and does not touch
the remote or Forge dependencies:

```powershell
cd bench-bridge
npm ci
```

Accepted ports are `COM1` to `COM255` on Windows and `/dev/ttyUSB<n>`,
`/dev/ttyACM<n>` or `/dev/ttyS<n>` on Linux. Settings default to 9600 baud,
8 data bits, no parity, 1 stop bit and no flow control, a common MT-SICS
factory setting; confirm them in the instrument's own manual and override with
`--baud 1200|2400|4800|9600|19200|38400|57600|115200`, `--data-bits 7|8`,
`--parity none|even|odd`, `--stop-bits 1|2` and `--handshake none|xon-xoff`.
`--timeout-ms` (100 to 60000, default 5000) bounds the wait for a reply.

```powershell
node bench-bridge/run.ts --challenge 6e959e2e-872a-4416-9a57-22cd62594768 --serial COM3
$env:BENCH_BRIDGE_SERIAL = 'COM3'; node bench-bridge/run.ts --challenge 6e959e2e-872a-4416-9a57-22cd62594768 --protocol generic --baud 2400
```

```sh
node bench-bridge/run.ts --challenge 6e959e2e-872a-4416-9a57-22cd62594768 --serial /dev/ttyUSB0
```

On Linux the user needs read/write access to the device (usually the
`dialout` group). After opening, the bridge flushes the port and discards any
buffered input, so an earlier auto-printed line is never signed. With MT-SICS (the serial default) the bridge sends `S` and
accepts only a stable `S S <weight> <unit>` reply; `S I`, `S D`, overload,
underload, `ES`/`ET`/`EL` and any other line are refused without retrying.
With `--protocol generic` nothing is sent; the first line after the flush is
dropped (it may be partial or stale), then unstable `US,` lines are skipped
until a stable `ST,` line arrives, and any other line is refused. A timeout,
disconnect or a line over 258 bytes is refused. The OS port is closed on every
outcome. An empty `BENCH_BRIDGE_SERIAL` is treated as unset. `--at`, `--line` and stdin are
refused in serial mode: the reading is stamped with the moment its line
arrived, so sign it and paste the envelope within 120 seconds.

The accepted line is signed exactly like a captured `--line` reading
(`mt-sics` or `generic`, the exact received line). The remote cannot tell a
serial reading from a typed one, and the envelope does not prove that a
balance was connected. Failures print the same fixed usage message and never
echo the port, OS error or received bytes.

Remove serial support by reverting its two code commits (see
`docs/r-report.md`, "R12-5: review fixes"); the virtual and captured-line
paths are unchanged by them.
