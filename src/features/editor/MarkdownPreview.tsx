import { Check, Copy, ImageOff } from "lucide-react";
import {
  Children,
  isValidElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type MouseEvent,
  type ReactNode,
} from "react";
import Markdown, { defaultUrlTransform, type Components, type Options as MarkdownOptions } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import rehypeSlug from "rehype-slug";
import remarkGfm from "remark-gfm";
import { api } from "../../api/tauri";
import { useEditorStore } from "../../stores/editorStore";
import { notify } from "../../stores/notificationStore";
import { classifyImageSrc, classifyMarkdownLink } from "../../utils/markdown";
import { markdownSanitizeSchema } from "./markdownSanitizeSchema";
import "./markdownPreview.css";

/**
 * Resolved `data:` URLs for repo images, keyed by `repoPath:resolvedPath:mtimeMs`
 * so a rewritten image on disk (new mtime) misses the cache instead of showing a
 * stale bitmap. `null` caches a failed read for the same mtime.
 */
const repoImageCache = new Map<string, string | null>();

const REMARK_PLUGINS = [remarkGfm];

/**
 * Order matters:
 * `rehype-raw` first so inline HTML becomes real nodes (then gets sanitized
 * instead of escaped), sanitize before `rehype-slug` so slugs survive, and
 * highlight last so its `hljs-*` classes are not stripped again.
 */
const REHYPE_PLUGINS = [
  rehypeRaw,
  [rehypeSanitize, markdownSanitizeSchema] as const,
  rehypeSlug,
  [rehypeHighlight, { detect: false, ignoreMissing: true }] as const,
] as unknown as NonNullable<MarkdownOptions["rehypePlugins"]>;

/**
 * `react-markdown` resolves `src`/`href` through its own transform *before* the
 * rehype pipeline runs, and its default only permits `https?|ircs?|mailto|xmpp`
 * — which would silently blank a `data:image/png;base64,…` source that
 * `classifyImageSrc` deliberately accepts. Repo-relative and absolute paths have
 * no protocol and pass either way, so extend the default rather than replace it,
 * and keep the extension narrow: an inline raster image, never `data:text/html`.
 */
const DATA_IMAGE_URL = /^data:image\/(png|jpe?g|gif|webp);base64,/i;
function markdownUrlTransform(url: string, key: string, node: unknown): string {
  if (key === "src" && DATA_IMAGE_URL.test(url)) return url;
  return defaultUrlTransform(url);
}

/**
 * React's own `onError` mirrors `failed`, but SSR renders before any load event,
 * so the flag only ever nudges the placeholder copy from "Loading" to
 * "unavailable" once a read actually failed.
 */
function RepoImagePlaceholder({ src, alt, failed }: { src?: string; alt?: string; failed: boolean }) {
  return (
    <span
      className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-line bg-panel px-2.5 py-1.5 text-xs text-muted"
      title={src}
    >
      <ImageOff size={13} className="shrink-0" />
      <span className="min-w-0 break-words">{alt || (failed ? "Image unavailable" : "Loading image...")}</span>
    </span>
  );
}

function RepoImage({
  repoPath,
  filePath,
  mtimeMs,
  src,
  alt,
  node: _node,
  ...rest
}: ComponentPropsWithoutRef<"img"> & {
  repoPath: string;
  filePath: string;
  mtimeMs?: number;
  /** Injected by react-markdown; never a DOM attribute. */
  node?: unknown;
}) {
  const target = useMemo(() => classifyImageSrc(src, filePath), [src, filePath]);
  const cacheKey = target.kind === "repo" ? `${repoPath}:${target.path}:${mtimeMs ?? 0}` : null;
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(() => {
    if (target.kind === "external" || target.kind === "data") return target.url;
    if (cacheKey && repoImageCache.has(cacheKey)) return repoImageCache.get(cacheKey) ?? null;
    return null;
  });
  const [failed, setFailed] = useState(target.kind === "blocked");

  useEffect(() => {
    if (target.kind === "blocked") {
      setResolvedUrl(null);
      setFailed(true);
      return;
    }
    if (target.kind === "external" || target.kind === "data") {
      setResolvedUrl(target.url);
      setFailed(false);
      return;
    }
    if (!repoPath || !cacheKey) {
      setResolvedUrl(null);
      setFailed(true);
      return;
    }
    if (repoImageCache.has(cacheKey)) {
      const cached = repoImageCache.get(cacheKey) ?? null;
      setResolvedUrl(cached);
      setFailed(cached === null);
      return;
    }

    let cancelled = false;
    setFailed(false);
    void api
      .readRepoImage(repoPath, target.path)
      .then((dataUrl) => {
        if (cancelled) return;
        repoImageCache.set(cacheKey, dataUrl);
        setResolvedUrl(dataUrl);
        setFailed(dataUrl === null);
      })
      .catch(() => {
        if (cancelled) return;
        setResolvedUrl(null);
        setFailed(true);
      });

    return () => {
      cancelled = true;
    };
  }, [target, repoPath, cacheKey]);

  if (!resolvedUrl || failed) return <RepoImagePlaceholder src={src} alt={alt} failed={failed} />;

  return <img {...rest} src={resolvedUrl} alt={alt ?? ""} onError={() => setFailed(true)} />;
}

