# Wave 2 lane J

- `read-auth.ts` checks Browse Projects before reading lab mappings. It then verifies the exact same-project issue behind every mapped input under the caller’s Jira identity. Missing setup, denied access, and hidden or missing work items share a neutral response.
- `actions.ts` and `mcp.ts` share this guard for all four GET tools. Forge runtime context supplies the principal and installation. The same caller’s Jira reads feed computation and hold explanations.
- `index.ts` applies the contract to lab, panel, preview, containment, stored evidence and admin evidence responses. Use the caller’s Jira transport where possible and check exact source IDs before returning system-computed values.
- Historical SQL rows need provenance before disclosure. Current report hashes establish the computation’s inputs. Caller-visible Jira handoff properties and comments establish visibility of exact supporting text and confirmer identities. Apply checks before sizing or returning evidence.
- `amend.ts` and containment reads check the source calibration of saved holds. Linked work item candidates must be visible to the caller in the configured project.
- Exercise all registered tools and resolvers under authorized, denied, and assigned invocation contexts. Test missing and inaccessible sources against the same public response and cover permission changes between reads.
- Document Jira property publication and assigned remote intake, task retrieval and resume as cross-lane release dependencies. Keep the four local gates serialized under the wave lock.

## Review follow-up

- `index.ts` permits reset recovery for a confirmed absent Jira mapping. Bootstrap uses the full saved generation for confirmation and only projects authorized mappings. `service.ts` checks that generation and reauthorizes the saved mappings under the reset lease. Reset progress uses generic text.
- `service.ts` preserves Jira rate-limit guidance on historical handoffs and comment reads. Bound historical verification work while retaining exact Jira proof before sizing a response.
- Exercise registered production tool exports with principal-specific fixtures, completed-sample reset and continuation, distinct Jira denials, and containment verification before finalizing Jira writes.
