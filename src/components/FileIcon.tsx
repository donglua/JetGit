import { FileArchive, FileCode, FileCode2, FileCog, FileImage, FileJson, FileLock, FileTerminal, FileText, FileType, type LucideIcon } from "lucide-react";
import { getFileIconKind, type FileIconKind } from "../utils/fileIcons";

const ICONS: Record<FileIconKind, LucideIcon> = {
  code: FileCode2, json: FileJson, markup: FileCode, style: FileType, markdown: FileText, image: FileImage,
  config: FileCog, lock: FileLock, shell: FileTerminal, archive: FileArchive, text: FileText,
};

export default function FileIcon({ name, size = 14, className = "" }: { name: string; size?: number; className?: string }) {
  const kind = getFileIconKind(name);
  const Icon = ICONS[kind];
  return <Icon size={size} strokeWidth={1.7} aria-hidden="true" className={`shrink-0 ${className}`} style={{ color: `var(--file-${kind})` }} />;
}
