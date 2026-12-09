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
  // Hex tokens (opaque surfaces) and `rgb(r g b / a)` tokens (the translucent
  // vibrancy frame) both need capturing; the vibrancy assertions read the latter.
  for (const match of block.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-fA-F]{3,8}|rgb\(\s*\d+\s+\d+\s+\d+\s*\/\s*[\d.]+\s*\))/g)) {
    tokens[match[1]] = match[2].replace(/\s+/g, " ").trim();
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
  { name: "dark", selector: '[data-theme="dark"]', nativeSelector: 'html[data-native-frame="true"][data-theme="dark"]' },
  { name: "light", selector: '[data-theme="light"]', nativeSelector: 'html[data-native-frame="true"][data-theme="light"]' },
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
    const syntax = ["--syntax-keyword", "--syntax-string", "--syntax-number", "--syntax-comment", "--syntax-type", "--syntax-function", "--syntax-variable", "--syntax-operator"];
    const failures = syntax
      .map((token) => ({ token, ratio: contrastRatio(theme[token], theme["--surface-editor"]) }))
      .filter(({ ratio }) => ratio < 4.5)
      .map(({ token, ratio }) => `${token} = ${ratio.toFixed(2)}`);
    expect(failures).toEqual([]);
    // Types and operators must stay distinct from identifiers, and comments must recede behind code.
    expect(theme["--syntax-type"]).not.toBe(theme["--syntax-variable"]);
    expect(theme["--syntax-operator"]).not.toBe(theme["--syntax-variable"]);
    expect(contrastRatio(theme["--syntax-comment"], theme["--surface-editor"]))
      .toBeLessThan(contrastRatio(theme["--syntax-variable"], theme["--surface-editor"]));
  });

  it("orders surfaces by depth so panels separate without borders", () => {
    // The editor canvas must stay distinct from the chrome above and the
    // sidebar beside it, otherwise the workbench reads as one flat plane.
    // Dark puts the frame in front of the recessed canvas; light keeps paper
    // brightest and steps the frame down.
    const editor = relativeLuminance(theme["--surface-editor"]);
    const panel = relativeLuminance(theme["--surface-panel"]);
    const chrome = relativeLuminance(theme["--surface-chrome"]);
    const rail = relativeLuminance(theme["--surface-rail"]);
    expect(new Set([editor, panel, chrome, rail]).size).toBe(4);
    if (selector.includes('"dark"')) {
      expect(editor).toBeLessThan(panel);
      expect(panel).toBeLessThan(chrome);
    } else {
      expect(editor).toBeGreaterThan(panel);
      expect(panel).toBeGreaterThan(chrome);
    }
  });
});

/**
 * macOS vibrancy makes the frame translucent, so those surfaces take on the
 * colour of whatever sits behind the window. A single translucent layer was not
 * safe: over a bright wallpaper the dark theme's panels washed out to ~#767576
 * and muted text fell to 2.0:1 — invisible in normal use, broken on the wrong
 * desktop.
 *
 * The frame therefore composites TWO translucent layers (a dense backing under
 * the material). This block solves the worst case: pure black and pure white
 * backdrops, every body-text token, both themes.
 */
