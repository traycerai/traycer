import { act, cleanup, render, screen } from "@testing-library/react";
import * as Y from "yjs";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  EpicListFileArtifactVersionsResponse,
  FileArtifactVersion,
} from "@traycer/protocol/host/epic/file-artifact-versions";
import type { EpicListHtmlArtifactVersionsResponse } from "@traycer/protocol/host/epic/html-artifact-versions";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import { createAppQueryClient } from "@/lib/query-client";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { CanvasTile } from "./artifact-version-canvas-tile";

/**
 * What the version-tile suites share: the real `ObjectArtifactTile` over the
 * real canvas store and a real open-epic store, and a fake host behind a real
 * `HostClient`. Each suite keeps its own `vi.mock`s and hands this the state
 * they read.
 */
export interface VersionTileState {
  client: HostClient<HostRpcRegistry> | null;
}

const EPIC_ID = "epic-1";
export const HOST_ID = "host-1";
const INSTANCE_ID = "instance-1";
export const ARTIFACT_ID = "artifact-1";

const TEXT_BY_SHA = new Map<string, string>();

function textObject(hex: string, text: string) {
  const sha256 = hex.repeat(64);
  TEXT_BY_SHA.set(sha256, text);
  return { sha256, byteLength: text.length, mediaType: "text/plain" };
}

export const ALPHA = textObject("a", "alpha notes");
export const BETA = textObject("b", "beta notes, revised");
export const GAMMA = textObject("c", "gamma notes, final");

export function fileVersion(
  versionNumber: number,
  object: FileArtifactVersion["object"],
): FileArtifactVersion {
  return {
    id: String(versionNumber).repeat(64),
    versionNumber,
    object,
    capturedAt: Date.UTC(2026, 9, versionNumber, 12, 30),
  };
}

export type FileListAnswer =
  | EpicListFileArtifactVersionsResponse
  | Promise<EpicListFileArtifactVersionsResponse>;
type FileList = (before: string | undefined) => FileListAnswer;

export const NO_VERSIONS: EpicListFileArtifactVersionsResponse = {
  versions: [],
  nextCursor: null,
  currentVersionNumber: null,
};

/** One page holding every version, newest first; the newest is current. */
export function singlePage(
  versions: FileArtifactVersion[],
): EpicListFileArtifactVersionsResponse {
  return {
    versions,
    nextCursor: null,
    currentVersionNumber: versions[0].versionNumber,
  };
}

export const NO_HTML_VERSIONS: EpicListHtmlArtifactVersionsResponse = {
  versions: [],
  nextCursor: null,
  currentVersionNumber: null,
};

function openTab(node: EpicArtifactRef): string {
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab(EPIC_ID, "Task");
  useEpicCanvasStore.getState().openTileInTab(tabId, node);
  return tabId;
}

export function tileRef(type: "file" | "html"): EpicArtifactRef {
  return {
    id: ARTIFACT_ID,
    instanceId: INSTANCE_ID,
    type,
    name: "node",
    hostId: HOST_ID,
  };
}

/** `preview` mounts the tile outside any view tab, where no pick can be kept. */
function mountTileOver(
  session: OpenedStoreForTest,
  node: EpicArtifactRef,
  surface: "view-tab" | "preview",
) {
  const tabId = openTab(node);
  // The app's own defaults, so a cached list stays fresh as long as it does
  // there. Without the retry, a failed list settles on its first answer.
  const queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({
    queries: { ...queryClient.getDefaultOptions().queries, retry: false },
  });
  let shownInstanceId = node.instanceId;
  const tree = () => (
    <EpicSessionContext.Provider value={session}>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={0}>
          <EpicViewTabContext.Provider
            value={surface === "view-tab" ? tabId : null}
          >
            <TabHostContext.Provider value={HOST_ID}>
              <CanvasTile
                epicId={EPIC_ID}
                tabId={tabId}
                instanceId={shownInstanceId}
              />
            </TabHostContext.Provider>
          </EpicViewTabContext.Provider>
        </TooltipProvider>
      </QueryClientProvider>
    </EpicSessionContext.Provider>
  );
  const view = render(tree());
  return {
    user: userEvent.setup(),
    queryClient,
    /** The mounted tile is handed another artifact's node. */
    reuseFor: (next: EpicArtifactRef) => {
      useEpicCanvasStore.getState().openTileInTab(tabId, next);
      shownInstanceId = next.instanceId;
      view.rerender(tree());
    },
    keptTile: () => {
      const tile =
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          INSTANCE_ID
        ];
      if (tile?.type !== "file" && tile?.type !== "html")
        throw new Error("Expected the artifact tile to stay open.");
      return tile;
    },
  };
}

export function versionButton(): HTMLElement {
  return screen.getByRole("button", { name: /File version history/ });
}

export async function openVersionMenu(user: UserEvent): Promise<void> {
  await user.click(versionButton());
  await screen.findByRole("menu");
}

/** Each radio row's version line, without its capture time. */
export function rowLabels(): string[] {
  return screen
    .getAllByRole("menuitemradio")
    .map(
      (row) =>
        /Version \d+( · Latest)?|Saved version|Latest/.exec(
          String(row.textContent),
        )?.[0] ?? "",
    );
}

export function checkedRowLabels(): string[] {
  const labels = rowLabels();
  return screen
    .getAllByRole("menuitemradio")
    .flatMap((row, index) =>
      row.getAttribute("aria-checked") === "true" ? [labels[index]] : [],
    );
}

