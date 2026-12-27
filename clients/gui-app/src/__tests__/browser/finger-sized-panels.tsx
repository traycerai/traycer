/* oxlint-disable react/only-export-components -- Browser fixture keeps its components with the page that renders them. */
import { useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  MockRunnerHost,
  MockTraycerCli,
} from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { DiffTabToolbar } from "@/components/epic-canvas/git-diff/diff-tab-toolbar";
import { MobileHistoryDeleteSheet } from "@/components/epics/mobile/mobile-history-delete-sheet";
import { RecentWorkspacesSection } from "@/components/home/host-workspace-selector/recent-workspaces-section";
import {
  PickerPopover,
  PickerPopoverContent,
} from "@/components/home/pickers/picker-popover";
import { HostChoiceList } from "@/components/settings/host-scope/host-choice-list";
import { HostChoiceRefreshButton } from "@/components/settings/host-scope/host-refresh-buttons";
import { ShellProgramCombobox } from "@/components/settings/panels/shell/shell-program-combobox";
import { bridgeShellProbeSource } from "@/components/settings/panels/shell/use-bridge-shell-config-controller";
import { ThemeGallery } from "@/components/settings/themes/theme-gallery";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { DEFAULT_UI_FONT_SIZE } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * The small controls of the phone's panels, each in the real component that
 * draws it: `?panel=folders|computers|themes|shells|delete|diff`. The page is at the
 * app's default text size, or at `&text=<px>`, since these controls' sizes
 * follow the text. Forgetting a folder takes its row away, so a spec can see
 * where a press landed; its fourth folder is one that failed to open.
 */
const params = new URLSearchParams(window.location.search);
const textPx = params.get("text") ?? String(DEFAULT_UI_FONT_SIZE);
document.documentElement.style.fontSize = `${textPx}px`;

const noop = (): void => undefined;
const settled = (): Promise<boolean> => Promise.resolve(true);

const FAILED_FOLDER = "/home/person/dev/canvas-e2e-scratch";
const RECENT_FOLDERS = [
  "/home/person/.traycer/epics/c46474e3-fe17-4a65-9f5e-0b9d4f1b2c3d/folder",
  "/tmp/fc-live-needs-you-dir",
  "/home/person/traycer-research/send-to-builder/qa-repo",
  FAILED_FOLDER,
].map((path) => ({ path, lastOpenedAt: "2026-12-25T10:00:00.000Z" }));

function Folders(): ReactNode {
  const [entries, setEntries] = useState(RECENT_FOLDERS);
  return (
    <PickerPopover open>
      <PickerPopoverContent sheetTitle="Folder and branch" layout="bare">
        <div className="flex min-w-0 flex-wrap items-center p-3">
          <RecentWorkspacesSection
            entries={entries}
            activeCount={0}
            pendingPath={null}
            failedPaths={new Set([FAILED_FOLDER])}
            onAdd={settled}
            onLocate={settled}
            onForget={(forgotten) => {
              setEntries((current) =>
                current.filter((entry) => entry.path !== forgotten),
              );
              return settled();
            }}
          />
        </div>
      </PickerPopoverContent>
    </PickerPopover>
  );
}

const COMPUTERS = ["Pro", "Air", "Build Mac"].map((name) => ({
  hostId: name,
  name,
  kind: "computer" as const,
  ownerKey: "me",
  ownerLabel: "You",
  ready: true,
  offline: false,
  local: name === "Pro",
  inTask: false,
  disabled: false,
  immediate: true,
  detail: null,
  consequence: null,
}));

function Computers(): ReactNode {
  return (
    <PickerPopover open>
      <PickerPopoverContent sheetTitle="Computer" layout="bare">
        <HostChoiceList
          choices={COMPUTERS}
          selectedId="Pro"
          recentIds={[]}
          heading="Choose a host"
          alwaysShowSearch
          onChoose={noop}
          onDismiss={noop}
          renderRow={null}
          footer={null}
          refreshControl={
            <HostChoiceRefreshButton
              onRefresh={() => Promise.resolve()}
              refreshing={false}
            />
          }
        />
      </PickerPopoverContent>
    </PickerPopover>
  );
}

const cli = new MockTraycerCli();
const runnerHost = new MockRunnerHost({
  signInUrl: "https://example.invalid/signin",
  authnBaseUrl: "https://example.invalid",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: cli,
});

function Shells(): ReactNode {
  return (
    <ShellProgramCombobox
      value="/bin/zsh"
      synthesised
      shells={["zsh", "bash", "fish"].map((name) => ({
        name,
        path: `/bin/${name}`,
        isDefault: name === "zsh",
        source: "detected" as const,
        missing: false,
      }))}
      probeSource={bridgeShellProbeSource(cli)}
      disabled={false}
      onSelect={noop}
      onAdd={noop}
      onRemove={noop}
      onUseSystemDefault={noop}
      onRefresh={noop}
      refreshing={false}
    />
  );
}

function DiffSettings(): ReactNode {
  return (
    <DiffTabToolbar
      view={{
        mode: "unified",
        backgrounds: true,
        lineNumbers: false,
        wordWrap: true,
        ignoreWhitespace: false,
        indicatorStyle: "bars",
        collapsedFilePaths: [],
      }}
      onViewPatch={noop}
      collapseAll={null}
      refreshing={false}
      onRefresh={null}
      openFile={{
        label: "Open in editor",
        onClick: noop,
        disabled: false,
        pending: false,
      }}
    />
  );
}

function HistoryDelete(): ReactNode {
  // Nine worktrees cross the limit for showing individual checkboxes.
  const candidates = Array.from({ length: 9 }, (_, index) => ({
    worktreePath: `/repo/work-${String(index)}`,
    repoLabel: "repo",
    branch: null,
    branchStatus: null,
    uncommittedCount: 0,
    ownerEpicIds: ["task"],
    provenRemovable: true,
  }));
  return (
    <MobileHistoryDeleteSheet
      pending={{
        request: {
          ids: ["task"],
          tasks: [],
          fromSelectAll: false,
          worktreeHostId: null,
        },
        worktrees: {
          candidates,
          isChecking: false,
          isPathChecked: () => false,
          onCheckPaths: noop,
        },
      }}
      onClose={noop}
      onConfirm={noop}
    />
  );
}

const PANELS: Readonly<Record<string, () => ReactNode>> = {
  folders: Folders,
  computers: Computers,
  themes: () => <ThemeGallery />,
  shells: Shells,
  delete: HistoryDelete,
  diff: DiffSettings,
};

const panel = params.get("panel") ?? "";
const Panel = PANELS[panel];
const root = document.querySelector("#root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(
  <QueryClientProvider client={createPageQueryClient()}>
    <RunnerHostProvider runnerHost={runnerHost}>
      <TooltipProvider>
        <main className="flex justify-end p-3">
          <Panel />
        </main>
      </TooltipProvider>
    </RunnerHostProvider>
  </QueryClientProvider>,
);
