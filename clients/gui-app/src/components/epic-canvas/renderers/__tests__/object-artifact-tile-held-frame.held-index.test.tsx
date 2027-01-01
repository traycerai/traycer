/** An open HTML tile in a task's view tab across a hold of the task's index. */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { use, useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  confirmedHead,
  placed,
  resetSessionReads,
  sessionReads,
  sessionRequester,
} from "./index-lane-session-reads";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { ObjectArtifactTile } from "@/components/epic-canvas/renderers/object-artifact-tile";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { HtmlArtifactLinkContext } from "@/components/html-artifact/html-artifact-link-context";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { setTestEpicSessionHostClientResolver } from "@/lib/registries/test-support/epic-session-controller-test-support";
import type { SandboxArtifactLink } from "@/lib/sandbox/bridge-host";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import type { ArtifactsSlice } from "@/stores/epics/open-epic/types";

const EPIC_ID = "epic-tile-held-frame";
const TAB_ID = "tab-tile-held-frame";
const PAGE_SHA = "a".repeat(64);
const NO_ARTIFACTS: ArtifactsSlice = { byId: {}, allIds: [] };
const NO_VERSIONS = {
  versions: [],
  nextCursor: null,
  currentVersionNumber: null,
};

const mocks = vi.hoisted(() => ({
  frameMounts: 0,
  openPageLink: null as
    | ((link: SandboxArtifactLink, documentSignal: AbortSignal) => void)
    | null,
  openTile: vi.fn(() => null),
  sessionClient: null as HostClient<
    import("@/lib/host").HostRpcRegistry
  > | null,
}));

vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: () => {
    mocks.openPageLink = use(HtmlArtifactLinkContext);
    useEffect(() => {
      mocks.frameMounts += 1;
    }, []);
    return <div data-testid="sandbox-frame" />;
  },
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: mocks.openTile }),
}));
vi.mock("@/lib/epic-selectors", () => ({
  useArtifactById: () => null,
  useEpicArtifactBodyLease: () => undefined,
  useEpicCommentRoomAvailability: () => ({ kind: "checking" as const }),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => true,
}));
vi.mock("@/hooks/host/use-host-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/host/use-host-query")>()),
  useHostQuery: () => ({
    data: NO_VERSIONS,
    isPending: false,
    isError: false,
    isFetching: false,
    refetch: () => undefined,
  }),
}));
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => true,
}));
vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => [],
}));
vi.mock("@/components/comments/anchored-draft-popover", () => ({
  AnchoredDraftPopover: () => null,
}));
vi.mock("@/components/html-artifact/html-artifact-download-button", () => ({
  HtmlArtifactDownloadMenuItem: () => null,
}));
vi.mock("@/hooks/use-epic-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-epic-store")>()),
  useEpicStore: <T,>(
    selector: (state: { artifacts: ArtifactsSlice }) => T,
  ): T => selector({ artifacts: NO_ARTIFACTS }),
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({
    requestWithSignal: () =>
      Promise.resolve({ kind: "unavailable", reason: "missing" }),
  }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mocks.sessionClient,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", async () => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return {
    useEffectiveHostId: () => mockLocalHostEntry.hostId,
    useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
  };
});

const NODE: EpicArtifactRef = {
  id: "page",
  instanceId: "instance-page",
  type: "html",
  name: "Report",
  hostId: "host-tile",
};

let rig: IndexLaneRig;

function WhenSessionOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

function clickPageLink(): void {
  const open = mocks.openPageLink;
  if (open === null) return;
  act(() =>
    open(
      {
        href: "../sibling/index.html",
        pagePath: "report/index.html",
        pageUrl: "traycer-artifact://artifact-page--m1/report/index.html",
      },
      new AbortController().signal,
    ),
  );
}

beforeEach(() => {
  mocks.frameMounts = 0;
  mocks.openPageLink = null;
  mocks.openTile.mockClear();
  resetSessionReads();
  rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
  mocks.sessionClient = sessionRequester(
    rig.questions.hostClient,
    sessionReads,
  );
  setTestEpicSessionHostClientResolver(() => mocks.sessionClient);
});

afterEach(() => {
  cleanup();
  disposeIndexLaneRig();
  mocks.sessionClient = null;
});

describe("an open HTML tile across a hold of the task's index", () => {
  it("keeps one mounted frame, and opens no page link during the hold", async () => {
    rig.lane.upsert([
      placed(
        {
          id: "page",
          kind: "html",
          folderName: "report",
          layout: "folder",
          relativePath: null,
          parentId: null,
        },
        confirmedHead({ "index.html": PAGE_SHA }, 1),
      ),
    ]);
    rig.questions.answer("resolvePaths", (request) => ({
      kind: "answer",
      paths: request.paths.map((path) => ({
        path,
        resolved: {
          result: "artifact",
          artifactId: "sibling",
          artifactKind: "html",
          title: "Sibling",
          naming: "confirmed",
          object: { coverage: "unavailable" },
        },
      })),
    }));
    render(
      <rig.Wrapper>
        <WhenSessionOpen>
          <EpicViewTabContext value={TAB_ID}>
            <TabHostContext.Provider value="host-tile">
              <ObjectArtifactTile node={NODE} epicId={EPIC_ID} />
            </TabHostContext.Provider>
          </EpicViewTabContext>
        </WhenSessionOpen>
      </rig.Wrapper>,
    );
    const frame = await screen.findByTestId("sandbox-frame");
    clickPageLink();
    await waitFor(() => expect(mocks.openTile).toHaveBeenCalledTimes(1));
    expect(mocks.frameMounts).toBe(1);

    act(() => rig.lane.setIndexConfirmed(false));
    expect(
      getEpicSessionController().readArtifactIndexSession(EPIC_ID),
    ).toBeNull();

    expect(screen.queryByTestId("sandbox-frame")).toBe(frame);
    expect(mocks.frameMounts).toBe(1);
    clickPageLink();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(mocks.openTile).toHaveBeenCalledTimes(1);

    act(() => rig.lane.setIndexConfirmed(true));

    expect(screen.queryByTestId("sandbox-frame")).toBe(frame);
    expect(mocks.frameMounts).toBe(1);
  });
});
