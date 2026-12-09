import { defaultKeymap } from "@codemirror/commands";
import type { KeyBinding } from "@codemirror/view";

/**
 * CodeMirror's `defaultKeymap` binds `Shift-Mod-k` to `deleteLine`, which
 * collides with JetGit's global `Shift+Mod+K` Push shortcut. Excluding it here
 * prevents accidental line deletions even if an editor mounts without the
 * workbench capture-phase listener.
 */
export const WORKBENCH_RESERVED_EDITOR_KEYS: ReadonlySet<string> = new Set(["Shift-Mod-k"]);

export const editorDefaultKeymap: readonly KeyBinding[] = defaultKeymap.filter(
  (binding) => !binding.key || !WORKBENCH_RESERVED_EDITOR_KEYS.has(binding.key),
);