describe.each(themes)("$name theme native vibrancy", ({ selector, nativeSelector }) => {
  // The translucent frame lives in its own block, so this suite reads that one
  // (and falls back to the base block for the opaque canvas token).
  const theme = { ...readTheme(selector), ...readTheme(nativeSelector) };

  /** Parses an `rgb(r g b / a)` token; returns null for an opaque hex. */
  function readLayer(token: string): { rgb: [number, number, number]; alpha: number } | null {
    const match = /rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*\/\s*([\d.]+)\s*\)/.exec(theme[token] ?? "");
    if (!match) return null;
    return { rgb: [Number(match[1]), Number(match[2]), Number(match[3])], alpha: Number(match[4]) };
  }

  it("paints the frame as two translucent layers", () => {
    expect(readLayer("--frame-backing"), "--frame-backing must be translucent").not.toBeNull();
    for (const token of ["--surface-rail", "--surface-panel", "--surface-chrome"]) {
      const layer = readLayer(token);
      expect(layer, `${token} must be translucent inside a native window`).not.toBeNull();
      expect(layer!.alpha).toBeLessThan(1);
    }
  });

  it("keeps the canvas fully opaque", () => {
    // Code and diff legibility outranks native texture: the editor surface must
    // never carry alpha, or text would sample the wallpaper behind it.
    expect(theme["--surface-editor"]).toMatch(/^#[0-9a-fA-F]{3,8}$/);
    expect(readLayer("--surface-editor")).toBeNull();
  });

  it("keeps every text token at AA over any backdrop", () => {
    const backing = readLayer("--frame-backing");
    if (!backing) throw new Error("--frame-backing missing");
    const toLinear = (value: number) => {
      const scaled = value / 255;
      return scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
    };
    const toSrgbByte = (linear: number) => {
      const srgb = linear <= 0.0031308 ? linear * 12.92 : 1.055 * (linear ** (1 / 2.4)) - 0.055;
      return Math.round(Math.min(1, Math.max(0, srgb)) * 255);
    };
    const failures: string[] = [];
    for (const surfaceToken of ["--surface-rail", "--surface-panel", "--surface-chrome"]) {
      const material = readLayer(surfaceToken);
      if (!material) throw new Error(`${surfaceToken} is not translucent`);
      // Composite backing over the extreme backdrop, then the material over that,
      // checking both sRGB arithmetic and linear-light blending (used by CoreGraphics/WebKit).
      for (const backdrop of [0, 255]) {
        const srgbUnder = backing.rgb.map((channel) => channel * backing.alpha + backdrop * (1 - backing.alpha));
        const srgbComposited = material.rgb.map((channel, index) => channel * material.alpha + srgbUnder[index] * (1 - material.alpha));
        const srgbHex = `#${srgbComposited.map((value) => Math.round(value).toString(16).padStart(2, "0")).join("")}`;

        const linearBackdrop = toLinear(backdrop);
        const linearUnder = backing.rgb.map((channel) => toLinear(channel) * backing.alpha + linearBackdrop * (1 - backing.alpha));
        const linearComposited = material.rgb.map((channel, index) => toLinear(channel) * material.alpha + linearUnder[index] * (1 - material.alpha));
        const linearHex = `#${linearComposited.map((value) => toSrgbByte(value).toString(16).padStart(2, "0")).join("")}`;

        for (const [mode, hex] of [["sRGB", srgbHex], ["linear", linearHex]] as const) {
          for (const text of TEXT_TOKENS) {
            // Diff tokens are defined with alpha and are never body text.
            if (!/^#[0-9a-fA-F]{6}$/.test(theme[text])) continue;
            const ratio = contrastRatio(theme[text], hex);
            if (ratio < 4.5) {
              failures.push(`${text} on ${surfaceToken} over backdrop ${backdrop} (${mode} ${hex}) = ${ratio.toFixed(2)}`);
            }
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it("keeps frame depth order over any backdrop and paints backing beneath material", () => {
    const backing = readLayer("--frame-backing");
    if (!backing) throw new Error("--frame-backing missing");
    const compositeHex = (surfaceToken: string, backdrop: number) => {
      const material = readLayer(surfaceToken)!;
      const under = backing.rgb.map((channel) => channel * backing.alpha + backdrop * (1 - backing.alpha));
      const composited = material.rgb.map((channel, index) => channel * material.alpha + under[index] * (1 - material.alpha));
      return `#${composited.map((value) => Math.round(value).toString(16).padStart(2, "0")).join("")}`;
    };

    const editor = relativeLuminance(theme["--surface-editor"]);
    for (const backdrop of [0, 255]) {
      const panel = relativeLuminance(compositeHex("--surface-panel", backdrop));
      const chrome = relativeLuminance(compositeHex("--surface-chrome", backdrop));
      if (selector.includes('"dark"')) {
        expect(editor).toBeLessThan(panel);
        expect(panel).toBeLessThan(chrome);
      } else {
        expect(editor).toBeGreaterThan(panel);
        expect(panel).toBeGreaterThan(chrome);
      }
    }

    // CSS paints background-image over background-color, so the backing must be
    // background-color and excluded when the window is unfocused.
    expect(css).toContain('html[data-native-frame="true"]:not([data-window-focused="false"]) :is(.bg-rail, .bg-panel, .bg-chrome)');
    expect(css).toContain("background-color: var(--frame-backing);");
    expect(css).not.toContain("linear-gradient(var(--frame-backing)");
  });
});
