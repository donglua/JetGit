import { Check, Copy } from "lucide-react";
import { Fragment, useMemo, useState, type ReactNode } from "react";

/**
 * Renders the review markdown the model produced. Everything is built as React
 * nodes from parsed text, so model output can never inject markup.
 */

type Block =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "code"; language: string; code: string };

const FENCE = /^\s*```([^\s`]*)\s*$/;

function parseBlocks(source: string): Block[] {
  const blocks: Block[] = [];
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (!line.trim()) { index++; continue; }

    const fence = FENCE.exec(line);
    if (fence) {
      const language = fence[1] ?? "";
      const body: string[] = [];
      index++;
      while (index < lines.length && !FENCE.test(lines[index]!)) body.push(lines[index++]!);
      index++; // consume the closing fence
      blocks.push({ kind: "code", language, code: body.join("\n") });
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", level: heading[1]!.length, text: heading[2]!.trim() });
      index++;
      continue;
    }

    const bullet = /^\s*[-*+]\s+(.*)$/;
    const ordered = /^\s*\d+[.)]\s+(.*)$/;
    if (bullet.test(line) || ordered.test(line)) {
      const isOrdered = !bullet.test(line);
      const items: string[] = [];
      while (index < lines.length) {
        const item = (isOrdered ? ordered.exec(lines[index]!) : bullet.exec(lines[index]!));
        if (!item) break;
        items.push(item[1]!.trim());
        index++;
      }
      blocks.push({ kind: "list", ordered: isOrdered, items });
      continue;
    }

    const paragraph: string[] = [];
    while (index < lines.length && lines[index]!.trim() && !FENCE.test(lines[index]!)
      && !/^#{1,6}\s/.test(lines[index]!) && !bullet.test(lines[index]!) && !ordered.test(lines[index]!)) {
      paragraph.push(lines[index++]!.trim());
    }
    blocks.push({ kind: "paragraph", text: paragraph.join(" ") });
  }
  return blocks;
}

/** Handles `**bold**` and `` `code` `` without ever producing raw HTML. */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  let seq = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > cursor) nodes.push(text.slice(cursor, match.index));
    const token = match[0];
    const key = `${keyPrefix}-i${seq++}`;
    if (token.startsWith("`")) {
      nodes.push(<code key={key} className="rounded bg-hover px-1 py-0.5 font-mono text-[12px] text-primary">{token.slice(1, -1)}</code>);
    } else {
      nodes.push(<strong key={key} className="font-semibold text-primary">{token.slice(2, -2)}</strong>);
    }
    cursor = match.index + token.length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access is denied in some hosts; the code stays selectable.
    }
  };
  return <div className="group relative my-1.5 overflow-hidden rounded-md border border-line bg-editor">
    <div className="flex items-center justify-between border-b border-line px-2 py-1 text-[11px] text-muted">
      <span>{language || "code"}</span>
      <button
        type="button"
        onClick={() => void copy()}
        className="inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors duration-150 hover:bg-hover hover:text-primary"
        aria-label={copied ? "Copied" : "Copy code"}
      >
        {copied ? <Check size={11} /> : <Copy size={11} />}
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
    <pre className="overflow-x-auto p-2 font-mono text-[12px] leading-relaxed text-primary"><code>{code}</code></pre>
  </div>;
}

export default function SimpleMarkdown({ content, className = "" }: { content: string; className?: string }) {
  const blocks = useMemo(() => parseBlocks(content), [content]);
  return <div className={`space-y-1.5 text-ui leading-relaxed text-secondary ${className}`}>
    {blocks.map((block, index) => {
      const key = `b${index}`;
      if (block.kind === "code") return <CodeBlock key={key} language={block.language} code={block.code} />;
      if (block.kind === "heading") {
        const size = block.level <= 2 ? "text-ui font-semibold text-primary" : "text-[13px] font-semibold text-primary";
        return <div key={key} className={`${size} ${index === 0 ? "" : "mt-2"}`}>{renderInline(block.text, key)}</div>;
      }
      if (block.kind === "list") {
        const ListTag = block.ordered ? "ol" : "ul";
        return <ListTag key={key} className={`space-y-0.5 pl-4 ${block.ordered ? "list-decimal" : "list-disc"}`}>
          {block.items.map((item, itemIndex) => <li key={`${key}-${itemIndex}`}>{renderInline(item, `${key}-${itemIndex}`)}</li>)}
        </ListTag>;
      }
      return <p key={key}>{renderInline(block.text, key).map((node, nodeIndex) =>
        <Fragment key={`${key}-f${nodeIndex}`}>{node}</Fragment>)}</p>;
    })}
  </div>;
}
