import "../../../../__tests__/test-browser-apis";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { MobileEpicTileView } from "@/components/epic-canvas/mobile/mobile-epic-tile-view";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import { createAppQueryClient } from "@/lib/query-client";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import type {
  ArtifactProjection,
  ArtifactsSlice,
} from "@/stores/epics/open-epic/types";

// The phone view swaps the shown tile in place. This suite runs it through the
// real tile render registry, so what carries over from one file's tile to the
// next is what carries over in the app.

const VIEW_TAB_ID = "view-tab-1";
const HOST_ID = "host-A";

const mocks = vi.hoisted(() => ({
  artifacts: { byId: {}, allIds: [] } as ArtifactsSlice,
  client: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mocks.client,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => null,
  useHostBinding: () => null,
}));
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicArtifact: (id: string) => ({ id }),
  useArtifactById: (id: string | null) =>
    id === null ? null : (mocks.artifacts.byId[id] ?? null),
  useEpicArtifactBodyLease: () => undefined,
  useEpicTitle: () => "Epic 1",
  useEpicChatRecordListAuthoritative: () => true,
  useEpicChatRetraction: () => null,
  useEpicTabDisplayTitle: (node: { readonly name: string }) => ({
    display: node.name,
    saveable: node.name,
  }),
  useEpicLiveArtifactTitleGenerating: () => false,
  useEpicPermissionRole: () => "owner",
  useEpicSnapshotLoaded: () => true,
  useEpicHostTransportStatus: () => "open",
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: <T,>(
    selector: (state: { artifacts: ArtifactsSlice }) => T,
  ): T => selector({ artifacts: mocks.artifacts }),
  // No task session is mounted (the handle below is null), so the tolerant
  // read answers its fallback, as the real hook does without a handle.
  useMaybeEpicStore: <T,>(_selector: unknown, fallback: T): T => fallback,
}));

// Everything the shown tile's surroundings ask of a host runtime or of an epic
// session, neither of which this suite mounts.
vi.mock("@/hooks/drafts/use-tab-draft-mirror", () => ({
  TabDraftMirrorMount: () => null,
}));
vi.mock("@/components/epic-canvas/renderers/browser-sessions-provider", () => ({
  BrowserOpenSessionsProvider: (props: { readonly children: ReactNode }) =>
    props.children,
  BrowserSessionsHostProvider: (props: { readonly children: ReactNode }) =>
    props.children,
  BrowserSessionsHostBoundary: (props: { readonly children: ReactNode }) =>
    props.children,
}));
vi.mock("@/hooks/identity/use-host-team-people", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/identity/use-host-team-people")
  >()),
  HostTeamPeopleProvider: (props: { readonly children: ReactNode }) =>
    props.children,
}));
vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({ status: "reachable", hostLabel: HOST_ID }),
  resolvedHostLabel: (r: { status: string; hostLabel: string | null }) =>
    r.status === "checking" ? null : r.hostLabel,
}));
vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-directory-entry")
  >()),
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => null,
}));
vi.mock("@/components/epic-canvas/renderers/use-chat-tile-host-label", () => ({
  useChatTileHostLabel: () => null,
}));
vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => null,
  useOpenEpicHandle: () => null,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatList: () => ({
    data: undefined,
    isError: false,
    isPending: false,
    isFetching: false,
  }),
  useCloudChatHasCloudAuthorization: () => true,
  useCloudChatViewerId: () => "viewer-1",
  cloudChatListAuthorizesRecordSweep: () => false,
}));
vi.mock("@/components/epic-canvas/mobile/mobile-current-tile-bar", () => ({
  MobileCurrentTileBar: () => null,
}));
vi.mock("@/components/epic-canvas/mobile/tab-switcher-sheet", () => ({
  TabSwitcherSheet: () => null,
}));
vi.mock("@/components/epic-canvas/mobile/mobile-tab-switcher-mount", () => ({
  MobileTabSwitcherMount: () => null,
}));

interface TextFile {
  readonly artifactId: string;
  readonly text: string;
  readonly object: FileArtifactVersion["object"];
}

function textFile(artifactId: string, hex: string, text: string): TextFile {
  return {
    artifactId,
    text,
    object: {
      sha256: hex.repeat(64),
      byteLength: text.length,
      mediaType: "text/plain",
    },
  };
}

const X = textFile("file-x", "a", "x notes");
const Y = textFile("file-y", "b", "y notes");

function version(versionNumber: number): FileArtifactVersion {
  return {
    id: String(versionNumber).repeat(64),
    versionNumber,
    object: X.object,
    capturedAt: Date.UTC(2026, 9, versionNumber, 12, 30),
  };
}

