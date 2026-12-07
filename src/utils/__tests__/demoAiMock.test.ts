import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryStorage } from "../../test/memoryStorage";

// The demo mock installs itself on `window.__TAURI_INTERNALS__` and is loaded by
// `demo/index.html` only, so it is exercised here instead of in the app bundle.
const invoke = async (command: string, args: Record<string, unknown> = {}) => {
  const internals = (globalThis.window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a?: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__;
  return internals.invoke(command, args);
};
const collect = () => {
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  return { events, channel: { onmessage: (event: never) => events.push(event) } };
};

describe("demo AI mock", () => {
  beforeEach(async () => {
    vi.stubGlobal("window", { localStorage: memoryStorage() });
    vi.stubGlobal("localStorage", memoryStorage());
    const { installMockTauri } = await import("../../../demo/mock/tauri");
    installMockTauri();
  });

  it("serves a masked config that never leaks the demo key", async () => {
    const config = await invoke("ai_get_config") as { profiles: Array<Record<string, unknown>>; preferences: Record<string, unknown> };
    expect(config.profiles).toHaveLength(1);
    expect(config.profiles[0]!.hasApiKey).toBe(true);
    expect(config.preferences.defaultCommitProfileId).toBe("demo-1");
    expect(JSON.stringify(config)).not.toContain("demo-key-not-sent-anywhere");
  });

  it("streams a commit message through the channel in meta/delta/done order", async () => {
    const { events, channel } = collect();
    await invoke("ai_generate_commit", {
      repoPath: "/repo",
      request: { requestId: "r1", selections: [{ path: "a.ts", oldPath: null, mode: "full" }], amend: false },
      onEvent: channel,
    });
    const kinds = events.map((event) => event.event);
    expect(kinds[0]).toBe("meta");
    expect(kinds.at(-1)).toBe("done");
    expect(kinds).toContain("delta");
    expect(String(events.at(-1)!.data.text)).toMatch(/^feat\(demo\)/);
  });

  it("returns a structured review with findings that point at real fixture files", async () => {
    const { events, channel } = collect();
    await invoke("ai_review_changes", {
      repoPath: "/repo",
      request: { requestId: "r2", selections: [{ path: "a.ts", oldPath: null, mode: "full" }], amend: false },
      onEvent: channel,
    });
    const review = events.at(-1)!.data.review as {
      verdict: string; sessionId: string;
      findings: Array<{ severity: string; file: string; line: number | null }>;
      diffStats: { diffHash: string; skippedFiles: unknown[] };
    };
    expect(review.verdict).toBe("warning");
    expect(review.sessionId).toBe("demo-session");
    expect(review.findings.map((finding) => finding.severity)).toEqual(["warning", "info"]);
    expect(review.findings[0]!.line).toBeTypeOf("number");
    expect(review.diffStats.diffHash).toBe("demo-hash");
    expect(review.diffStats.skippedFiles).toHaveLength(1);
  });

  it("answers a follow-up and cancels requests without throwing", async () => {
    const { events, channel } = collect();
    await invoke("ai_review_chat", {
      repoPath: "/repo",
      request: { requestId: "r3", sessionId: "demo-session", history: [], message: "why?" },
      onEvent: channel,
    });
    expect(events.at(-1)!.event).toBe("done");
    expect(await invoke("ai_cancel_request", { requestId: "r3" })).toBe(true);
  });

  it("keeps the diff hash deterministic and manages profiles", async () => {
    const selections = [{ path: "a.ts" }];
    expect(await invoke("ai_compute_diff_hash", { selections, amend: false }))
      .toBe(await invoke("ai_compute_diff_hash", { selections, amend: false }));

    const added = await invoke("ai_upsert_profile", {
      input: { id: null, name: "Second", provider: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude", apiKey: { mode: "set", value: "sk-test" } },
    }) as { profiles: Array<{ name: string; hasApiKey: boolean }> };
    expect(added.profiles.map((profile) => profile.name)).toEqual(["Demo GPT", "Second"]);
    expect(added.profiles[1]!.hasApiKey).toBe(true);

    const removed = await invoke("ai_delete_profile", { profileId: "demo-1" }) as { profiles: unknown[]; preferences: { defaultCommitProfileId: string | null } };
    expect(removed.profiles).toHaveLength(1);
    // Deleting the profile that held the role must clear the role too.
    expect(removed.preferences.defaultCommitProfileId).toBeNull();

    expect((await invoke("ai_list_models", {}) as string[]).length).toBeGreaterThan(0);
    expect(await invoke("ai_test_profile", { input: { name: "x", provider: "openaiCompatible", baseUrl: "https://a.test", model: "m", apiKey: { mode: "keep" } } }))
      .toMatchObject({ ok: true });
  });
});
