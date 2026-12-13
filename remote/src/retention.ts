import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

export interface RetentionPolicy {
  /** Days a task, its continuation and its cached task text may sit untouched. */
  taskDays: number;
  /** Days an evidence receipt, claim or look-back hash is kept. */
  hashDays: number;
  /** Days a line stays in the invocation log. */
  logDays: number;
  /** Minutes between sweeps. */
  sweepMinutes: number;
}

export const DEFAULT_RETENTION: RetentionPolicy = {
  taskDays: 30,
  hashDays: 90,
  logDays: 14,
  sweepMinutes: 60,
};

/** Drops log lines older than the window, and any line that has no readable timestamp. Returns how many went. */
export function trimLog(file: string, days: number, now = Date.now()): number {
  if (!existsSync(file)) return 0;
  const cutoff = now - days * 86_400_000;
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  const kept = lines.filter((line) => {
    try {
      const ts = Date.parse((JSON.parse(line) as { ts?: unknown }).ts as string);
      return Number.isFinite(ts) && ts >= cutoff;
    } catch {
      return false;
    }
  });
  if (kept.length === lines.length) return 0;
  const temporary = `${file}.trim`;
  writeFileSync(temporary, kept.length ? `${kept.join("\n")}\n` : "");
  renameSync(temporary, file);
  return lines.length - kept.length;
}
