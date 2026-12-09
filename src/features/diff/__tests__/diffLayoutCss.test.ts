import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Guards the CodeMirror merge layout in `src/index.css`.
 *
 * `@codemirror/merge` makes `.cm-mergeView` the scroll port and expects the
 * `.cm-mergeViewEditors` row to grow with its content. A regression here is
 * invisible in unit tests but fatal in the app: pinning that row to the
 * viewport height leaves the port with `scrollHeight == clientHeight`, and the
 * lower half of a long diff can never be reached by wheel, scrollbar or
 * `scrollIntoView`. These assertions keep the measured geometry honest.
 */

const cssPath = fileURLToPath(new URL("../../../index.css", import.meta.url));
const css = readFileSync(cssPath, "utf8");

/** Returns the declarations inside the first rule block for `selector`. */
function declarationsFor(selector: string): string[] {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`rule not found: ${selector}`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  return css
    .slice(open + 1, close)
    .split(";")
    .map((declaration) => declaration.replace(/\/\*[\s\S]*?\*\//g, "").trim())
    .filter(Boolean);
}

/** Reads one declaration's value, ignoring comments and whitespace noise. */
function valueOf(selector: string, property: string): string | null {
  const match = declarationsFor(selector).find((declaration) => declaration.startsWith(`${property}:`));
  if (!match) return null;
  return match.slice(property.length + 1).replace(/\s+/g, " ").trim();
}

describe("diff merge layout", () => {
  it("lets the merge editor row grow with its content", () => {
    // The regression: a fixed height leaves the scroll port with nothing to
    // scroll, so the overflowing lower half of a long diff is unreachable.
    const heights = declarationsFor(".cm-mergeViewEditors").filter((declaration) => declaration.startsWith("height:"));

    expect(heights).toEqual(["height: auto"]);
  });

  it("still fills the pane when the diff is shorter than the viewport", () => {
    // `height: auto` alone would collapse a short diff to a bare content strip.
    expect(valueOf(".cm-mergeViewEditors", "min-height")).toBe("100%");
  });

  it("keeps the merge view itself as the scrolling viewport", () => {
    expect(valueOf(".cm-mergeView", "height")).toBe("100%");
  });
});
