import { create } from "zustand";
import type { LineEnding } from "../types/ipc";

export interface CursorInfo { line: number; column: number; selected: number }
interface StatusState {
  cursor: CursorInfo | null;
  lineEnding: LineEnding | null;
  setCursor: (cursor: CursorInfo | null) => void;
  setLineEnding: (lineEnding: LineEnding | null) => void;
}

export const useStatusStore = create<StatusState>((set) => ({
  cursor: null,
  lineEnding: null,
  setCursor: (cursor) => set({ cursor }),
  setLineEnding: (lineEnding) => set({ lineEnding }),
}));
