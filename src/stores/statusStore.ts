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
  setCursor: (cursor) => set((state) => {
    const prev = state.cursor;
    if (prev === cursor) return state;
    if (prev && cursor && prev.line === cursor.line && prev.column === cursor.column && prev.selected === cursor.selected) {
      return state;
    }
    return { cursor };
  }),
  setLineEnding: (lineEnding) => set((state) => (state.lineEnding === lineEnding ? state : { lineEnding })),
}));
