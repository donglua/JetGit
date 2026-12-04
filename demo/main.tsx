import { installMockTauri } from "./mock/tauri";
import { REPO_PATH } from "./mock/scenario";
import type { SceneName } from "./boot";

installMockTauri();

// Seed persisted state *before* the stores are created: they read localStorage
// during module evaluation, which happens when `boot` is imported below.
localStorage.setItem("jetgit.activeRepo", REPO_PATH);
localStorage.setItem("jetgit.recentRepos", JSON.stringify([
  REPO_PATH,
  "/Users/you/Projects/aurora-dashboard",
  "/Users/you/Projects/pulse-metrics",
]));
localStorage.setItem("jetgit.settings", JSON.stringify({
  uiFontSize: 13,
  editorFontSize: 13,
  pullMode: "rebase",
  theme: "dark",
  gitExecutable: "",
}));
localStorage.setItem("jetgit.layout", JSON.stringify({
  sidebarMode: "commit",
  sidebarVisible: true,
  logVisible: true,
}));
localStorage.setItem("jetgit.split.sidebar", JSON.stringify(300));
localStorage.setItem("jetgit.split.log-drawer", JSON.stringify(566));
localStorage.setItem("jetgit.split.log-detail", JSON.stringify(624));

void import("./boot").then(({ startDemo }) => {
  const scene = (new URLSearchParams(location.search).get("scene") ?? "hero") as SceneName;
  return startDemo(scene);
});
