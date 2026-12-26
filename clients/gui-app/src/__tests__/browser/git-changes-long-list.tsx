/* oxlint-disable react/only-export-components -- Browser fixture keeps its component with the probe that drives it. */
import { useSyncExternalStore, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import type {
  GitChangedFileV11,
  GitListChangedFilesResponseV11,
  GitStage,
  SubmoduleChangeset,
} from "@traycer/protocol/host";
import {
  DIFF_TILE_DND_TYPE,
  readEpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import { EPIC_CANVAS_DRAG_ACTIVATION_DISTANCE } from "@/components/epic-canvas/dnd/epic-canvas-pointer-sensor";
import { SelectedRepoChanges } from "@/components/epic-canvas/git-diff/selected-repo-changes";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { isGitDiffTileRef } from "@/stores/epics/canvas/types";
import { useGitPanelStore } from "@/stores/epics/git-panel-store";
import { DEFAULT_UI_FONT_SIZE } from "@/stores/settings/settings-store";
import { makeGitFileDiffTileForFile } from "@/lib/git/git-diff-tile";
import { mountFixturePage } from "./chat-tree-fixture-session";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * The changed-files panel below its header, over fake git data. `?files=N` is
 * the size of the long list. `?shape=single` is one repository of N changed
 * files. `?shape=multi` is a repository with a submodule of N files, a second
 * dirty submodule and a clean one. `?layout=tree` opens the tree view.
 * `?dnd=1` lets a row be dragged onto a drop target beside the panel.
 */
const params = new URLSearchParams(window.location.search);
const FILES = Number(params.get("files") ?? "500");
const SHAPE = params.get("shape") === "multi" ? "multi" : "single";
const EPIC_ID = "git-long-list-epic";
const HOST_ID = "git-long-list-host";
const ROOT = "/repo";

function changedFile(path: string, stage: GitStage): GitChangedFileV11 {
  return {
    path,
    previousPath: null,
    status: "modified",
    stage,
    isBinary: false,
    insertions: 1,
    deletions: 0,
    sizeBytes: 10,
    stagedOid: null,
    worktreeOid: null,
    gitlink: null,
  };
}

/** Zero-padded so the panel's path sort keeps the files in index order. */
function files(prefix: string, count: number): GitChangedFileV11[] {
  return Array.from({ length: count }, (_, index) =>
    changedFile(
      `${prefix}/module-${String(index).padStart(5, "0")}.ts`,
      "unstaged",
    ),
  );
}

function submodule(
  parentPath: string,
  changed: ReadonlyArray<GitChangedFileV11>,
): SubmoduleChangeset {
  return {
    repoRoot: `${ROOT}/${parentPath}`,
    parentPath,
    branch: "main",
    repoState: { kind: "clean" },
    files: [...changed],
    pointer: {
      kind: "normal",
      recordedPinSha: "1111111111",
      submoduleHeadSha: "2222222222",
      diverged: changed.length > 0,
      commitChanged: changed.length > 0,
      modifiedContent: changed.length > 0,
      untrackedContent: false,
    },
    availability: { state: "ok" },
  };
}

function initialData(): GitListChangedFilesResponseV11 {
  const base: GitListChangedFilesResponseV11 = {
    runningDir: ROOT,
    headSha: "deadbeefcafe",
    branch: "main",
    fingerprint: "fp-0",
    repoMode: "normal",
    repoState: { kind: "clean" },
    files: [],
    submodules: [],
  };
  if (SHAPE === "single") return { ...base, files: files("src", FILES) };
  return {
    ...base,
    files: [
      ...files("root", 30),
      changedFile("root/staged-a.ts", "staged"),
      changedFile("root/staged-b.ts", "staged"),
    ],
    submodules: [
      submodule("big", files("big", FILES)),
      submodule("second", files("second", 200)),
      submodule("tidy", []),
    ],
  };
}

interface State {
  readonly mounted: boolean;
  readonly data: GitListChangedFilesResponseV11;
}

let state: State = { mounted: false, data: initialData() };
const listeners = new Set<() => void>();

function commit(next: State): void {
  state = next;
  listeners.forEach((listener) => listener());
}

/** Applies `edit` to one repository's files: the root's, or a submodule's. */
function editFiles(
  repo: string,
  edit: (files: GitChangedFileV11[]) => GitChangedFileV11[],
): void {
  const data = state.data;
  commit({
    ...state,
    data: {
      ...data,
      fingerprint: `${data.fingerprint}+`,
      files: repo === "root" ? edit([...data.files]) : data.files,
      submodules: data.submodules.map((entry) =>
        entry.parentPath === repo
          ? { ...entry, files: edit([...entry.files]) }
          : entry,
      ),
    },
  });
}

const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Fixture");
useGitPanelStore
  .getState()
  .setListLayout(
    EPIC_ID,
    params.get("layout") === "tree" ? "tree" : "sections",
  );

let droppedPath: string | null = null;

const probe = {
  /** The file the last row dropped on the target was of. */
  dropped(): string | null {
    return droppedPath;
  },
  mount(): void {
    flushSync(() => commit({ ...state, mounted: true }));
  },
  unmount(): void {
    flushSync(() => commit({ ...state, mounted: false }));
  },
  /** One file's line count changes, as a watcher update does. */
  touch(repo: string, index: number, insertions: number): void {
    flushSync(() =>
      editFiles(repo, (list) => {
        list[index] = { ...list[index], insertions };
        return list;
      }),
    );
  },
  addFiles(repo: string, paths: ReadonlyArray<string>): void {
    flushSync(() =>
      editFiles(repo, (list) => [
        ...paths.map((path) => changedFile(path, "unstaged")),
        ...list,
      ]),
    );
  },
  setStage(repo: string, path: string, stage: GitStage): void {
    flushSync(() =>
      editFiles(repo, (list) =>
        list.map((file) => (file.path === path ? { ...file, stage } : file)),
      ),
    );
  },
  setCount(repo: string, count: number): void {
    flushSync(() => editFiles(repo, () => files(repo, count)));
  },
  /** Focuses a file's diff tile on the canvas, which marks its row active. */
  openDiff(repo: string, path: string): void {
    const list =
      repo === "root"
        ? state.data.files
        : (state.data.submodules.find((entry) => entry.parentPath === repo)
            ?.files ?? []);
    const file = list.find((entry) => entry.path === path);
    if (file === undefined) throw new Error(`no file ${path} in ${repo}`);
    const tile = makeGitFileDiffTileForFile({
      hostId: HOST_ID,
      runningDir: repo === "root" ? ROOT : `${ROOT}/${repo}`,
      file,
      repositoryContext: null,
    });
    flushSync(() => {
      useEpicCanvasStore.getState().openTileInTab(tabId, tile);
    });
  },
};

declare global {
  interface Window {
    __git?: typeof probe;
  }
}
window.__git = probe;
// The app's own root size, which sets how tall a row is.
document.documentElement.style.fontSize = `${DEFAULT_UI_FONT_SIZE}px`;

const queryClient = createPageQueryClient();
const NOOP = (): void => undefined;
const SUBSCRIPTION = {
  data: null,
  error: null,
  isPending: false,
  repoState: null,
  repoMode: null,
  pollStartedAtMs: null,
  watcherStatus: null,
};

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function Fixture(): ReactNode {
  const current = useSyncExternalStore(subscribe, () => state);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <div
          className="flex h-[700px] w-full max-w-96 flex-col bg-background text-foreground"
          data-testid="panel"
        >
          {current.mounted ? (
            <SelectedRepoChanges
              epicId={EPIC_ID}
              viewTabId={tabId}
              selected={{
                hostId: HOST_ID,
                rootRunningDir: ROOT,
                repoRoot: ROOT,
              }}
              rootLabel="app"
              subscription={SUBSCRIPTION}
              snapshot={{
                data: current.data,
                isPending: false,
                error: null,
              }}
              onRefresh={NOOP}
              isRefreshing={false}
            />
          ) : null}
        </div>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function DropTarget(): ReactNode {
  const { setNodeRef } = useDroppable({ id: "git-drop-target" });
  return (
    <div
      ref={setNodeRef}
      className="h-[700px] flex-1 border"
      data-testid="drop-target"
    />
  );
}

function recordDrop(event: DragEndEvent): void {
  const source = readEpicCanvasDragSourceData(event.active.data.current);
  if (event.over === null || source?.kind !== DIFF_TILE_DND_TYPE) return;
  const { tile } = source;
  if (isGitDiffTileRef(tile) && tile.diff.kind === "file") {
    droppedPath = tile.diff.filePath;
  }
}

function DragFixture(): ReactNode {
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: EPIC_CANVAS_DRAG_ACTIVATION_DISTANCE },
    }),
    useSensor(KeyboardSensor),
  );
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragEnd={recordDrop}
    >
      <div className="flex">
        <div className="w-full max-w-96">
          <Fixture />
        </div>
        <DropTarget />
      </div>
    </DndContext>
  );
}

mountFixturePage(params.get("dnd") === "1" ? DragFixture : Fixture);
