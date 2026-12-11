# Local bench bridge

Requires Node 24 or newer. This CLI makes no network calls and has no serial
driver. `captures.json` contains fictional protocol examples for offline tests.
It does not establish that physical hardware was connected or that a reading
was acquired from a balance.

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
