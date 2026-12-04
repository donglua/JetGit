import React from "react";
import ReactDOM from "react-dom/client";
import App from "../src/App";
import "../src/index.css";
import { useEditorStore } from "../src/stores/editorStore";
import { useGitStore } from "../src/stores/gitStore";
import { useWorkspaceStore } from "../src/stores/workspaceStore";
import { HERO_COMMIT, REPO_PATH } from "./mock/scenario";

export type SceneName = "hero" | "commit" | "blame";

/** Resolves once the browser has painted `frames` frames. */
async function settle(frames = 3) {
  const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  for (let index = 0; index < frames; index += 1) {
    await nextFrame();
    await nextFrame();
  }
}

/**
 * Renders the real workbench, then drives it through the same stores the app
 * uses, so a capture shows genuine component output rather than a mock tree.
 */
export async function startDemo(scene: SceneName) {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
  await settle(2);

  await useWorkspaceStore.getState().openRepo(REPO_PATH);
  await settle();

  for (const dir of ["src", "src/types", "src/utils", "src/features", "src/features/git-log"]) {
    if (!useWorkspaceStore.getState().expandedDirs.includes(dir)) {
      await useWorkspaceStore.getState().toggleDirectory(dir);
    }
  }
  await settle();

  const git = useGitStore.getState();
  const editor = useEditorStore.getState();
  git.setCommitMessage("feat: fold a log page into the loaded commits");

  if (HERO_COMMIT) await git.selectCommit(REPO_PATH, HERO_COMMIT);

  if (scene === "hero" || scene === "commit") editor.openWorkingDiff("src/types/ipc.ts");
  if (scene === "blame") editor.openSource("src/stores/workspaceStore.ts");

  await settle(8);
  document.body.dataset.demoReady = "true";
}
