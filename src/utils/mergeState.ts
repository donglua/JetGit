import type { MergeConflictData } from "../types/ipc";

export type ConflictChoice = "pending" | "ours" | "theirs" | "both" | "dismissed" | "manual";
export interface MergeState {
  data: MergeConflictData;
  choices: Record<number, ConflictChoice>;
  manualText: Record<number, string>;
}

export function createMergeState(data: MergeConflictData): MergeState {
  const choices: Record<number, ConflictChoice> = {};
  for (const region of data.regions) if ("conflict" in region) choices[region.conflict.id] = "pending";
  return { data, choices, manualText: {} };
}

export function resolveConflict(state: MergeState, conflictId: number, choice: ConflictChoice, manualText?: string): MergeState {
  if (!(conflictId in state.choices)) return state;
  return {
    ...state,
    choices: { ...state.choices, [conflictId]: choice },
    manualText: choice === "manual"
      ? { ...state.manualText, [conflictId]: manualText ?? state.manualText[conflictId] ?? "" }
      : state.manualText,
  };
}

function conflictText(ours: string, theirs: string): string {
  return `<<<<<<< ours\n${ours}${ours.endsWith("\n") || !ours ? "" : "\n"}=======\n${theirs}${theirs.endsWith("\n") || !theirs ? "" : "\n"}>>>>>>> theirs\n`;
}

export function acceptAllNonConflictingText(data: MergeConflictData): string {
  return data.regions.map((region) => "resolved" in region
    ? region.resolved.text
    : conflictText(region.conflict.ours, region.conflict.theirs)).join("");
}

export function assembleResolvedText(state: MergeState): string {
  return state.data.regions.map((region) => {
    if ("resolved" in region) return region.resolved.text;
    const conflict = region.conflict;
    switch (state.choices[conflict.id]) {
      case "ours": return conflict.ours;
      case "theirs": return conflict.theirs;
      case "both": return conflict.ours + conflict.theirs;
      case "dismissed": return "";
      case "manual": return state.manualText[conflict.id] ?? "";
      default: return conflictText(conflict.ours, conflict.theirs);
    }
  }).join("");
}

export function countRemainingConflicts(state: MergeState): number {
  return Object.values(state.choices).filter((choice) => choice === "pending").length;
}
