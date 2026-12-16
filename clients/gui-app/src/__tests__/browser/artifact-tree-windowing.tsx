import { useEffect, type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { ArtifactTreePanelBody } from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import {
  SidebarBulkSelectionProvider,
  useSidebarBulkSelection,
} from "@/components/epic-canvas/sidebar/epic-sidebar-selection";
import {
  openSeededArtifactStore,
  seededFile,
  seededSpec,
  type SeededArtifact,
} from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useArtifactReadStateStore } from "@/stores/epics/artifact-read-state-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { useTabsStore } from "@/stores/tabs/store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  createFixtureSessionHostClient,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE TASK'S ARTIFACT TREE, in real Chrome, with a task big enough to need its
 * windowing: the production `ArtifactTreePanelBody` over a real store, inside
 * the one `RootDndProvider` the app shell mounts. Nothing is faked above the
 * store but the host's answer to a write.
 *
 * The task holds 60 specs with tickets and notes nested under them (one with
 * a supporting `images/` file of its own), and a source checkout an agent left
 * under `scratch/` - a few thousand files in nested directories, which the
 * panel draws under collapsed folder rows. Two files are unread. `?files=N`
 * sets how many files the checkout holds (default 2400).
 *
 * Load it by hand at `/src/__tests__/browser/artifact-tree-windowing.html`
 * (with `bun run dev`, or the browser tests' dev server), then scroll, rename
 * (the row's `...` menu), drag a row onto another to reparent it, or press
 * "Select" and tick rows. The buttons above the tree open and close every
 * folder; a drag's reparent is answered by a host that accepts every write.
 *
 * `window.__artifactTreeProbe` reads what the spec needs of the page.
 */
interface ArtifactTreeProbe {
  readonly ready: true;
  readonly sourceId: string;
  readonly targetId: string;
  readonly unreadIds: ReadonlyArray<string>;
  /** Opens every folder row, as a person pressing each one would. */
  readonly expandAllFolders: () => void;
  readonly collapseAllFolders: () => void;
  /** The parent the task's tree gives an artifact, or `null` at the top. */
  readonly parentOf: (id: string) => string | null;
  /** The row a drag in flight would reparent onto, or `null`. */
  readonly reparentTarget: () => string | null;
  readonly enterSelection: () => void;
  readonly selectedCount: () => number;
}

declare global {
  interface Window {
    __artifactTreeProbe?: ArtifactTreeProbe;
  }
}

const EPIC_ID = "artifact-tree-epic";
const HOST_ID = "artifact-tree-host";
const SPEC_COUNT = 60;
const DEFAULT_FILE_COUNT = 2400;
const PACKAGES = ["api", "app", "cli", "core", "docs", "infra", "sdk", "web"];
const AREAS = ["src", "src/lib", "src/components", "test", "scripts", "config"];
/** A drag from this row onto that one crosses most of the list. */
const SOURCE_ID = "spec-3";
const TARGET_ID = "spec-40";
const UNREAD_IDS = ["spec-7-note-1", "file-1500"];
const NOW = Date.now();

useSettingsStore.getState().setTheme("dark");

function fileCount(): number {
  const raw = new URLSearchParams(window.location.search).get("files");
  const parsed = raw === null ? Number.NaN : Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_FILE_COUNT;
}

function seedArtifacts(files: number): SeededArtifact[] {
  const artifacts: SeededArtifact[] = [];
  // Specs are the newest records, so they lead the default order.
  for (let spec = 0; spec < SPEC_COUNT; spec += 1) {
    const id = `spec-${String(spec)}`;
    const updatedAt = NOW - spec * 1_000;
    artifacts.push(seededSpec(id, updatedAt, null));
    for (let child = 0; child < 3; child += 1) {
      const childId = `${id}-note-${String(child)}`;
      artifacts.push(seededSpec(childId, updatedAt - child - 1, id));
      if (child === 0) {
        for (let leaf = 0; leaf < 2; leaf += 1) {
          artifacts.push(
            seededSpec(
              `${childId}-leaf-${String(leaf)}`,
              updatedAt - 10 - leaf,
              childId,
            ),
          );
        }
      }
    }
  }
  // A page's own supporting file keeps its place under the page.
  artifacts.push(
    seededFile("spec-0-diagram", "images/diagram.png", NOW, "spec-0"),
  );
  artifacts.push(seededFile("notes-readme", "README.md", NOW - 100_000, null));
  for (let index = 0; index < files; index += 1) {
    const pkg = PACKAGES[index % PACKAGES.length];
    const area = AREAS[Math.floor(index / PACKAGES.length) % AREAS.length];
    artifacts.push(
      seededFile(
        `file-${String(index)}`,
        `scratch/checkout/${pkg}/${area}/module-${String(index)}.ts`,
        NOW - 1_000_000 - index,
        null,
      ),
    );
  }
  return artifacts;
}

const ARTIFACTS = seedArtifacts(fileCount());

/** The folder keys the panel keeps in the sidebar's expansion store. */
function folderKeys(): ReadonlyArray<string> {
  const keys = new Set<string>();
  for (const artifact of ARTIFACTS) {
    if (artifact.parentId !== null || artifact.relativePath === null) continue;
    const segments = artifact.relativePath.split("/");
    for (let depth = 1; depth < segments.length; depth += 1) {
      keys.add(`artifact-folder:${segments.slice(0, depth).join("/")}`);
    }
  }
  return [...keys];
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "artifact-tree",
  extra: {},
});
const SESSION_HOST_CLIENT = createFixtureSessionHostClient({
  queryClient,
  requestId: () => "artifact-tree-session",
  bearerToken: "tok-1",
  handlers: {},
});

const SESSION = openSeededArtifactStore(EPIC_ID, ARTIFACTS, () =>
  Promise.resolve({ hostId: HOST_ID }),
);
getOpenEpicRegistry().acquire(EPIC_ID, () => SESSION);
handleHostIds.set(SESSION, HOST_ID);

const VIEW_TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
useTabsStore.getState().ensurePresent({ kind: "epic", id: VIEW_TAB_ID });

// Everything but the unread files is read, as a person who has been through
// the task leaves it.
useArtifactReadStateStore.getState().seedEpicArtifacts(
  EPIC_ID,
  ARTIFACTS.filter((artifact) => !UNREAD_IDS.includes(artifact.id)).map(
    (artifact) => ({ id: artifact.id, updatedAt: artifact.updatedAt }),
  ),
);

function expandFolders(open: boolean): void {
  const store = useEpicSidebarExpansionStore.getState();
  for (const key of folderKeys()) {
    if (open) store.expand(VIEW_TAB_ID, "artifacts", key);
    else store.collapse(VIEW_TAB_ID, "artifacts", key);
  }
}

export function Toolbar(): ReactNode {
  const selection = useSidebarBulkSelection();
  useEffect(() => {
    window.__artifactTreeProbe = {
      ready: true,
      sourceId: SOURCE_ID,
      targetId: TARGET_ID,
      unreadIds: UNREAD_IDS,
      expandAllFolders: () => {
        expandFolders(true);
      },
      collapseAllFolders: () => {
        expandFolders(false);
      },
      parentOf: (id) =>
        SESSION.store.getState().tree.nodeById[id]?.parentId ?? null,
      reparentTarget: () => useEpicDndStore.getState().reparentTargetNodeId,
      enterSelection: selection.enterSelectionMode,
      selectedCount: () => selection.selectedCount,
    };
    return () => {
      window.__artifactTreeProbe = undefined;
    };
  }, [selection.enterSelectionMode, selection.selectedCount]);
  return (
    <div className="flex gap-1 border-b border-border p-1 text-ui-sm">
      <button
        type="button"
        data-testid="fixture-expand-folders"
        className="rounded border border-border px-2"
        onClick={() => {
          expandFolders(true);
        }}
      >
        Open all folders
      </button>
      <button
        type="button"
        data-testid="fixture-collapse-folders"
        className="rounded border border-border px-2"
        onClick={() => {
          expandFolders(false);
        }}
      >
        Close all folders
      </button>
      <button
        type="button"
        data-testid="fixture-select"
        className="rounded border border-border px-2"
        onClick={selection.enterSelectionMode}
      >
        Select
      </button>
      <span data-testid="fixture-selected" className="px-2">
        {selection.selectedCount} selected
      </span>
    </div>
  );
}

export function Page(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <EpicSessionHostClientContext value={SESSION_HOST_CLIENT}>
          <EpicViewTabContext value={VIEW_TAB_ID}>
            <TabHostContext value={HOST_ID}>
              <RootDndProvider>
                <SidebarBulkSelectionProvider panelId="artifacts">
                  <div className="flex h-safe-dvh w-full bg-canvas text-canvas-foreground">
                    <aside
                      data-testid="artifact-tree-column"
                      className="flex h-full w-80 shrink-0 flex-col border-r border-border"
                    >
                      <Toolbar />
                      <ArtifactTreePanelBody
                        epicId={EPIC_ID}
                        tabId={VIEW_TAB_ID}
                      />
                    </aside>
                  </div>
                </SidebarBulkSelectionProvider>
              </RootDndProvider>
            </TabHostContext>
          </EpicViewTabContext>
        </EpicSessionHostClientContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <Page />);
