import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import MarkdownPreview from "../MarkdownPreview";

function renderMd(content: string, props?: { fullWidth?: boolean }) {
  return renderToStaticMarkup(
    createElement(MarkdownPreview, {
      repoPath: "/tmp/repo",
      filePath: "README.md",
      content,
      fullWidth: props?.fullWidth,
    }),
  );
}

describe("MarkdownPreview", () => {
  it("renders GFM tables, task lists, strikethrough, and highlighted code blocks", () => {
    const html = renderMd([
      "# Hello World",
      "",
      "| Name | Status |",
      "| :--- | ---: |",
      "| JetGit | ~~old~~ **new** |",
      "",
      "- [x] Done",
      "- [ ] Todo",
      "",
      "```ts",
      "const count = 42;",
      "```",
    ].join("\n"));

    expect(html).toContain("<h1 id=\"hello-world\">Hello World</h1>");
    expect(html).toContain("<table>");
    expect(html).toContain("<del>old</del>");
    expect(html).toContain("<strong>new</strong>");
    expect(html).toContain("type=\"checkbox\"");
    expect(html).toContain("hljs-keyword");
    expect(html).toContain("ts");
  });

  it("preserves safe centered HTML badges/images while stripping scripts and javascript URIs", () => {
    const html = renderMd([
      "<div align=\"center\"><img src=\"https://example.com/logo.png\" width=\"128\" alt=\"Logo\" /></div>",
      "<script>alert(\"xss\")</script>",
      "[bad](javascript:alert(1))",
      "<a href=\"https://tauri.app\" onclick=\"alert(1)\">Tauri</a>",
    ].join("\n\n"));

    expect(html).toContain("align=\"center\"");
    expect(html).toContain("width=\"128\"");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("onclick");
    expect(html).toContain("https://tauri.app");
  });

  it("renders repo-relative images with an accessible fallback placeholder before IPC resolves", () => {
    const html = renderMd("![Workbench](docs/screenshots/workbench.png)");
    expect(html).toContain("Workbench");
  });

  it("renders inline base64 raster images but never other data: payloads", () => {
    // `react-markdown`'s default URL transform and rehype-sanitize's protocol
    // allowlist both drop `data:`; the renderer and schema re-allow it for img src
    // only, so this pins the regression that made an inline badge render blank.
    const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const html = renderMd(`![Inline Pixel](${pixel})`);
    expect(html).toContain(`src="${pixel}"`);
    expect(html).toContain('alt="Inline Pixel"');

    // SVG can carry script and HTML is a document, so neither may survive.
    const hostile = renderMd([
      "![svg](data:image/svg+xml;base64,PHN2Zy8+)",
      "![html](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
    ].join("\n\n"));
    expect(hostile).not.toContain("data:image/svg+xml");
    expect(hostile).not.toContain("data:text/html");
  });
});
