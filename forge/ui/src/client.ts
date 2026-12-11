import type { TeamworkGraph } from "./graph.ts";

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
}
