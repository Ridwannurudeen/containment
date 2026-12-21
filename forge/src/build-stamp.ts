/**
 * Build stamp folded into the reconcile code version. scripts/build.mjs
 * replaces the placeholder in the generated module with a hash of the
 * backend build, so a deploy that keeps the same appVersion still changes the
 * code version. The value here is the unstamped fallback used by tests and
 * unbundled builds.
 */
export const BUILD_STAMP = "unstamped";

/** Reconcile code version: the runtime app version plus the build stamp. */
export function codeVersionOf(appVersion: string | undefined, stamp = BUILD_STAMP): string {
  return `${appVersion ?? ""}+${stamp}`;
}
