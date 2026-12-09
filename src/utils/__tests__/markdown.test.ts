import { describe, expect, it } from "vitest";
import {
  classifyImageSrc,
  classifyMarkdownLink,
  isMarkdownFile,
  resolveRepoRelativePath,
} from "../markdown";

describe("isMarkdownFile", () => {
  it("matches .md and .markdown case-insensitively", () => {
    expect(isMarkdownFile("README.md")).toBe(true);
    expect(isMarkdownFile("docs/SPEC.MD")).toBe(true);
    expect(isMarkdownFile("notes/guide.markdown")).toBe(true);
    expect(isMarkdownFile("src/App.tsx")).toBe(false);
    expect(isMarkdownFile("README.mdx")).toBe(false);
    expect(isMarkdownFile("markdown")).toBe(false);
  });
});

describe("resolveRepoRelativePath", () => {
  it("resolves sibling, nested, parent, and root-relative paths", () => {
    expect(resolveRepoRelativePath("docs/guides/intro.md", "./img.png")).toBe("docs/guides/img.png");
    expect(resolveRepoRelativePath("docs/guides/intro.md", "../assets/logo.svg")).toBe("docs/assets/logo.svg");
    expect(resolveRepoRelativePath("docs/guides/intro.md", "/src-tauri/icons/icon.png")).toBe("src-tauri/icons/icon.png");
    expect(resolveRepoRelativePath("README.md", "docs/screenshots/workbench.png?raw=1#top")).toBe("docs/screenshots/workbench.png");
  });

  it("rejects escapes outside repo root and .git paths", () => {
    expect(resolveRepoRelativePath("docs/intro.md", "../../secret.png")).toBeNull();
    expect(resolveRepoRelativePath("README.md", "../outside.md")).toBeNull();
    expect(resolveRepoRelativePath("README.md", ".git/config")).toBeNull();
    expect(resolveRepoRelativePath("README.md", "")).toBeNull();
  });
});

describe("classifyImageSrc", () => {
  it("distinguishes external, safe data URLs, repo-relative images, and blocked sources", () => {
    expect(classifyImageSrc("https://example.com/a.png", "README.md")).toEqual({
      kind: "external",
      url: "https://example.com/a.png",
    });
    expect(classifyImageSrc("data:image/png;base64,AAAA", "README.md")).toEqual({
      kind: "data",
      url: "data:image/png;base64,AAAA",
    });
    expect(classifyImageSrc("docs/screenshots/workbench.png", "README.md")).toEqual({
      kind: "repo",
      path: "docs/screenshots/workbench.png",
    });
    expect(classifyImageSrc("../../outside.png", "docs/a.md")).toEqual({ kind: "blocked" });
    expect(classifyImageSrc("data:image/svg+xml;base64,PHN2Zy8+", "README.md")).toEqual({ kind: "blocked" });
    expect(classifyImageSrc("javascript:alert(1)", "README.md")).toEqual({ kind: "blocked" });
  });
});

describe("classifyMarkdownLink", () => {
  it("classifies anchors, external URLs, repo files with optional #L line, and blocked schemes", () => {
    expect(classifyMarkdownLink("#getting-started", "README.md")).toEqual({
      kind: "anchor",
      id: "getting-started",
    });
    expect(classifyMarkdownLink("https://tauri.app", "README.md")).toEqual({
      kind: "external",
      url: "https://tauri.app",
    });
    expect(classifyMarkdownLink("mailto:hi@example.com", "README.md")).toEqual({
      kind: "external",
      url: "mailto:hi@example.com",
    });
    expect(classifyMarkdownLink("./src/App.tsx#L42", "README.md")).toEqual({
      kind: "repo-file",
      path: "src/App.tsx",
      line: 42,
    });
    expect(classifyMarkdownLink("README.en.md", "README.md")).toEqual({
      kind: "repo-file",
      path: "README.en.md",
      line: undefined,
    });
    expect(classifyMarkdownLink("javascript:alert(1)", "README.md")).toEqual({ kind: "blocked" });
    expect(classifyMarkdownLink("../secret.txt", "README.md")).toEqual({ kind: "blocked" });
  });
});
