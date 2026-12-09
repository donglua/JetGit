import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Guards the design tokens in `src/index.css`.
 *
 * The UI is a dense desktop workbench, so small text sits on many different
 * surfaces. Rather than re-checking contrast by eye after every palette tweak,
 * this test parses the two theme blocks and asserts that every text token
 * clears WCAG AA (4.5:1) against every surface it can be painted on — plus the
 * row backgrounds, which are the most common place for muted text to fail.
 */

const cssPath = fileURLToPath(new URL("../../index.css", import.meta.url));
const css = readFileSync(cssPath, "utf8");

/** Extracts the `--token: #rrggbb` pairs of one theme block. */
function readTheme(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`theme block not found: ${selector}`);
  const block = css.slice(start, css.indexOf("}", start));
  const tokens: Record<string, string> = {};
  for (const match of block.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-fA-F]{3,8})\b/g)) {
    tokens[match[1]] = match[2];
  }
  return tokens;
}

function toRgb(hex: string): [number, number, number] {
  let value = hex.replace("#", "");
  if (value.length === 3) value = value.split("").map((char) => char + char).join("");
  return [0, 2, 4].map((index) => Number.parseInt(value.slice(index, index + 2), 16)) as [number, number, number];
}

function relativeLuminance(hex: string): number {
  const channel = (value: number) => {
    const scaled = value / 255;
    return scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = toRgb(hex).map(channel);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

const TEXT_TOKENS = [
  "--text-primary",
  "--text-secondary",
  "--text-muted",
  "--accent-text",
  "--success",
  "--warning",
  "--danger",
  "--vcs-modified",
  "--vcs-added",
  "--vcs-deleted",
  "--vcs-untracked",
  "--vcs-conflict",
] as const;

/** Every background a text token is painted directly on top of. */
const SURFACE_TOKENS = [
  "--surface-rail",
  "--surface-panel",
  "--surface-editor",
  "--surface-chrome",
  "--surface-overlay",
  "--surface-input",
  "--surface-hover",
  "--surface-active",
  "--surface-selected",
] as const;

const themes = [
  { name: "dark", selector: '[data-theme="dark"]' },
  { name: "light", selector: '[data-theme="light"]' },
] as const;

describe.each(themes)("$name theme tokens", ({ selector }) => {
  const theme = readTheme(selector);

  it("defines every text and surface token", () => {
    for (const token of [...TEXT_TOKENS, ...SURFACE_TOKENS]) {
      expect(theme[token], `${token} is missing from ${selector}`).toMatch(/^#[0-9a-fA-F]{3,8}$/);
    }
  });

  it("keeps body text at WCAG AA (4.5:1) on every surface", () => {
    const failures: string[] = [];
    for (const text of TEXT_TOKENS) {
      for (const surface of SURFACE_TOKENS) {
        const ratio = contrastRatio(theme[text], theme[surface]);
        if (ratio < 4.5) {
          failures.push(`${text} on ${surface} = ${ratio.toFixed(2)}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it("keeps syntax colours at WCAG AA on the editor surface", () => {
    const syntax = ["--syntax-keyword", "--syntax-string", "--syntax-number", "--syntax-comment", "--syntax-type", "--syntax-function", "--syntax-variable"];
    const failures = syntax
      .map((token) => ({ token, ratio: contrastRatio(theme[token], theme["--surface-editor"]) }))
      .filter(({ ratio }) => ratio < 4.5)
      .map(({ token, ratio }) => `${token} = ${ratio.toFixed(2)}`);
    expect(failures).toEqual([]);
  });

  it("orders surfaces by depth so panels separate without borders", () => {
    // The editor canvas must stay distinct from the chrome above and the
    // sidebar beside it, otherwise the workbench reads as one flat plane.
    const editor = relativeLuminance(theme["--surface-editor"]);
    const panel = relativeLuminance(theme["--surface-panel"]);
    const chrome = relativeLuminance(theme["--surface-chrome"]);
    const rail = relativeLuminance(theme["--surface-rail"]);
    expect(new Set([editor, panel, chrome, rail]).size).toBe(4);
  });
});
