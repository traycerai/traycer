/** An open HTML tile in a task's view tab across a hold of the task's index. */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { use, useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EpicIndexContentRefs } from "@traycer/protocol/host/epic/index-subscribe";
import {
  confirmedHead,
  placed,
  resetSessionReads,
  sessionReads,
  sessionRequester,
} from "./index-lane-session-reads";
import { markerOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { createSavedRecords, savedArtifact } from "./saved-records";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { ObjectArtifactTile } from "@/components/epic-canvas/renderers/object-artifact-tile";
import { useArtifactTabAnswer } from "@/components/epic-canvas/canvas/use-artifact-tab-answer";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { HtmlArtifactLinkContext } from "@/components/html-artifact/html-artifact-link-context";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { useArtifactById } from "@/lib/epic-selectors";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { setTestEpicSessionHostClientResolver } from "@/lib/registries/test-support/epic-session-controller-test-support";
import type { SandboxArtifactLink } from "@/lib/sandbox/bridge-host";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";

const EPIC_ID = "epic-tile-held-frame";
const TAB_ID = "tab-tile-held-frame";
const PAGE_SHA = "a".repeat(64);
const PAGE_HEAD = confirmedHead({ "index.html": PAGE_SHA }, 1);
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
vi.mock("@/components/epic-canvas/renderers/file-artifact-viewer", () => ({
  FileArtifactViewer: () => <div data-testid="file-viewer" />,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: mocks.openTile }),
}));
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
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

/** What the tab of `node` is told of its artifact, as its tile group asks. */
function TabAnswer({ node }: { readonly node: EpicArtifactRef }): ReactNode {
  const answer = useArtifactTabAnswer(node, {
    isPendingCreate: false,
    bodyHeld: false,
    projectedArtifact: useArtifactById(node.id),
  });
  return <p role="note">{answer}</p>;
}

function tabAnswer(): string | null {
  return screen.getByRole("note").textContent;
}

describe("an open HTML tile of a task that opens on its saved records", () => {
  function renderTile(node: EpicArtifactRef, artifact: ArtifactProjection) {
    const saved = createSavedRecords(artifact);
    render(
      <rig.Wrapper>
        <WhenSessionOpen>
          <EpicViewTabContext value={TAB_ID}>
            <TabHostContext.Provider value="host-tile">
              <saved.OpensOnSavedRecords>
                <TabAnswer node={node} />
                <ObjectArtifactTile node={node} epicId={EPIC_ID} />
              </saved.OpensOnSavedRecords>
            </TabHostContext.Provider>
          </EpicViewTabContext>
        </WhenSessionOpen>
      </rig.Wrapper>,
    );
    return saved;
  }

  /** The tile on its saved page. Its index says nothing until `answer`. */
  async function openOnRecords(content: EpicIndexContentRefs | null) {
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
        content,
      ),
    ]);
    const saved = renderTile(
      NODE,
      savedArtifact("html", { "index.html": PAGE_SHA }),
    );
    const frame = await screen.findByTestId("sandbox-frame");
    rig.lane.mode = "queued";
    return { saved, frame };
  }

  async function attachUnanswered(content: EpicIndexContentRefs | null) {
    const opened = await openOnRecords(content);
    act(() => opened.saved.attachIndex());
    return opened;
  }

  async function answer(): Promise<void> {
    await act(async () => {
      rig.lane.mode = "sync";
      rig.lane.flush();
      await Promise.resolve();
    });
  }

  it("keeps one mounted frame until its index answers, and after it", async () => {
    const { frame } = await attachUnanswered(PAGE_HEAD);
    expect(screen.queryByTestId("sandbox-frame")).toBe(frame);
    expect(tabAnswer()).toBe("present");

    await answer();
    await waitFor(() => {
      clickPageLink();
      expect(rig.questions.requests("resolvePaths").length).toBeGreaterThan(0);
    });

    expect(screen.queryByTestId("sandbox-frame")).toBe(frame);
    expect(mocks.frameMounts).toBe(1);
  });

  it("keeps the saved page while its index has the artifact without its content", async () => {
    const { frame } = await attachUnanswered(null);

    await answer();
    await waitFor(() => {
      const session =
        getEpicSessionController().readArtifactIndexSession(EPIC_ID);
      expect(session && readArtifactPin(session, "page", "content").state).toBe(
        "live",
      );
    });

    expect(screen.queryByTestId("sandbox-frame")).toBe(frame);
    expect(mocks.frameMounts).toBe(1);
  });

  it("says the artifact is unavailable once its index says it was deleted", async () => {
    await attachUnanswered(PAGE_HEAD);
    act(() => rig.lane.remove([markerOf("page")]));

    await answer();

    expect(await screen.findByText("Artifact unavailable.")).toBeTruthy();
    expect(screen.queryByTestId("sandbox-frame")).toBeNull();
    expect(tabAnswer()).toBe("deleted");
  });

  it("keeps the tab while it is not known how the task is read, and until the index answers", async () => {
    const { saved, frame } = await openOnRecords(PAGE_HEAD);
    act(() => saved.withholdMode());
    expect(tabAnswer()).toBe("present");

    act(() => saved.attachIndex());

    expect(tabAnswer()).toBe("present");
    expect(screen.queryByTestId("sandbox-frame")).toBe(frame);
  });

  it("keeps a file on show while it is not known how the task is read", async () => {
    const saved = renderTile(
      { ...NODE, type: "file", name: "notes.pdf" },
      {
        ...savedArtifact("html", {}),
        kind: "file",
        title: "notes.pdf",
        head: undefined,
        object: {
          sha256: PAGE_SHA,
          byteLength: 1,
          mediaType: "application/pdf",
          status: "published",
        },
      },
    );
    const viewer = await screen.findByTestId("file-viewer");

    act(() => saved.withholdMode());

    expect(tabAnswer()).toBe("present");
    expect(screen.queryByTestId("file-viewer")).toBe(viewer);
  });

  it("does not keep the tab of an artifact the records lost before the index attached", async () => {
    const { saved } = await openOnRecords(PAGE_HEAD);
    act(() => saved.removeRecord());

    act(() => saved.attachIndex());

    expect(tabAnswer()).toBe("pending");
  });

  it("drops the saved page once access to the task is lost", async () => {
    const { saved, frame } = await attachUnanswered(PAGE_HEAD);
    expect(screen.queryByTestId("sandbox-frame")).toBe(frame);

    act(() => saved.loseAccess());

    expect(screen.queryByTestId("sandbox-frame")).toBeNull();
  });
});
