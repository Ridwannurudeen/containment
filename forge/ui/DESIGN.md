# Lab notebook interface

This Operate surface extends the existing Jira admin page's Atlassian visual language. It adds no marketing shell, external fonts, decorative motion or raster assets.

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

State colours use the success, warning, danger and information sets of the same tokens: `color.background.*` for the tint, `color.background.*.bold` for the solid plate, `color.border.*` for the outline and `color.text.*` for words. `color.border` draws dividers and card outlines; `color.border.bold` stays on inputs, choices and chart marks. The fallbacks in `styles.css` are the values of the installed token package.

## State language

`src/Status.tsx` holds the one plate, banner, chip and icon set. Every state pairs its colour with an icon and words.

| Tone    | Meaning                                                                                          |
| ------- | ------------------------------------------------------------------------------------------------ |
| Success | Approval covers the current evidence, before or after release                                    |
| Warning | Someone still has to act: a second person, a hold, a repair, or a source that could not be read  |
| Danger  | The hold or approval is for older evidence, or a released lot has no valid approval              |
| Info    | Every flagged reading in the lot has already shipped                                             |
| Neutral | No hold is needed                                                                                |

The banner reads the state the panel already computes and adds no rule. With one source calibration its banner speaks for the lot. With several, or when that source and the lot disagree, the lot has its own banner first, so one approved source never makes a blocked lot look ready.

## Composition and behavior

System UI text uses 24/18/14 px hierarchy, tabular figures and a 16 px phone body. Controls, cards, banners and chips share one 6 px corner. Cards hold the lot sources, release readiness, readings, lots and corrections; the analysis below them stays plain, with smaller headings. Desktop puts the chain beside the timeline; at 820 px they stack. Each timeline target is 44 × 44 px. A width-aware packing algorithm preserves chronological x positions while separating overlapping targets into lanes. Counts include descendants once. Native radios and buttons provide keyboard access; visible text, accessible names and circle/square/diamond shapes accompany verdict colours.

The look-back answers first: what failed, how many results need review, the customers and lots, the overall counts as three large figures over one proportional bar, then "What to do next" with the Review containment action. A strip then repeats the reach of the failure from counts already on the page: instrument, readings in scope, results to review, lots flagged, shipped customers in review. The guided walkthrough, Lots and customers and any saved correction follow, and the analysis comes after them. A lot panel opens on its status and one state sentence per source with the action beside it; readiness and readings follow. Supporting arithmetic, uncertainty notes and terms sit in closed "Show the detail" disclosures. Refusals, outdated evidence and who must act are never inside one.

The look-back header names the saved policy and shows its overall counts; they never change while users explore. The "Explore onset" switch (Worst case, Gradual, Unknown timing for step, linear, bounded) recolours the dots with each row's model verdict and recounts the caption "Under this assumption alone"; exploring is not saved. Selecting a result keeps its arithmetic below the chart, with U′ shown to 2 significant figures (display only) and an interval-against-limits strip per onset model. The Lab project page opens on the same look-back; Record edit and CSV import are keyboard-operable tabs whose panels stay mounted so drafts survive switching. Overall verdicts retain bounded-coverage/original-release semantics; the arithmetic table separately names each model's verdict. The tables reflow into labelled rows on narrow screens. All input/release values and assumptions remain visible.

The only authored motion is a 160 ms verdict-colour transition (dots and strip bars); reduced motion removes it. Loading reserves space, errors offer Retry, and an empty panel states that there is no failed Calibration. Pending file reads, edits and imports protect each other's drafts. Hold/Draft notice act on the saved policy evidence, independently of the exploratory onset switch. Held state, a separate person's second-person approval and a draft work-item link appear in the existing disposition cell. Pending actions disable mutation controls; server errors preserve the displayed state. Approval permits a workflow transition and never claims the lot was released. The Lab editor accepts an explicit optional calibration expiry. The admin page configures the release status and installs the validator, with manual setup guidance.

## Contrast and assets

Calculated state text on its tint is at least 5.54:1 in light mode and 6.81:1 in dark mode, words on a solid plate at least 4.66:1 and 5.92:1, and state outlines and focus rings on a tint at least 3.06:1 and 4.29:1; selected surfaces and focus and boundary contrast were checked separately. These are checks on local builds; live host tokens remain a site check.

The module icon in `public/lookback.svg` is original geometric linework. No sourced or generated raster ships in the application.
