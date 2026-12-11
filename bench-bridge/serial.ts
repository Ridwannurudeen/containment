import type { Duplex } from "node:stream";
import { parseWeightLine, type BenchReading } from "../remote/src/bench.ts";

export interface SerialSettings {
  path: string;
  baudRate: number;
  dataBits: 7 | 8;
  parity: "none" | "even" | "odd";
  stopBits: 1 | 2;
  xon: boolean;
  xoff: boolean;
  timeoutMs: number;
}

export interface SerialPort extends Duplex {
  flush(callback: (error: Error | null) => void): void;
  close(callback: (error: Error | null) => void): void;
}

const BAUD_RATES = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200];
const MAX_PENDING_BYTES = 258;

function refuse(): never {
  throw new Error("Invalid serial input");
}

export function serialSettings(
  input: {
    port?: string;
    baud?: string;
    dataBits?: string;
    parity?: string;
    stopBits?: string;
    handshake?: string;
    timeoutMs?: string;
  },
  platform: NodeJS.Platform = process.platform,
): SerialSettings {
  const port = input.port ?? "";
  const allowed =
    platform === "win32"
      ? /^COM(?:[1-9]|[1-9]\d|1\d\d|2[0-4]\d|25[0-5])$/
      : platform === "linux"
        ? /^\/dev\/tty(?:USB|ACM|S)(?:0|[1-9]\d{0,2})$/
        : undefined;
  if (!allowed?.test(port)) refuse();
  const baudRate = Number(input.baud ?? "9600");
  const timeoutMs = Number(input.timeoutMs ?? "5000");
  const parity = input.parity ?? "none";
  const handshake = input.handshake ?? "none";
  if (
    !/^\d+$/.test(input.baud ?? "9600") ||
    !BAUD_RATES.includes(baudRate) ||
    !["7", "8"].includes(input.dataBits ?? "8") ||
    (parity !== "none" && parity !== "even" && parity !== "odd") ||
    !["1", "2"].includes(input.stopBits ?? "1") ||
    (handshake !== "none" && handshake !== "xon-xoff") ||
    !/^\d+$/.test(input.timeoutMs ?? "5000") ||
    timeoutMs < 100 ||
    timeoutMs > 60000
  )
    refuse();
  return {
    path: port,
    baudRate,
    dataBits: input.dataBits === "7" ? 7 : 8,
    parity,
    stopBits: input.stopBits === "2" ? 2 : 1,
    xon: handshake === "xon-xoff",
    xoff: handshake === "xon-xoff",
    timeoutMs,
  };
}

export function readStableLine(
  port: SerialPort,
  protocol: "mt-sics" | "generic",
  timeoutMs: number,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let pending = "";
    let done = false;
    let skipFirst = protocol === "generic";
    const finish = (line?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      port.off("data", onData);
      port.close(() => port.destroy());
      if (line === undefined) reject(new Error("Invalid serial reading"));
      else resolve(line);
    };
    const onData = (chunk: Buffer) => {
      pending += chunk.toString("latin1");
      let end: number;
      while (!done && (end = pending.indexOf("\n")) !== -1) {
        const line = pending.slice(0, end).replace(/\r$/, "");
        pending = pending.slice(end + 1);
        if (skipFirst) {
          skipFirst = false;
          continue;
        }
        if (line === "") continue;
        if (protocol === "generic" && line.startsWith("US,")) continue;
        try {
          parseWeightLine(protocol, line);
        } catch {
          finish();
          return;
        }
        finish(line);
      }
      if (!done && pending.length > MAX_PENDING_BYTES) finish();
    };
    const timer = setTimeout(() => finish(), timeoutMs);
    port.once("end", () => finish());
    port.once("close", () => finish());
    port.on("error", () => finish());
    port.flush((error) => {
      if (error) return finish();
      if (done) return;
      while (port.read() !== null);
      port.on("data", onData);
      if (protocol === "mt-sics") port.write("S\r\n");
    });
  });
}

export async function serialReading(
  open: () => Promise<SerialPort>,
  options: Omit<BenchReading, "at" | "protocol" | "line"> & {
    protocol: "mt-sics" | "generic";
    timeoutMs: number;
  },
  now: () => number = Date.now,
): Promise<BenchReading> {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      options.challenge,
    ) ||
    ![options.instrumentId, options.referenceId].every((id) =>
      /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(id),
    )
  )
    refuse();
  const line = await readStableLine(
    await open(),
    options.protocol,
    options.timeoutMs,
  );
  return {
    challenge: options.challenge,
    instrumentId: options.instrumentId,
    referenceId: options.referenceId,
    at: new Date(now()).toISOString(),
    protocol: options.protocol,
    line,
  };
}

export async function openSerialPort(
  settings: SerialSettings,
): Promise<SerialPort> {
  const [{ SerialPortStream }, { autoDetect }] = await Promise.all([
    import("@serialport/stream"),
    import("@serialport/bindings-cpp"),
  ]);
  const port = new SerialPortStream({
    binding: autoDetect(),
    path: settings.path,
    baudRate: settings.baudRate,
    dataBits: settings.dataBits,
    parity: settings.parity,
    stopBits: settings.stopBits,
    xon: settings.xon,
    xoff: settings.xoff,
    autoOpen: false,
  });
  await new Promise<void>((resolve, reject) =>
    port.open((error) => (error ? reject(error) : resolve())),
  );
  return port;
}
