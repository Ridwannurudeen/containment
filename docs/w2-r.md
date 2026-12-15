# Rovo evidence and approval

- Keep the four read-only actions and their existing argument names. Look-back,
  suspect results and explanations accept the visible failed Calibration Jira
  key in `issueId`, with numeric IDs still accepted by existing callers.
- Resolve the key under the caller’s Jira access and check the returned identity,
  configured project, and current lab mapping. Keep the existing refusal when
  any required evidence is unavailable.
- Return the live Calibration key and notebook revision with each assessment.
  Bind native follow-up reads to that revision and report hash. Give lot
  explanations a structured approval state distinct from the revision
  and check the SQL hold against the Jira marker before reporting current approval.
- In Jira records mode, require the lot on the containment reread to match the
  parsed snapshot record. Ask for a fresh look-back if the evidence changed.
- Report the SQL hold and Jira marker presence separately. Preserve the
  conservative hold flag and describe the computed lot verdict from the
  look-back separately from approval and disposition.
- Cite recorded values by measurement ID and unit. Return the exact comparison
  to the original fictional mass-v3 readings when the saved sample matches the
  corrected export. Compare revision and approval state across fresh replies.
- In the prompt and skill, re-fetch each turn, flag contradictory context, and
  keep approval, release, and disposition with the human and Jira workflow.
- Drive the three mass-v3 states and access refusal through the registered
  handlers, with offline Jira and SQL adapters. Run the four locked gates.
