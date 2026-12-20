export const PLATFORM_READ_ERROR =
  "Forge did not return a reply. This can happen on the first open after install or an update.";
export const PLATFORM_WRITE_ERROR =
  "Forge did not confirm this action. Refresh to see whether it finished before trying again.";

export class PlatformReplyError extends Error {
  name = "PlatformReplyError";
}
