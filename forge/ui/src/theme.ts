import type { CSSProperties } from "react";

/** Precompiled @atlaskit/tokens values: token(path, fallback) for these design tokens. */
export const theme = {
  "--surface": "var(--ds-surface, var(--fallback-surface))",
  "--sunken": "var(--ds-surface-sunken, var(--fallback-sunken))",
  "--ink": "var(--ds-text, var(--fallback-ink))",
  "--muted": "var(--ds-text-subtle, var(--fallback-muted))",
  "--line": "var(--ds-border-bold, var(--fallback-line))",
  "--focus": "var(--ds-border-focused, var(--fallback-focus))",
  "--link": "var(--ds-link, var(--fallback-link))",
  "--selected": "var(--ds-background-selected, var(--fallback-selected))",
  "--success": "var(--ds-text-success, var(--fallback-success))",
  "--warning": "var(--ds-text-warning, var(--fallback-warning))",
  "--danger": "var(--ds-text-danger, var(--fallback-danger))",
  "--info": "var(--ds-text-information, var(--fallback-info))",
} as CSSProperties;
