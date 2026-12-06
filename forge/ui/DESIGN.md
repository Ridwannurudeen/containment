# Lab notebook interface

This Operate surface extends the existing Jira admin page's Atlassian visual language. It adds no marketing shell, external fonts, decorative motion or raster assets. The development contract is [m2-panel.md](../../docs/m2-panel.md).

## Tokens

`src/theme.ts` maps `@atlaskit/tokens` to the CSS variables in `src/styles.css`. `view.theme.enable()` supplies the host theme; the checked fallback palettes cover local previews and a failed theme handshake.

| Role           | Atlassian token             | Light fallback | Dark fallback |
| -------------- | --------------------------- | -------------- | ------------- |
| Surface        | `elevation.surface`         | `#ffffff`      | `#1d2125`     |
| Sunken surface | `elevation.surface.sunken`  | `#f7f8f9`      | `#22272b`     |
| Text           | `color.text`                | `#172b4d`      | `#dee4ea`     |
| Secondary text | `color.text.subtle`         | `#44546f`      | `#b6c2cf`     |
| Boundaries     | `color.border.bold`         | `#758195`      | `#8590a2`     |
| Focus          | `color.border.focused`      | `#0c66e4`      | `#85b8ff`     |
| Link/action    | `color.link`                | `#0052cc`      | `#85b8ff`     |
| Selection      | `color.background.selected` | `#e9f2ff`      | `#092957`     |
| Conforms       | `color.text.success`        | `#216e4e`      | `#7ee2b8`     |
| Indeterminate  | `color.text.warning`        | `#7f5f01`      | `#f5cd47`     |
| Fails          | `color.text.danger`         | `#ae2e24`      | `#ff9c8f`     |
| Not made worse | `color.text.information`    | `#0052cc`      | `#85b8ff`     |

## Composition and behavior

System UI text uses 24/18/14 px hierarchy, tabular figures and a 16 px phone body. Controls have 3 px corners. Desktop puts the chain beside the timeline; at 820 px they stack. Each timeline target is 44 × 44 px. A width-aware packing algorithm preserves chronological x positions while separating overlapping targets into lanes. Counts include descendants once. Native radios and buttons provide keyboard access; visible text, accessible names and circle/square/diamond shapes accompany verdict colours.

The look-back header names the saved policy and shows its overall counts; they never change while users explore. The "Explore onset" switch (Worst case, Gradual, Unknown timing for step, linear, bounded) recolours the dots with each row's model verdict and recounts the caption "Under this assumption alone"; exploring is not saved. Selecting a result keeps its arithmetic below the chart, with U′ shown to 2 significant figures (display only) and an interval-against-limits strip per onset model. The Lab project page opens on the same look-back; Record edit and CSV import are keyboard-operable tabs whose panels stay mounted so drafts survive switching. Overall verdicts retain bounded-coverage/original-release semantics; the arithmetic table separately names each model's verdict. The tables reflow into labelled rows on narrow screens. All input/release values and assumptions remain visible.

The only authored motion is a 160 ms verdict-colour transition (dots and strip bars); reduced motion removes it. Loading reserves space, errors offer Retry, and an empty panel states that there is no failed Calibration. Pending file reads, edits and imports protect each other's drafts. Hold/Draft notice act on the saved policy evidence, independently of the exploratory onset switch. Held state, a separate person's second-person approval and a draft work-item link appear in the existing disposition cell. Pending actions disable mutation controls; server errors preserve the displayed state. Approval permits a workflow transition and never claims the lot was released. The Lab editor accepts an explicit optional calibration expiry. The admin page configures the release status and installs the validator, with manual setup guidance.

## Verification and provenance

The checkpoint report links full-page desktop/375 px/320 px/dark captures of the actual production Vite build with a local mocked Forge bridge and fictional engine records. They are layout evidence, not live Jira results. Measured enabled-text fallback contrast is at least 5.93:1 in light mode and 7.92:1 in dark mode; selected surfaces and focus/boundary contrast were checked separately. Live host tokens, permissions and Realtime delivery remain site checks.

The module icon in `public/lookback.svg` is original geometric linework. No sourced or generated raster ships in the application. No existing section, animation, admin behavior or page copy was removed.

Checkpoint 6 replaces only the itemized temporary containment-unavailable explanation, preserves all earlier motion/layout/tokens, and adds no CSS. Its local production-build captures are in `docs/checkpoint6/`. The detector reported the unchanged admin Reset button's dark fallback hover at 4.1:1; its CSS blob matches the checkpoint 5 base. That pre-existing state is outside the containment controls and remains recorded for a separate change. No new contrast or reflow finding was observed on the added controls.
