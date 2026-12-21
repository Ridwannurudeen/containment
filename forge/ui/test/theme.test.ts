import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (relative: string) =>
  readFileSync(new URL(relative, import.meta.url), "utf8");

const adminCss = () => read("../../../../static/admin.css");
const stylesCss = () => read("../../../../ui/src/styles.css");
const themeSource = () => read("../../../../ui/src/theme.ts");

function declaredTokens(source: string): string[] {
  return [
    ...new Set(
      [...source.matchAll(/--ds-[a-z0-9-]+/g)].map((match) => match[0]),
    ),
  ];
}

test("every Atlassian token referenced by the UI exists in @atlaskit/tokens", () => {
  const tokenNames = new Set(
    [
      ...read(
        "../../../../node_modules/@atlaskit/tokens/dist/esm/artifacts/token-names.js",
      ).matchAll(/--ds-[a-z0-9-]+/g),
    ].map((match) => match[0]),
  );
  assert.ok(tokenNames.size > 600, "read the installed token name artifact");
  for (const [name, source] of [
    ["ui/src/styles.css", stylesCss()],
    ["ui/src/theme.ts", themeSource()],
    ["static/admin.css", adminCss()],
  ] as const) {
    const tokens = declaredTokens(source);
    assert.ok(tokens.length > 0, `${name} references Atlassian tokens`);
    for (const token of tokens)
      assert.ok(tokenNames.has(token), `${name} references unknown token ${token}`);
  }
  const css = adminCss();
  assert.match(
    css,
    /\.preview-notice\s*\{[^}]*border-left:\s*4px solid var\(--ds-border-accent-blue, var\(--blue\)\)/s,
  );
  assert.match(
    css,
    /\.preview-notice\s*\{[^}]*background:\s*var\(--ds-background-selected, var\(--surface\)\)/s,
  );
  assert.match(
    css,
    /\.comparison-table tr\.changed\s*\{[^}]*background:\s*var\(--ds-background-selected, var\(--surface\)\)/s,
  );
  assert.match(
    css,
    /\.change-marker\s*\{[^}]*color:\s*var\(--ds-text-accent-blue, var\(--blue\)\)/s,
  );
  assert.doesNotMatch(
    css,
    /--ds-(?:border-accent|background-accent-subtle|text-accent)(?![\w-])/,
  );
});

test("admin danger hover and active are separate rules that put Jira tokens before fallbacks", () => {
  const css = adminCss();
  const hover = css.match(/button\.danger:hover\s*\{([^}]*)\}/);
  const active = css.match(/button\.danger:active\s*\{([^}]*)\}/);
  assert.ok(hover, "missing button.danger:hover rule");
  assert.ok(active, "missing button.danger:active rule");
  assert.doesNotMatch(css, /button\.danger:hover,\s*button\.danger:active/);
  assert.match(
    hover[1],
    /background:\s*var\(--ds-background-danger-hovered, var\(--danger-hover-surface\)\)/,
  );
  assert.match(hover[1], /color:\s*var\(--ds-text-danger-bolder, var\(--danger-hover\)\)/);
  assert.match(
    active[1],
    /background:\s*var\(--ds-background-danger-pressed, var\(--danger-hover-pressed\)\)/,
  );
  assert.match(active[1], /color:\s*var\(--ds-text-danger-bolder, var\(--danger-hover\)\)/);
  const root = css.match(/:root\s*\{([^}]*)\}/)![1];
  assert.match(root, /--danger-hover:\s*#5d1f1a;/);
  assert.match(root, /--danger-hover-surface:\s*#ffd5d2;/);
  assert.match(root, /--danger-hover-pressed:\s*#ffb8b2;/);
  for (const block of [
    css.match(/html\[data-color-mode="dark"\]\s*\{([^}]*)\}/)![1],
    css.match(/html:not\(\[data-color-mode\]\)\s*\{([^}]*)\}/)![1],
  ]) {
    assert.match(block, /--danger-hover:\s*#ffd5d2;/);
    assert.match(block, /--danger-hover-surface:\s*#5d1f1a;/);
    assert.match(block, /--danger-hover-pressed:\s*#872821;/);
  }
});

test("the lookback icon stroke meets 3:1 on Jira light and dark surfaces", () => {
  const svg = read("../../../../ui/public/lookback.svg");
  const stroke = /stroke="(#[0-9a-fA-F]{6})"/.exec(svg)?.[1];
  assert.equal(stroke?.toUpperCase(), "#7D818A");
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5]
      .map((index) => parseInt(hex.slice(index, index + 2), 16) / 255)
      .map((value) =>
        value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
      );
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
  };
  for (const surface of ["#FFFFFF", "#1F1F21", "#18191A"]) {
    const measured = ratio(stroke!, surface);
    assert.ok(measured >= 3, `${stroke} on ${surface} is ${measured.toFixed(2)}:1`);
  }
});