function extractLanguage(children: ReactNode): string {
  const first = Children.toArray(children)[0];
  if (!isValidElement<{ className?: string }>(first)) return "";
  const match = /language-([^\s]+)/.exec(first.props.className ?? "");
  return match?.[1] ?? "";
}

function CodeBlock({ language, children }: { language: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const preRef = useRef<HTMLPreElement>(null);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  const copy = useCallback(async () => {
    const text = preRef.current?.textContent ?? "";
    // Clipboard API is absent on non-secure origins and in node/SSR.
    if (!text || typeof navigator === "undefined" || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access can be denied by the environment; leave the label as "Copy".
    }
  }, []);

  return (
    <div className="my-3 overflow-hidden rounded-md border border-line bg-panel">
      <div className="flex items-center justify-between gap-2 border-b border-line bg-chrome px-2.5 py-1 text-[11px] text-muted">
        <span className="truncate font-mono">{language || "code"}</span>
        <button
          type="button"
          onClick={() => void copy()}
          className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-secondary transition-colors duration-150 hover:bg-hover hover:text-primary"
          aria-label={copied ? "Copied" : "Copy code"}
        >
          {copied ? <Check size={11} /> : <Copy size={11} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre ref={preRef} className="overflow-x-auto p-3 font-mono text-[13px] leading-relaxed">
        {children}
      </pre>
    </div>
  );
}

export default function MarkdownPreview({
  repoPath,
  filePath,
  content,
  mtimeMs,
  fullWidth = false,
}: {
  repoPath: string;
  filePath: string;
  content: string;
  mtimeMs?: number;
  fullWidth?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);

  const handleLinkClick = useCallback(
    (event: MouseEvent<HTMLAnchorElement>, href: string | undefined) => {
      // Never let the webview navigate away from the app, whatever the target is.
      event.preventDefault();
      const target = classifyMarkdownLink(href, filePath);
      if (target.kind === "blocked") {
        notify({ tone: "warning", title: "Blocked link", message: href ?? "Unsupported link target" });
        return;
      }
      if (target.kind === "anchor") {
        const root = containerRef.current;
        if (!root) return;
        const wanted = target.id.toLowerCase();
        const candidate = Array.from(root.querySelectorAll<HTMLElement>("[id]")).find(
          (element) => {
            const id = element.id.toLowerCase();
            return id === wanted || id === `user-content-${wanted}`;
          },
        );
        candidate?.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      if (target.kind === "external") {
        void api.openExternalUrl(target.url).catch(() => {
          notify({ tone: "warning", title: "Could not open link", message: target.url });
        });
        return;
      }
      if (!repoPath) return;
      void api
        .statRepoPaths(repoPath, [target.path])
        .then(([exists]) => {
          if (!exists) {
            notify({ tone: "warning", title: "File not found", message: target.path });
            return;
          }
          if (target.line !== undefined) {
            useEditorStore.getState().openSourceAtLine(target.path, target.line);
          } else {
            useEditorStore.getState().openSource(target.path);
          }
        })
        .catch(() => {
          notify({ tone: "warning", title: "Could not open file", message: target.path });
        });
    },
    [filePath, repoPath],
  );

  const components = useMemo<Components>(
    () => ({
      pre({ children }) {
        return <CodeBlock language={extractLanguage(children)}>{children}</CodeBlock>;
      },
      img({ node: _node, ...props }) {
        return <RepoImage {...props} repoPath={repoPath} filePath={filePath} mtimeMs={mtimeMs} />;
      },
      a({ href, children, node: _node, ...props }) {
        return (
          <a {...props} href={href} onClick={(event) => handleLinkClick(event, href)}>
            {children}
          </a>
        );
      },
    }),
    [repoPath, filePath, mtimeMs, handleLinkClick],
  );

  return (
    <div ref={containerRef} className="h-full overflow-y-auto bg-editor px-6 py-5 select-text">
      <div className={`markdown-preview ${fullWidth ? "w-full" : "mx-auto max-w-4xl"}`}>
        <Markdown
          remarkPlugins={REMARK_PLUGINS}
          rehypePlugins={REHYPE_PLUGINS}
          urlTransform={markdownUrlTransform}
          components={components}
        >
          {content}
        </Markdown>
      </div>
    </div>
  );
}