export async function showOlderVersions(user: UserEvent): Promise<void> {
  await user.click(screen.getByRole("button", { name: /version history/ }));
  await user.click(
    await screen.findByRole("menuitem", { name: "Older versions" }),
  );
}

/**
 * An open-epic session over the real runtime and projector, its wire silent.
 * Its artifacts are whatever the test writes into the replica's doc.
 */
function openTileSession(): OpenedStoreForTest {
  return openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: {
      streamClientFactory: () => ({
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => undefined,
      }),
      laneSelection: null,
    },
    writeCommand: null,
  });
}

export function versionTileHarness(state: VersionTileState) {
  let opened: OpenedStoreForTest | null = null;

  function session(): OpenedStoreForTest {
    if (opened === null) throw new Error("prepare() opens the session");
    return opened;
  }

  /**
   * Writes `fields` onto `artifactId`'s entry, creating it. A change reaches
   * an open tile through the store's own projection.
   */
  function writeArtifact(
    artifactId: string,
    fields: Partial<ArtifactProjection>,
  ): void {
    const { doc } = session();
    act(() => {
      doc.transact(() => {
        const root = doc.getMap<unknown>("epic");
        const known = root.get("artifacts");
        const artifacts: Y.Map<unknown> =
          known instanceof Y.Map ? known : new Y.Map();
        if (artifacts !== known) root.set("artifacts", artifacts);
        const found: unknown = artifacts.get(artifactId);
        const entry: Y.Map<unknown> =
          found instanceof Y.Map ? found : new Y.Map();
        if (entry !== found) artifacts.set(artifactId, entry);
        const written = {
          id: artifactId,
          title: "Untitled",
          parentId: null,
          artifactRoomId: null,
          createdAt: 0,
          updatedAt: 0,
          createdManually: false,
          ...fields,
        };
        for (const [key, value] of Object.entries(written))
          entry.set(key, value);
      });
    });
  }

  function setArtifact(
    overrides: Partial<ArtifactProjection> &
      Pick<ArtifactProjection, "kind" | "folderName">,
  ): void {
    writeArtifact(ARTIFACT_ID, overrides);
  }

  /** Projects `artifactId` as a text file holding `object`. */
  function writeTextFile(
    artifactId: string,
    object: FileArtifactVersion["object"],
  ): void {
    writeArtifact(artifactId, {
      kind: "file",
      folderName: "notes.txt",
      object: { ...object, status: "published" },
    });
  }

  function setTextFile(object: FileArtifactVersion["object"]): void {
    writeTextFile(ARTIFACT_ID, object);
  }

  function startHost(options: {
    readonly listFiles: (
      before: string | undefined,
      artifactId: string,
    ) => FileListAnswer;
    readonly htmlPages: (
      before: string | undefined,
    ) =>
      | EpicListHtmlArtifactVersionsResponse
      | Promise<EpicListHtmlArtifactVersionsResponse>;
  }) {
    const fileListRequests: Array<{
      readonly artifactId: string;
      readonly before: string | undefined;
    }> = [];
    const fixture = buildEnvironmentClient({
      hostId: HOST_ID,
      handlers: {
        "epic.listFileArtifactVersions": (params) => {
          fileListRequests.push({
            artifactId: params.artifactId,
            before: params.before,
          });
          return options.listFiles(params.before, params.artifactId);
        },
        "epic.listHtmlArtifactVersions": (params) =>
          options.htmlPages(params.before),
        "epic.readArtifactObject": (params) => {
          if (params.want.kind === "url") {
            return {
              kind: "url",
              url: `https://cdn.example/${params.sha256}`,
              expiresAt: Date.now() + 60 * 60 * 1000,
            };
          }
          const text = TEXT_BY_SHA.get(params.sha256);
          if (text === undefined) {
            return { kind: "unavailable", reason: "missing" };
          }
          return {
            kind: "bytes",
            bytesBase64: btoa(text),
            offset: 0,
            totalBytes: text.length,
            mediaType: "text/plain",
          };
        },
      },
    });
    state.client = fixture.client;
    return { fileListRequests };
  }

  function startFileHost(listFiles: FileList) {
    return startHost({ listFiles, htmlPages: () => NO_HTML_VERSIONS });
  }

  function mountTileIn(node: EpicArtifactRef, surface: "view-tab" | "preview") {
    return mountTileOver(session(), node, surface);
  }

  function mountTile(node: EpicArtifactRef) {
    return mountTileIn(node, "view-tab");
  }

  return {
    mountTile,
    mountTileIn,
    setArtifact,
    writeTextFile,
    setTextFile,
    startHost,
    startFileHost,
    prepare: (): void => {
      opened = openTileSession();
      // jsdom implements neither, and the viewer mints one per file it shows.
      Object.defineProperty(URL, "createObjectURL", {
        configurable: true,
        value: () => "blob:test/file",
      });
      Object.defineProperty(URL, "revokeObjectURL", {
        configurable: true,
        value: () => undefined,
      });
      recordNegotiatedHostMethods(HOST_ID, [
        "epic.readArtifactObject",
        "epic.listFileArtifactVersions",
        "epic.listHtmlArtifactVersions",
      ]);
    },
    reset: (): void => {
      cleanup();
      resetNegotiatedManifests();
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState());
      session().dispose();
      opened = null;
      state.client = null;
    },
  };
}
