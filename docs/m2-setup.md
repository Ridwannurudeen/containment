# Checkpoint 7: setup and service checks

Scope: checkpoint 7 only. Extend the existing admin surface; keep all settings,
sample controls, containment instructions, certificate content and motion.
No new module, scope, dependency, marketing layout or external asset.

The Start here sequence sits above settings: administrator installation using the
supplied link, sample creation in a software space, a saved calibration failure,
and the Look-back panel. A judge needs Jira permissions, not contributor access.
The sample already contains a failed reference; the instructions say so. The
release-gate instructions preserve the existing workflow action and explain the
two manual steps when automatic installation is unavailable.

This is an Operate surface. Preserve the existing Atlassian tokens, white/dark
surfaces, system type at 24/18/14 px, blue actions, 3 px controls, wrapping and
44 px phone targets. The ordered list represents an actual sequence. Results use
named checks and explicit passed/needs-attention text rather than colour alone.
No content or animation is removed. Desktop, 375 px and dark 320 px captures,
keyboard operation and the diagnostic error/retry path are local verification.

Self-test runs behind the existing fresh Jira administrator check and trusted
installation context. It checks app capabilities, software-space/type settings,
the actual sample graph, an isolated property round trip, and SQL write/read
recovery. Capability probes do not introspect OAuth grants. Each failure supplies
a concrete repair; incomplete prerequisites never become a pass. Settings edits
discard stale displayed results and disable testing until saved. Service errors
use the existing Retry action. Diagnostic messages are text, never HTML.

Review hardening: while settings are unloaded, diagnostics retain a visible
Retry that reloads settings, even after a diagnostic failure followed by success.
The recovery message describes the outstanding settings load. Save, sample
creation/reset, look-back and gate installation discard diagnostics before their
first request, including interrupted batches. Start here directs a new failure
to that calibration's Open button in Lab; the sample reference keeps its existing
button. The existing layout, styles, content sections and motion are retained.

The service health check is separate from task invocation authentication. An
external scheduler cannot mint a Forge invocation token. A dedicated environment
secret signs a short-lived health request; the public unsigned request is denied.
Health runs a SQLite integrity check and an independent arithmetic known-answer
test. The external probe checks both health and unsigned task refusal, with
bounded requests and a failing exit status on either failure. No schedule or
host configuration is changed in this checkpoint.

The privacy draft follows actual persistence, transit and logging paths. Host
country, public contact, infrastructure retention and final publication remain
owner decisions. NOTICE inventories the locked runtime dependency trees and
retains the shipped licence notices. Local tests, simulation, actual builds,
engine parity, YAML/schema and client-side lint precede the checkpoint commit.
**forge lint deferred** under the owner's non-contributor-account decision.