const CURSOR = "8".repeat(64);
const X_NEWEST: EpicListFileArtifactVersionsResponse = {
  versions: [version(9), version(8)],
  nextCursor: CURSOR,
  currentVersionNumber: 9,
};
const X_OLDER: EpicListFileArtifactVersionsResponse = {
  versions: [version(7), version(6)],
  nextCursor: null,
  currentVersionNumber: 9,
};

function projection(file: TextFile): ArtifactProjection {
  return {
    id: file.artifactId,
    kind: "file",
    folderName: `${file.artifactId}.txt`,
    title: file.artifactId,
    parentId: null,
    artifactRoomId: null,
    createdAt: 0,
    updatedAt: 0,
    status: null,
    createdManually: false,
    object: { ...file.object, status: "published" },
  };
}

function tile(file: TextFile): EpicArtifactRef {
  return {
    id: file.artifactId,
    instanceId: `instance-${file.artifactId}`,
    type: "file",
    name: file.artifactId,
    hostId: HOST_ID,
  };
}

/** X's list answers at once; Y's never does. */
function startHost() {
  const requests: Array<{
    readonly artifactId: string;
    readonly before: string | undefined;
  }> = [];
  const unanswered =
    Promise.withResolvers<EpicListFileArtifactVersionsResponse>();
  mocks.client = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "epic.listFileArtifactVersions": (params) => {
        requests.push({
          artifactId: params.artifactId,
          before: params.before,
        });
        if (params.artifactId !== X.artifactId) return unanswered.promise;
        return params.before === undefined ? X_NEWEST : X_OLDER;
      },
      "epic.readArtifactObject": (params) => {
        const file = params.sha256 === X.object.sha256 ? X : Y;
        return {
          kind: "bytes",
          bytesBase64: btoa(file.text),
          offset: 0,
          totalBytes: file.text.length,
          mediaType: "text/plain",
        };
      },
    },
  }).client;
  return { requests };
}

beforeEach(() => {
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
  ]);
  mocks.artifacts = {
    allIds: [X.artifactId, Y.artifactId],
    byId: { [X.artifactId]: projection(X), [Y.artifactId]: projection(Y) },
  };
  useEpicCanvasStore.setState({
    tabsById: {
      [VIEW_TAB_ID]: { tabId: VIEW_TAB_ID, epicId: "epic-1", name: "Epic 1" },
    },
    canvasByTabId: {
      [VIEW_TAB_ID]: {
        root: {
          kind: "pane",
          id: "pane-A",
          tabInstanceIds: [tile(X).instanceId, tile(Y).instanceId],
          activeTabId: tile(X).instanceId,
          previewTabId: null,
          activationHistory: [tile(X).instanceId],
        },
        activePaneId: "pane-A",
        tilesByInstanceId: {
          [tile(X).instanceId]: tile(X),
          [tile(Y).instanceId]: tile(Y),
        },
        sizesByGroupId: {},
      },
    },
    activeTabId: VIEW_TAB_ID,
  });
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  mocks.artifacts = { byId: {}, allIds: [] };
  mocks.client = null;
});

describe("switching the phone view from one file's tile to another", () => {
  it("starts the next file's history at its newest page, with none of the last file's versions", async () => {
    const host = startHost();
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <TooltipProvider delayDuration={0}>
          <EpicViewTabContext.Provider value={VIEW_TAB_ID}>
            <MobileEpicTileView epicId="epic-1" tabId={VIEW_TAB_ID} />
          </EpicViewTabContext.Provider>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    const picker = () =>
      screen.getByRole("button", { name: /File version history/ });
    await screen.findByText(X.text);
    await user.click(picker());
    await user.click(
      await screen.findByRole("menuitem", { name: "Older versions" }),
    );
    await screen.findByRole("menuitemradio", { name: /Version 7/ });
    await user.keyboard("{Escape}");

    act(() => {
      useEpicCanvasStore
        .getState()
        .prepareSetActiveTileTabFocusTarget(
          VIEW_TAB_ID,
          "pane-A",
          tile(Y).instanceId,
        );
    });
    await screen.findByText(Y.text);
    await waitFor(() =>
      expect(
        host.requests.some((request) => request.artifactId === Y.artifactId),
      ).toBe(true),
    );
    await user.click(picker());
    await screen.findByRole("menuitem", { name: "Loading versions…" });

    expect(
      host.requests.find((request) => request.artifactId === Y.artifactId),
    ).toEqual({ artifactId: Y.artifactId, before: undefined });
    expect(
      screen.getAllByRole("menuitemradio").map((row) => row.textContent),
    ).toEqual(["Latest"]);
  });
});
