/**
 * A read asked of an HTML tile's source while the task's index is held: it
 * waits for the artifact's confirmed answer, and ends without reaching the
 * host if access is lost, its signal aborts or the tile goes away first.
 *
 * These drive the tile's source directly, with the sandbox frame mocked: they
 * do not exercise the artifact server in a real browser frame.
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  confirmedHead,
  placed,
  resetSessionReads,
  sessionReads,
  sessionRequester,
} from "@/components/epic-canvas/renderers/__tests__/index-lane-session-reads";
import { ObjectArtifactTile } from "@/components/epic-canvas/renderers/object-artifact-tile";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { setTestEpicSessionHostClientResolver } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import type { ArtifactsSlice } from "@/stores/epics/open-epic/types";

const EPIC_ID = "epic-held-read";
const TAB_ID = "tab-held-read";
const PAGE_SHA = "a".repeat(64);
const NO_ARTIFACTS: ArtifactsSlice = { byId: {}, allIds: [] };
const NO_VERSIONS = {
  versions: [],
  nextCursor: null,
  currentVersionNumber: null,
};

const mocks = vi.hoisted(() => ({
  openTile: vi.fn(() => null),
  sessionClient: null as HostClient<
    import("@/lib/host").HostRpcRegistry
  > | null,
  tabHostReads: [] as unknown[],
  frameSource: null as
    | import("@/components/sandbox/sandbox-frame").SandboxSource
    | null,
}));

vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: (props: {
    readonly source: import("@/components/sandbox/sandbox-frame").SandboxSource;
  }) => {
    mocks.frameSource = props.source;
    return <div data-testid="sandbox-frame" />;
  },
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: mocks.openTile }),
}));
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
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
    requestWithSignal: (...args: unknown[]) => {
      mocks.tabHostReads.push(args);
      return Promise.resolve({ kind: "unavailable", reason: "missing" });
    },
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

function tree(tile: boolean) {
  return (
    <rig.Wrapper>
      <WhenSessionOpen>
        <span data-testid="session-open" />
        {tile ? (
          <EpicViewTabContext value={TAB_ID}>
            <TabHostContext.Provider value="host-tile">
              <ObjectArtifactTile node={NODE} epicId={EPIC_ID} />
            </TabHostContext.Provider>
          </EpicViewTabContext>
        ) : null}
      </WhenSessionOpen>
    </rig.Wrapper>
  );
}

interface Asked {
  /** `null` while the request is pending. */
  readonly outcome: () => string | null;
}

/** Asks the drawn frame's source for the page, as the artifact server does. */
function askForPage(source: SandboxSource, signal: AbortSignal): Asked {
  if (source.kind !== "artifact") throw new Error(`source ${source.kind}`);
  let outcome: string | null = null;
  void source.readSpan(PAGE_SHA, 0, 1, signal).then(
    (result) => {
      outcome = "bytes" in result ? "bytes" : "unavailable";
    },
    () => {
      outcome = "rejected";
    },
  );
  return { outcome: () => outcome };
}

/** Lets whatever the last step queued run. */
async function settle(): Promise<void> {
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

function reads(): number {
  return sessionReads.length + mocks.tabHostReads.length;
}

/** A standing task with a page that the tile can ask for. */
async function openTaskWithPage() {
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
  const view = render(tree(false));
  await screen.findByTestId("session-open");
  await waitFor(() =>
    expect(
      getEpicSessionController().readArtifactIndexSession(EPIC_ID),
    ).not.toBeNull(),
  );
  return view;
}

function holdIndex(): void {
  act(() => rig.lane.setIndexConfirmed(false));
  expect(
    getEpicSessionController().readArtifactIndexSession(EPIC_ID),
  ).toBeNull();
}

/** Ask through the same frame the viewer drew before the hold. */
async function drawTileBeforeHold() {
  const view = await openTaskWithPage();
  view.rerender(tree(true));
  await screen.findByTestId("sandbox-frame");
  holdIndex();
  expect(screen.getByTestId("sandbox-frame")).toBeTruthy();
  const source = mocks.frameSource;
  if (source === null) throw new Error("no frame source");
  return { view, source };
}

beforeEach(() => {
  resetSessionReads();
  mocks.tabHostReads = [];
  mocks.frameSource = null;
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

it("keeps a fresh viewer quiet until the task's index stands", async () => {
  const view = await openTaskWithPage();
  holdIndex();
  const beforeHold = rig.lane.session.sentFrames.length;

  view.rerender(tree(true));
  await settle();

  expect(screen.queryByTestId("sandbox-frame")).toBeNull();
  expect(rig.lane.session.sentFrames.slice(beforeHold)).toEqual([]);

  act(() => rig.lane.setIndexConfirmed(true));

  await screen.findByTestId("sandbox-frame");
  const pins = rig.lane.session
    .sentOfKind("pin")
    .flatMap((frame) => frame.pins);
  expect(pins).toEqual([{ artifactId: "page", grade: "content" }]);
});

describe("a page read asked for while the task's index is held", () => {
  it("waits, then answers that request with one host read", async () => {
    const { source } = await drawTileBeforeHold();
    const asked = askForPage(source, new AbortController().signal);
    await settle();
    expect(asked.outcome()).toBeNull();
    expect(reads()).toBe(0);

    act(() => rig.lane.setIndexConfirmed(true));

    await waitFor(() => expect(asked.outcome()).toBe("bytes"));
    await settle();
    expect(reads()).toBe(1);
  });

  it("ends unavailable without a host read once access is lost", async () => {
    const { source } = await drawTileBeforeHold();
    const asked = askForPage(source, new AbortController().signal);
    await settle();
    expect(asked.outcome()).toBeNull();
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("the task is not open");

    act(() => handle.store.setState({ accessLost: true }));

    await waitFor(() => expect(asked.outcome()).toBe("unavailable"));
    act(() => rig.lane.setIndexConfirmed(true));
    await settle();
    expect(reads()).toBe(0);
  });

  it.each(["its signal aborts", "the tile goes away"])(
    "makes no host read once %s",
    async (end) => {
      const { view, source } = await drawTileBeforeHold();
      const abort = new AbortController();
      const asked = askForPage(source, abort.signal);
      await settle();
      expect(asked.outcome()).toBeNull();

      if (end === "its signal aborts") act(() => abort.abort());
      else view.rerender(tree(false));
      await settle();
      act(() => rig.lane.setIndexConfirmed(true));

      await waitFor(() => expect(asked.outcome()).not.toBeNull());
      expect(asked.outcome()).not.toBe("bytes");
      await settle();
      expect(reads()).toBe(0);
    },
  );
});
