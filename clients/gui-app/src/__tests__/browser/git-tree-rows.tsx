import { createRoot } from "react-dom/client";
import { FileTree } from "@pierre/trees/react";
import type { GitChangedFile } from "@traycer/protocol/host";
import { useGitPierreFileTreeModel } from "@/components/epic-canvas/git-diff/use-git-pierre-file-tree-model";
import { GIT_PANEL_PIERRE_FILE_TREE_THEME_STYLE } from "@/components/epic-canvas/pierre-tree-theme";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "@/index.css";

const files: readonly GitChangedFile[] = [
  {
    path: "src/retry.ts",
    previousPath: null,
    status: "modified",
    stage: "unstaged",
    insertions: 2,
    deletions: 1,
    isBinary: false,
    sizeBytes: 17,
    stagedOid: null,
    worktreeOid: null,
  },
];
const dark = new URLSearchParams(window.location.search).get("dark") === "1";
useSettingsStore.getState().setTheme(dark ? "dark" : "light");
export function Fixture() {
  const { model } = useGitPierreFileTreeModel(files);
  return (
    <div
      style={{ width: 280, height: 400 }}
      className="bg-background text-foreground"
    >
      <FileTree model={model} style={GIT_PANEL_PIERRE_FILE_TREE_THEME_STYLE} />
    </div>
  );
}
const root = document.getElementById("root");
if (root === null) throw new Error("Missing fixture root");
createRoot(root).render(<Fixture />);
