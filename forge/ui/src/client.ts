import type { TeamworkGraph } from "./graph.ts";

export class MeasurementSaveOutcomeUnknown extends Error {
  constructor(cause: unknown) {
    super("Measurement save could not be confirmed.", { cause });
    this.name = "MeasurementSaveOutcomeUnknown";
  }
}

export interface Client {
  request<T>(name: string, payload?: Record<string, unknown>): Promise<T>;
  watch(
    onChange: () => void,
    onError: () => void,
  ): Promise<() => Promise<void>>;
  notify(): Promise<void>;
  openIssue(key: string): Promise<void>;
  openLab(): Promise<void>;
  graph?: TeamworkGraph;
  /** Attaches a file to the work item of the current issue view, as the current user. */
  attachRecord?(file: File): Promise<void>;
}
