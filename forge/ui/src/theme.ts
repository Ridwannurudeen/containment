import { token } from "@atlaskit/tokens";
import type { CSSProperties } from "react";

export const theme = {
  "--surface": token("elevation.surface", "var(--fallback-surface)"),
  "--sunken": token("elevation.surface.sunken", "var(--fallback-sunken)"),
  "--ink": token("color.text", "var(--fallback-ink)"),
  "--muted": token("color.text.subtle", "var(--fallback-muted)"),
  "--line": token("color.border.bold", "var(--fallback-line)"),
  "--focus": token("color.border.focused", "var(--fallback-focus)"),
  "--link": token("color.link", "var(--fallback-link)"),
  "--selected": token("color.background.selected", "var(--fallback-selected)"),
  "--success": token("color.text.success", "var(--fallback-success)"),
  "--warning": token("color.text.warning", "var(--fallback-warning)"),
  "--danger": token("color.text.danger", "var(--fallback-danger)"),
  "--info": token("color.text.information", "var(--fallback-info)"),
} as CSSProperties;
