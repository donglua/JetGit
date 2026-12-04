import { describe, expect, it } from "vitest";
import { getFileIconKind } from "../fileIcons";

describe("getFileIconKind", () => {
  it.each([
    ["App.tsx", "code"], ["main.rs", "code"], ["Build.kt", "code"],
    ["tsconfig.json", "json"], ["index.html", "markup"], ["logo.svg", "image"],
    ["index.css", "style"], ["README.md", "markdown"], ["photo.PNG", "image"],
    ["config.yaml", "config"], ["Cargo.toml", "config"], ["pnpm-lock.yaml", "lock"],
    ["Cargo.lock", "lock"], ["build.sh", "shell"], ["Makefile", "shell"],
    [".gitignore", "config"], [".env.local", "config"], ["Dockerfile", "config"],
    ["archive.zip", "archive"], ["notes", "text"], ["LICENSE", "text"],
  ])("%s → %s", (name, kind) => { expect(getFileIconKind(name)).toBe(kind); });
});
