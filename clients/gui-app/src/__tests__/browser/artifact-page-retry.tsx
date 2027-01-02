import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { EpicIndexLevelRow } from "@traycer/protocol/host/epic/index-shapes";
import { SwitcherArtifactsList } from "@/components/epic-canvas/mobile/switcher-artifacts-list";
import { ArtifactIndexSelectionProvider } from "@/components/epic-canvas/sidebar/artifact-index-selection-provider";
import { ArtifactIndexTreePanelBody } from "@/components/epic-canvas/sidebar/artifact-index-tree-panel";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { createArtifactPageReaders } from "@/stores/epics/artifact-index/artifact-page-readers";
import { createArtifactPageSession } from "@/stores/epics/artifact-index/artifact-page-session";
import { ArtifactIndexSessionContext } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { emptyWorkspaceContext } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSessionAtHost,
} from "./chat-tree-fixture-session";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";

declare global {
  interface Window {
    artifactPageRetry?: {
      refuse: () => void;
      allow: () => void;
      boundaryReads: () => number;
      refresh: () => void;
    };
  }
}

const EPIC_ID = "artifact-page-retry";
const EPOCH = "artifact-page-retry-epoch";
const params = new URLSearchParams(location.search);
const phone = params.has("phone");
let refuseBoundary = params.has("boundary");
let boundaryReads = 0;
useSettingsStore.getState().setTheme("light");

function artifactRow(id: string, title: string): EpicIndexLevelRow {
  return {
    row: "artifact",
    artifact: entryOf(id, { title }).artifact,
    childCount: 0,
  };
}

const rootRows: readonly EpicIndexLevelRow[] = [
  { row: "folder", path: "notes", name: "Project notes", childCount: 1 },
  ...Array.from({ length: refuseBoundary ? 199 : 28 }, (_, i) =>
    artifactRow(`note-${i}`, `Note ${i + 1}`),
  ),
];
const childRows = [artifactRow("agenda", "Meeting agenda")];
let refusing = false;
let published = 1;
const pages = createArtifactPageSession(EPIC_ID, undefined);
const binding = pages.attach({
  hostId: POOL_HOST_ID,
  authorityEpoch: EPOCH,
  current: () => true,
  read: (request) => {
    const readsBoundary = request.windows.some(
      (window) => window.position.kind === "root" && window.offset === 100,
    );
    if (readsBoundary) boundaryReads += 1;
    if (refusing || (refuseBoundary && readsBoundary))
      return Promise.reject(
        new HostRpcError({
          code: "MESSAGE_TOO_LARGE",
          method: "epic.index.read",
          message: "Index answer exceeds its size limit",
          requestId: "size-refusal",
          fatalDetails: null,
        }),
      );
    return Promise.resolve({
      authorityEpoch: EPOCH,
      revision: { published, edits: 0 },
      windows: request.windows.map((window) => {
        const root = window.position.kind === "root";
        const rows = root ? rootRows : childRows;
        return {
          total: rows.length,
          folderCount: root ? 1 : 0,
          rows: rows.slice(window.offset, window.offset + window.limit),
          points: (window.points ?? []).map(() => null),
        };
      }),
      ids: request.ids.map((artifactId) => ({ artifactId, result: "unknown" })),
      ancestors: [],
      reveal: null,
    });
  },
});
const index = createArtifactPageReaders(EPIC_ID, pages);
window.artifactPageRetry = {
  refuse: () => {
    refusing = true;
    published += 1;
    binding.notice({
      kind: "artifactsChanged",
      authorityEpoch: EPOCH,
      revision: { published, edits: 0 },
      deletedIds: [],
      deletionsOverflowed: false,
      hasBinaryPayload: false,
    });
  },
  allow: () => {
    refusing = false;
    refuseBoundary = false;
  },
  boundaryReads: () => boundaryReads,
  refresh: () => pages.refresh(),
};

const epic = openFixtureSessionAtHost(
  {
    epicId: EPIC_ID,
    userId: "fixture-user",
    context: emptyWorkspaceContext({
      epicId: EPIC_ID,
      title: "Project notes",
      permissionRole: "owner",
    }),
  },
  POOL_HOST_ID,
);
const tabId = useEpicCanvasStore
  .getState()
  .openEpicTab(EPIC_ID, "Project notes");
const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "artifact-retry",
  extra: {},
});
const close = () => undefined;

mountFixturePage(() => (
  <FixtureProviders
    queryClient={queryClient}
    runnerHost={runnerHost}
    messengerFactory={messengerFactory}
  >
    <EpicSessionContext value={epic}>
      <ArtifactIndexSessionContext value={index}>
        <EpicViewTabContext value={tabId}>
          <TabHostContext value={POOL_HOST_ID}>
            <RootDndProvider>
              <section
                aria-label="Artifacts"
                data-testid="artifact-retry-pane"
                className="m-2 flex h-44 w-full max-w-80 flex-col overflow-hidden rounded border border-border bg-sidebar text-sidebar-foreground"
              >
                {phone ? (
                  <SwitcherArtifactsList
                    epicId={EPIC_ID}
                    tabId={tabId}
                    onClose={close}
                  />
                ) : (
                  <ArtifactIndexSelectionProvider session={index} tabId={tabId}>
                    <ArtifactIndexTreePanelBody
                      epicId={EPIC_ID}
                      tabId={tabId}
                    />
                  </ArtifactIndexSelectionProvider>
                )}
              </section>
            </RootDndProvider>
          </TabHostContext>
        </EpicViewTabContext>
      </ArtifactIndexSessionContext>
    </EpicSessionContext>
  </FixtureProviders>
));
