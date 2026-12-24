import { createRoot } from "react-dom/client";
import { FileTree } from "@pierre/trees/react";
import type { GitChangedFile } from "@traycer/protocol/host";
import { useGitPierreFileTreeModel } from "@/components/epic-canvas/git-diff/use-git-pierre-file-tree-model";
import { GIT_PANEL_PIERRE_FILE_TREE_THEME_STYLE } from "@/components/epic-canvas/pierre-tree-theme";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { ThemePreset } from "@/lib/theme-presets";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { GitStatusBadge } from "@/components/epic-canvas/git-diff/git-status-badge";
import {
  GitChangedFileRow,
  GitChangedFileStats,
} from "@/components/epic-canvas/git-diff/git-changed-file-row";
import { statusBadgeStyle } from "@/lib/git/status-icon";
import { TooltipProvider } from "@/components/ui/tooltip";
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
  ...(["added", "deleted", "renamed", "conflicted"] as const).map((status) => ({
    path: `src/${status}.ts`,
    previousPath: status === "renamed" ? "src/old.ts" : null,
    status,
    stage:
      status === "conflicted" ? ("conflicted" as const) : ("unstaged" as const),
    insertions: 2,
    deletions: 1,
    isBinary: false,
    sizeBytes: 17,
    stagedOid: null,
    worktreeOid: null,
  })),
];
const firstFile = files[0];
const longFile: GitChangedFile = {
  ...firstFile,
  path: "src/integrations/carriers/north-america/webhooks/normalize-delivery-update.ts",
};
const params = new URLSearchParams(window.location.search);
const dark = params.get("dark") === "1";
if (params.get("native") === "1") {
  setPhoneLayoutOnly(true);
  document.documentElement.classList.add("traycer-phone-layout-only");
}
Object.assign(window, {
  __setGitTreeTheme: (preset: ThemePreset, mode: "light" | "dark") => {
    useSettingsStore.getState().setThemePreset(preset);
    useSettingsStore.getState().setTheme(mode);
  },
});
useSettingsStore.getState().setTheme(dark ? "dark" : "light");
export function Fixture() {
  const { model } = useGitPierreFileTreeModel([...files, longFile]);
  return (
    <TooltipProvider>
      <div className="flex gap-4 bg-background text-foreground">
        <div style={{ width: 280, height: 400 }}>
          <FileTree
            model={model}
            style={GIT_PANEL_PIERRE_FILE_TREE_THEME_STYLE}
          />
        </div>
        <div style={{ width: 280 }}>
          <div data-testid="git-long-list-row">
            <GitChangedFileRow
              file={longFile}
              density="panel"
              active={false}
              leading={null}
              trailing={null}
              showStats
              pathRanges={[]}
              onClick={null}
              onDoubleClick={undefined}
              ariaExpanded={undefined}
              nested={false}
              className={undefined}
            />
          </div>
          {files.map((file) => {
            const status = statusBadgeStyle(file.status);
            return (
              <div
                key={file.path}
                data-testid={`git-list-${file.status}`}
                className="flex items-center gap-2"
              >
                <GitStatusBadge
                  letter={status.letter}
                  tone={status.tone}
                  label={status.label}
                  withTooltip={false}
                />
                <GitChangedFileStats file={file} className="flex" />
              </div>
            );
          })}
        </div>
      </div>
    </TooltipProvider>
  );
}
const root = document.getElementById("root");
if (root === null) throw new Error("Missing fixture root");
createRoot(root).render(<Fixture />);
