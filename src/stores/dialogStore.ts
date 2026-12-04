import { create } from "zustand";

export interface ConfirmOptions { title: string; message?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }
export interface PromptOptions { title: string; message?: string; placeholder?: string; initialValue?: string; confirmLabel?: string; validate?: (value: string) => string | null }
export interface ChoiceOption { value: string; label: string; description: string; danger?: boolean }
export interface ChoiceOptions { title: string; message?: string; options: ChoiceOption[]; initialValue?: string; confirmLabel?: string }
export type PendingDialog =
  | ({ kind: "confirm" } & ConfirmOptions)
  | ({ kind: "prompt" } & PromptOptions)
  | ({ kind: "choice" } & ChoiceOptions);
type DialogValue = boolean | string | null;

interface DialogState {
  pending: (PendingDialog & { id: number }) | null;
  resolve: (value: DialogValue) => void;
}

let resolver: ((value: DialogValue) => void) | null = null;
let nextId = 1;

export const useDialogStore = create<DialogState>((set) => ({
  pending: null,
  resolve: (value) => {
    const current = resolver;
    resolver = null;
    set({ pending: null });
    current?.(value);
  },
}));

function openDialog(dialog: PendingDialog): Promise<DialogValue> {
  const previous = useDialogStore.getState().pending;
  if (previous) useDialogStore.getState().resolve(previous.kind === "confirm" ? false : null);
  return new Promise((resolve) => {
    resolver = resolve;
    useDialogStore.setState({ pending: { ...dialog, id: nextId++ } });
  });
}

export async function confirmAction(options: ConfirmOptions): Promise<boolean> {
  return (await openDialog({ kind: "confirm", ...options })) === true;
}

export async function promptAction(options: PromptOptions): Promise<string | null> {
  const value = await openDialog({ kind: "prompt", ...options });
  return typeof value === "string" ? value : null;
}

export async function chooseAction<T extends string = string>(options: ChoiceOptions): Promise<T | null> {
  const value = await openDialog({ kind: "choice", ...options });
  return typeof value === "string" ? (value as T) : null;
}
