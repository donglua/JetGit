export const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
export const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function readJson<T>(key: string, fallback: T, isValid: (value: unknown) => value is T): T {
  if (typeof localStorage === "undefined" || localStorage === null) return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const parsed: unknown = JSON.parse(raw);
    return isValid(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function writeJson(key: string, value: unknown): void {
  if (typeof localStorage === "undefined" || localStorage === null) return;
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* quota exceeded or storage disabled */ }
}
