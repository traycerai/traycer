import { useEffect, type ReactNode } from "react";
import type { EpicIndexLevelKey } from "@traycer/protocol/host/epic/index-subscribe";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  entryOf,
  indexStreamClientFactory,
  rootEntries,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { createArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-stream-session";
import { ArtifactIndexSessionContext } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { EpicSidebarColumn } from "@/components/epic-canvas/sidebar/epic-sidebar-column";
import {
  ArtifactTreeSurfaceContext,
  type ArtifactTreeSurface,
} from "@/components/epic-canvas/sidebar/artifact-tree-surface";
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
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { requestSidebarNodeReveal } from "@/stores/epics/sidebar-node-reveal-store";
import { useTabsStore } from "@/stores/tabs/store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import { attachFixtureTab } from "./attach-fixture-tab";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  createFixtureSessionHostClient,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * THE TASK'S ARTIFACT TREE, in real Chrome, with a task big enough to need its
 * windowing: the production sidebar column (`EpicSidebarColumn`, so the
 * Artifacts panel has its root drop zone) over a real store, inside the one
 * `RootDndProvider` the app shell mounts. Nothing is faked above the store but
 * the host's answer to a write.
 *
 * The task holds 60 specs with tickets and notes nested under them (one with
 * a supporting `images/` file of its own), and a source checkout an agent left
 * under `scratch/` - a few thousand files in nested directories, which the
 * panel draws under collapsed folder rows, and an `inbox/` folder of fresh
 * captures at the top. `?files=N` sets how many files
 * the checkout holds (default 2400), `?specs=N` how many specs (default 60),
 * and `?fontSize=N` the UI font size, as the Appearance setting does (10-20;
 * the app's default when absent). `?touch` draws the tree as the phone's
 * drawer asks for it under a finger.
 *
 * Load it by hand at `/src/__tests__/browser/artifact-tree-windowing.html`
 * (with `bun run dev`, or the browser tests' dev server), then scroll, rename
 * (the row's `...` menu), drag a row onto another to reparent it, or choose
 * "Select artifacts" in the Artifacts header's "..." menu to tick rows. The
 * buttons above the tree open and close every folder; a drag's reparent is
 * answered by a host that accepts every write.
 *
 * `window.__artifactTreeProbe` reads what the spec needs of the page.
 */
interface ArtifactTreeProbe {
  readonly ready: true;
  readonly indexWatches: () => IndexWatch[];
  readonly answerTotal: () => void;
  readonly answerIndex: () => void;
  readonly confirmIndex: (confirmed: boolean) => void;
  readonly disconnect: () => void;
  readonly indexPins: () => number;
  readonly reconnect: () => void;
  readonly sourceId: string;
  readonly targetId: string;
  /** An artifact nested under another, near the top of the list. */
  readonly nestedSourceId: string;
  /** The folder row at the top of the list. */
  readonly folderPath: string;
  /** Whether a drag is in flight. */
  readonly dragging: () => boolean;
  /** The task's "Reveal in Sidebar" for an artifact. */
  readonly reveal: (id: string) => void;
  /** Opens every folder row, as a person pressing each one would. */
  readonly expandAllFolders: () => void;
  readonly collapseAllFolders: () => void;
  /** The parent the task's tree gives an artifact, or `null` at the top. */
  readonly parentOf: (id: string) => string | null | undefined;
  /** The row a drag in flight would reparent onto, or `null`. */
  readonly reparentTarget: () => string | null;
}

declare global {
  interface Window {
    __artifactTreeProbe?: ArtifactTreeProbe;
  }
}

const EPIC_ID = "artifact-tree-epic";
const HOST_ID = "artifact-tree-host";
const DEFAULT_SPEC_COUNT = 60;
const DEFAULT_FILE_COUNT = 2400;
const PACKAGES = ["api", "app", "cli", "core", "docs", "infra", "sdk", "web"];
const AREAS = ["src", "src/lib", "src/components", "test", "scripts", "config"];
/**
 * A drag from this row onto that one leaves the rows mounted at the start and
 * lands on one that was not mounted then: about twenty rows past them.
 */
const SOURCE_ID = "spec-3";
const TARGET_ID = "spec-12";
const NESTED_SOURCE_ID = "spec-2-note-1";
const INBOX_PATH = "inbox";
const NOW = Date.now();

useSettingsStore.getState().setTheme("dark");
// `ThemeProvider` writes the UI font size to `<html>`; this page mounts none.
const requestedFontSize = new URLSearchParams(window.location.search).get(
  "fontSize",
);
if (requestedFontSize !== null) {
  useSettingsStore
    .getState()
    .setUiFontSize(Number.parseInt(requestedFontSize, 10));
}
document.documentElement.style.fontSize = `${String(useSettingsStore.getState().uiFontSize)}px`;

function countParam(name: string, fallback: number): number {
  const raw = new URLSearchParams(window.location.search).get(name);
  const parsed = raw === null ? Number.NaN : Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function seedArtifacts(files: number): SeededArtifact[] {
  const artifacts: SeededArtifact[] = [];
  // Specs are the newest records, so they lead the default order.
  for (
    let spec = 0;
    spec < countParam("specs", DEFAULT_SPEC_COUNT);
    spec += 1
  ) {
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
  for (const name of ["a", "b", "c"]) {
    artifacts.push(
      seededFile(
        `inbox-${name}`,
        `${INBOX_PATH}/${name}.txt`,
        NOW + 5_000,
        null,
      ),
    );
  }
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

const INDEX = new URLSearchParams(window.location.search).has("index");
const SURFACE: ArtifactTreeSurface | null = new URLSearchParams(
  window.location.search,
).has("touch")
  ? { onRowActivated: () => undefined, revealRowControls: true }
  : null;
const ARTIFACTS = INDEX
  ? []
  : seedArtifacts(countParam("files", DEFAULT_FILE_COUNT));
const lane = new FakeEpicIndexLane({
  autoConnect: true,
  mode: new URLSearchParams(window.location.search).has("held")
    ? "queued"
    : "sync",
});
if (INDEX)
  lane.upsert([
    ...rootEntries(24_000),
    entryOf("folder-file", { kind: "file", relativePath: "docs/file.txt" }),
    entryOf("child", { parentId: "a00000", title: "Nested child" }),
  ]);
if (INDEX && new URLSearchParams(window.location.search).has("add-child")) {
  const parent = entryOf("a00000", {});
  lane.upsert([
    { ...parent, artifact: { ...parent.artifact, layout: "folder" } },
  ]);
}
const indexSession = INDEX
  ? createArtifactIndexSession({
      epicId: EPIC_ID,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: (task) => {
        queueMicrotask(task);
      },
      now: () => performance.now(),
    })
  : null;
interface IndexWatch {
  readonly levels: {
    readonly key: EpicIndexLevelKey;
    readonly ranges: readonly {
      readonly start: number;
      readonly count: number;
    }[];
  }[];
}
function indexWatches(): IndexWatch[] {
  return lane.session.sentOfKind("watch").map((frame) => ({
    levels: frame.levels.map((level) => ({
      key: level.key,
      ranges: level.ranges,
    })),
  }));
}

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

const queryClient = createPageQueryClient();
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
if (!INDEX)
  attachFixtureTab(EPIC_ID, VIEW_TAB_ID, HOST_ID, SESSION_HOST_CLIENT);
useLeftPanelStore.getState().setActivePanelId(VIEW_TAB_ID, "artifacts");

function expandFolders(open: boolean): void {
  const store = useEpicSidebarExpansionStore.getState();
  for (const key of folderKeys()) {
    if (open) store.expand(VIEW_TAB_ID, "artifacts", key);
    else store.collapse(VIEW_TAB_ID, "artifacts", key);
  }
}

export function Toolbar(): ReactNode {
  useEffect(() => {
    window.__artifactTreeProbe = {
      ready: true,
      indexWatches,
      answerTotal: () => {
        const watch = lane.session.sentOfKind("watch").at(-1);
        if (watch === undefined) throw new Error("no index watch");
        lane.session.deliver({
          kind: "levelsChanged",
          hasBinaryPayload: false,
          authorityEpoch: lane.authorityEpoch,
          generation: watch.generation,
          levels: watch.levels.map(({ levelId }) => ({
            levelId,
            revision: "before-page",
            total: 24001,
            folders: 1,
          })),
        });
      },
      answerIndex: () => lane.flush(),
      confirmIndex: (confirmed) => lane.setIndexConfirmed(confirmed),
      disconnect: () => SESSION.store.setState({ connectionStatus: "closed" }),
      indexPins: () => lane.session.sentOfKind("pin").length,
      reconnect: () => lane.session.requestReconnect(),
      sourceId: SOURCE_ID,
      targetId: TARGET_ID,
      nestedSourceId: NESTED_SOURCE_ID,
      folderPath: INBOX_PATH,
      dragging: () => useEpicDndStore.getState().activeSource !== null,
      reveal: (id) => {
        requestSidebarNodeReveal(VIEW_TAB_ID, id);
      },
      expandAllFolders: () => {
        expandFolders(true);
      },
      collapseAllFolders: () => {
        expandFolders(false);
      },
      // `undefined` for a node the tree no longer holds, `null` only for a root.
      parentOf: (id) => {
        const { nodeById } = SESSION.store.getState().tree;
        return Object.hasOwn(nodeById, id) ? nodeById[id].parentId : undefined;
      },
      reparentTarget: () => useEpicDndStore.getState().reparentTargetNodeId,
    };
    return () => {
      window.__artifactTreeProbe = undefined;
    };
  }, []);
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
      <ArtifactIndexSessionContext value={indexSession}>
        <EpicSessionContext value={SESSION}>
          <EpicSessionHostClientContext value={SESSION_HOST_CLIENT}>
            <EpicViewTabContext value={VIEW_TAB_ID}>
              <TabHostContext value={HOST_ID}>
                <RootDndProvider>
                  <div className="flex h-safe-dvh w-full flex-col bg-canvas text-canvas-foreground">
                    <Toolbar />
                    <div className="flex min-h-0 flex-1">
                      <ArtifactTreeSurfaceContext value={SURFACE}>
                        <EpicSidebarColumn
                          epicId={EPIC_ID}
                          tabId={VIEW_TAB_ID}
                          side="left"
                        />
                      </ArtifactTreeSurfaceContext>
                      <main className="min-w-0 flex-1" />
                    </div>
                  </div>
                </RootDndProvider>
              </TabHostContext>
            </EpicViewTabContext>
          </EpicSessionHostClientContext>
        </EpicSessionContext>
      </ArtifactIndexSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <Page />);
