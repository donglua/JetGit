import type { Extension } from "@codemirror/state";
import { StreamLanguage } from "@codemirror/language";

const extensionCache = new Map<string, Promise<Extension>>();

async function resolveLanguageExtension(path: string, extension: string): Promise<Extension> {
  if (["kt", "kts", "dart"].includes(extension)) {
    const { kotlin, dart } = await import("@codemirror/legacy-modes/mode/clike");
    return StreamLanguage.define(extension === "dart" ? dart : kotlin);
  }
  if (["groovy", "gradle"].includes(extension) || path.endsWith("gradle.kts")) {
    const { groovy } = await import("@codemirror/legacy-modes/mode/groovy");
    return StreamLanguage.define(groovy);
  }
  if (extension === "swift") {
    const { swift } = await import("@codemirror/legacy-modes/mode/swift");
    return StreamLanguage.define(swift);
  }
  if (["sh", "bash", "zsh"].includes(extension)) {
    const { shell } = await import("@codemirror/legacy-modes/mode/shell");
    return StreamLanguage.define(shell);
  }
  switch (extension) {
    case "java": return (await import("@codemirror/lang-java")).java();
    case "xml": return (await import("@codemirror/lang-xml")).xml();
    case "json": case "jsonc": return (await import("@codemirror/lang-json")).json();
    case "yaml": case "yml": return (await import("@codemirror/lang-yaml")).yaml();
    case "ts": case "tsx": return (await import("@codemirror/lang-javascript")).javascript({ typescript: true, jsx: extension === "tsx" });
    case "js": case "jsx": case "mjs": case "cjs": return (await import("@codemirror/lang-javascript")).javascript({ jsx: extension === "jsx" });
    case "rs": return (await import("@codemirror/lang-rust")).rust();
    case "md": case "markdown": return (await import("@codemirror/lang-markdown")).markdown();
    case "css": case "scss": return (await import("@codemirror/lang-css")).css();
    case "html": case "htm": return (await import("@codemirror/lang-html")).html();
    case "py": return (await import("@codemirror/lang-python")).python();
    default: return [];
  }
}

/** Loads and caches the CodeMirror language extension Promise by normalized file extension. */
export function loadLanguageExtension(filePath: string): Promise<Extension> {
  const path = filePath.toLowerCase();
  const extension = path.split(".").pop() ?? "";
  const cacheKey = path.endsWith("gradle.kts") ? "gradle.kts" : extension;
  const cached = extensionCache.get(cacheKey);
  if (cached) return cached;
  const pending = resolveLanguageExtension(path, extension).catch((error) => {
    extensionCache.delete(cacheKey);
    throw error;
  });
  extensionCache.set(cacheKey, pending);
  return pending;
}
