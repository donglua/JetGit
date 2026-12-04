export type FileIconKind = "code" | "json" | "markup" | "style" | "markdown" | "image" | "config" | "lock" | "shell" | "archive" | "text";

const BY_NAME: Record<string, FileIconKind> = {
  "pnpm-lock.yaml": "lock", "package-lock.json": "lock", "yarn.lock": "lock", "cargo.lock": "lock",
  "package.json": "config", "cargo.toml": "config", "dockerfile": "config", ".gitignore": "config",
  ".gitattributes": "config", ".editorconfig": "config", ".npmrc": "config",
  "makefile": "shell", "gradlew": "shell",
};
const BY_EXTENSION: Record<string, FileIconKind> = {
  ts: "code", tsx: "code", js: "code", jsx: "code", mjs: "code", cjs: "code", kt: "code", kts: "code",
  java: "code", dart: "code", swift: "code", rs: "code", py: "code", go: "code", c: "code", h: "code",
  cpp: "code", hpp: "code", m: "code", mm: "code", groovy: "code", rb: "code", php: "code",
  json: "json", jsonc: "json",
  html: "markup", htm: "markup", xml: "markup", vue: "markup",
  css: "style", scss: "style", less: "style",
  md: "markdown", mdx: "markdown",
  png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", svg: "image", ico: "image",
  yaml: "config", yml: "config", toml: "config", ini: "config", properties: "config", gradle: "config", plist: "config",
  lock: "lock",
  sh: "shell", bash: "shell", zsh: "shell", fish: "shell",
  zip: "archive", jar: "archive", gz: "archive", tar: "archive", tgz: "archive",
  txt: "text", log: "text",
};

export function getFileIconKind(fileName: string): FileIconKind {
  const lower = fileName.toLowerCase();
  const named = BY_NAME[lower];
  if (named) return named;
  if (lower.startsWith(".env")) return "config";
  const dot = lower.lastIndexOf(".");
  if (dot <= 0) return "text";
  return BY_EXTENSION[lower.slice(dot + 1)] ?? "text";
}
