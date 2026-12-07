const pad = (value: number) => String(value).padStart(2, "0");
const formatDateParts = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

export function formatDate(timestampSec: number): string {
  return formatDateParts(new Date(timestampSec * 1000));
}

export function formatDateTime(timestampSec: number): string {
  const date = new Date(timestampSec * 1000);
  return `${formatDateParts(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatRelativeTime(timestampSec: number, nowMs: number = Date.now()): string {
  const seconds = Math.max(0, nowMs / 1000 - timestampSec);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} hr ago`;
  if (seconds < 86400 * 7) {
    const days = Math.floor(seconds / 86400);
    return days === 1 ? "yesterday" : `${days} days ago`;
  }
  return formatDate(timestampSec);
}
