import type { InterimCheck, Measurement } from "../../shared/engine.ts";
import type { MappedRecord } from "./database.ts";
import type { SiteSettings } from "./records.ts";

export interface NotebookSnapshot {
  settings: SiteSettings;
  records: MappedRecord[];
  measurements: Measurement[];
  checks: InterimCheck[];
}

export type NotebookIndex =
  | { version: 1; ready: false }
  | { version: 1; ready: true; revision: string; chunks: string[] };

export interface NotebookChunk {
  version: 1;
  revision: string;
  index: number;
  data: string;
}
