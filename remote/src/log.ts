import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type LogRecord = Record<string, unknown> & { event: string };
export type Logger = (record: LogRecord) => void;

/** The SDK and Express can include request content in warnings and errors. */
export function logRuntimeDiagnostics(log: Logger): void {
  console.warn = () => log({ event: "runtime.warning" });
  console.error = () => log({ event: "runtime.error" });
}

export function jsonLinesLogger(file: string): Logger {
  mkdirSync(dirname(file), { recursive: true });
  return (record) => {
    const line = JSON.stringify({ ts: new Date().toISOString(), ...record });
    appendFileSync(file, `${line}\n`);
    console.log(line);
  };
}
