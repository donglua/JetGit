import { create } from "zustand";

export type NotificationTone = "info" | "success" | "warning" | "error";
/**
 * An optional inline action, used for affordances that reverse the reported
 * operation. It runs once and the toast is dismissed afterwards, so an action
 * must be safe to invoke without the toast staying around as a second chance.
 */
export interface NotificationAction { label: string; onAction: () => void }
export interface AppNotification { id: number; tone: NotificationTone; title: string; message?: string; detail?: string; timeoutMs: number | null; action?: NotificationAction }
export interface NotifyInput { tone?: NotificationTone; title: string; message?: string; detail?: string; timeoutMs?: number | null; action?: NotificationAction }
export const MAX_NOTIFICATIONS = 4;
const DEFAULT_TIMEOUT: Record<NotificationTone, number | null> = { info: 4000, success: 4000, warning: 8000, error: null };
let nextId = 1;

interface NotificationState {
  items: AppNotification[];
  notify: (input: NotifyInput) => number;
  dismiss: (id: number) => void;
  /** Runs the toast action (if any), then dismisses that toast. */
  runAction: (id: number) => void;
  clear: () => void;
}

export const useNotificationStore = create<NotificationState>((set, get) => ({
  items: [],
  notify: (input) => {
    const tone = input.tone ?? "info";
    const id = nextId++;
    const item: AppNotification = {
      id, tone, title: input.title, message: input.message, detail: input.detail,
      timeoutMs: input.timeoutMs === undefined ? DEFAULT_TIMEOUT[tone] : input.timeoutMs,
      action: input.action,
    };
    set((state) => ({ items: [...state.items, item].slice(-MAX_NOTIFICATIONS) }));
    return id;
  },
  dismiss: (id) => set((state) => ({ items: state.items.filter((item) => item.id !== id) })),
  /**
   * The toast is dismissed even when the handler throws, so a failing action can
   * never leave a stale "Undo" button on screen that silently does nothing.
   */
  runAction: (id) => {
    const action = get().items.find((item) => item.id === id)?.action;
    if (!action) return;
    try { action.onAction(); }
    catch (error) { console.error("notification action failed", error); }
    finally { get().dismiss(id); }
  },
  clear: () => set({ items: [] }),
}));

export const notify = (input: NotifyInput) => useNotificationStore.getState().notify(input);

export function errorTitle(code: string): string {
  switch (code) {
    case "GIT_FAILED": return "Git command failed";
    case "PUSH_FAILED": return "Push failed";
    case "IO_ERROR": return "File system error";
    case "NOT_A_GIT_REPO": return "Not a Git repository";
    case "NOTHING_TO_COMMIT": return "Nothing to commit";
    case "BINARY_OR_LARGE": return "File cannot be displayed";
    case "INVALID_UTF8": return "Unsupported file encoding";
    case "INVALID_REQUEST": return "Invalid request";
    case "CONFLICT_STATE": return "Resolve conflicts first";
    default: return "Something went wrong";
  }
}
