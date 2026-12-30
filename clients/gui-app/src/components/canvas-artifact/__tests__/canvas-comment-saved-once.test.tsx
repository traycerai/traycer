// A canvas comment whose page is told of as it is being saved: the REAL provider
// over the REAL popover and `useArtboardEdit`, one real `HostClient` and a host
// that records what it saves. Traycer cloud shows the app a page with an
// element's new id before it answers, so the page changes under the comment.
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useContext, useLayoutEffect, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type MockInstance,
} from "vitest";
import { createStore } from "zustand/vanilla";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { epicEditArtboardV10 } from "@traycer/protocol/host/epic/artboard-edit";
import { epicCreateCommentThreadV12 } from "@traycer/protocol/host/epic/contracts";
import {
  composerEditorAt,
  typeIntoEditor,
} from "@/components/comments/__tests__/comment-submit-test-support";
import {
  createPageCloud,
  newCloudPage,
  type PageCloud,
} from "@/components/comments/__tests__/page-cloud-test-support";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";
import type { HostRpcRegistry } from "@/lib/host";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type {
  CanvasElement,
  CanvasElementPlace,
} from "@/lib/sandbox/canvas-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { useCanvasSelectionStore } from "../canvas-selection-store";
import { CanvasSelectionProvider } from "../canvas-selection-provider";
import type { CanvasFrameEvents } from "../canvas-frame";
import { CanvasFrameEventsContext } from "../canvas-surface-context";
import {
  BOARD_PATH,
  canvasCommentView,
  canvasElement,
  disposeBridges,
  placeInView,
  realBridge,
} from "./canvas-edit-test-support";

const EPIC_ID = "epic-1";
const ARTIFACT_ID = "canvas-1";

const mocks = vi.hoisted(() => ({
  taskClient: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => mocks.taskClient,
}));
vi.mock("@/providers/use-open-epic-handle", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/providers/use-open-epic-handle")
  >()),
  useOpenEpicHandle: () => ({
    store: createStore(() => ({ epicId: EPIC_ID, chats: {} })),
  }),
}));
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => true,
}));
vi.mock("@/components/ui/agent-spinning-dots", () => ({
  AgentSpinningDots: () => null,
}));
// Sending to a bot is another test's subject, and needs the app's host runtime.
vi.mock("@/components/comments/anchored-draft-send-to-chat", () => ({
  AnchoredDraftSendToChatSlot: () => null,
}));

/** The page as Traycer cloud stores it. */
const stored = newCloudPage();
/** Told as the stored page takes a new id, before the answer. */
let written: () => void = () => undefined;

function cloudHost(): PageCloud {
  const cloud = createPageCloud(stored, () => written());
  onTestFinished(() => cloud.host.dispose());
  mocks.taskClient = cloud.host.requester;
  return cloud;
}

function element(marker: number): CanvasElement {
  return canvasElement({
    marker,
    tid: null,
    selector: `p:nth-of-type(${String(marker)})`,
    box: { x: 10, y: 10 * marker, width: 100, height: 20 },
  });
}

interface LoadedPage {
  readonly bridge: SandboxBridgeHost;
  readonly elementPlace: MockInstance<SandboxBridgeHost["elementPlace"]>;
}

/** A real bridge whose page answers what these cases ask of it. */
function page(picked: CanvasElement): LoadedPage {
  const bridge = realBridge();
  vi.spyOn(bridge, "hitTest").mockResolvedValue(picked);
  vi.spyOn(bridge, "describeElement").mockResolvedValue(null);
  vi.spyOn(bridge, "clearTextSelection").mockResolvedValue(true);
  vi.spyOn(bridge, "stampTid").mockResolvedValue(false);
  vi.spyOn(bridge, "status", "get").mockReturnValue("ready");
  const elementPlace = vi
    .spyOn(bridge, "elementPlace")
    .mockResolvedValue(placeInView(picked.box));
  return { bridge, elementPlace };
}

/**
 * A press marks the comment as being saved twice: for a save behind a closed
 * box, which a cloud task declines, and then for the one it makes.
 */
const awaited: { run: (() => void) | null; marks: number } = {
  run: null,
  marks: 0,
};

/** Runs `run` once, in the render that first tells of the next press's save. */
function asSavingStarts(run: () => void): void {
  Object.assign(awaited, { run, marks: 0 });
}

/**
 * A layout effect of that render runs before the render's own effects, as the
 * report of a page that mounts in it does.
 */
function SavingStarts(): null {
  const isSaving = useAnchoredDraftStore(
    ({ byEpicId }) => byEpicId[EPIC_ID]?.submitting === true,
  );
  useLayoutEffect(() => {
    if (!isSaving) return;
    awaited.marks += 1;
    if (awaited.marks !== 2) return;
    awaited.run?.();
  }, [isSaving]);
  return null;
}

/** A view in comment mode, with a comment half written on `picked`. */
async function writingOnElement(
  artifactType: "canvas" | "html",
  picked: CanvasElement,
) {
  let captured: CanvasFrameEvents | null = null;
  const first = page(picked);
  /** The frame has loaded its page again when this moves. */
  const frame = { loads: 0 };
  vi.spyOn(first.bridge, "servedDocumentGeneration").mockImplementation(
    () => frame.loads,
  );

  function View(): ReactNode {
    const events = useContext(CanvasFrameEventsContext);
    useLayoutEffect(() => {
      captured = events;
    }, [events]);
    return events?.renderCommentDraft?.(null) ?? null;
  }
  const parentEvents: CanvasFrameEvents = {
    onBridge: () => undefined,
    onStatus: () => undefined,
    onEditPointer: () => undefined,
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <PaneSurfaceActivityContext value={{ visible: true, focused: true }}>
      <QueryClientProvider client={queryClient}>
        <CanvasFrameEventsContext value={parentEvents}>
          <CanvasSelectionProvider
            epicId={EPIC_ID}
            artifactId={ARTIFACT_ID}
            artifactTitle="Canvas"
            artifactType={artifactType}
            hostId="host-1"
            viewTabId="tab-1"
            draftOwner={ARTIFACT_ID}
          >
            <View />
            <SavingStarts />
          </CanvasSelectionProvider>
        </CanvasFrameEventsContext>
      </QueryClientProvider>
    </PaneSurfaceActivityContext>,
  );
  const events = (): CanvasFrameEvents => {
    if (captured === null) throw new Error("provider events not captured");
    return captured;
  };
  const iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  onTestFinished(() => iframe.remove());
  act(() => {
    events().onBridge(BOARD_PATH, first.bridge);
    events().onServedSource?.(BOARD_PATH, stored.sha256);
    events().onFrame?.(BOARD_PATH, iframe);
    events().onCanvasView?.(
      canvasCommentView(true, () => undefined, [BOARD_PATH]),
    );
  });
  /** The press on the board that picks what its page has under the pointer. */
  const pick = () =>
    act(async () => {
      events().onEditPointer(BOARD_PATH, { x: 5, y: 5 });
      await Promise.resolve();
    });
  await pick();
  await waitFor(() => expect(screen.getByRole("dialog")).toBeDefined());
  typeIntoEditor(composerEditorAt(0), "Needs attention");

  return {
    events,
    frame,
    loaded: first,
    pick,
    /** The page as the cloud now stores it, loaded in place of the old one. */
    reportPage: (next: CanvasElement) => {
      const loaded = page(next);
      vi.spyOn(loaded.bridge, "servedDocumentGeneration").mockReturnValue(1);
      events().onBridge(BOARD_PATH, loaded.bridge);
      events().onServedSource?.(BOARD_PATH, stored.sha256);
      return loaded;
    },
  };
}

const draft = () => useAnchoredDraftStore.getState().byEpicId[EPIC_ID];
const box = () => screen.getByRole("dialog", { name: "New comment" });
const pressComment = () =>
  fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
const pressSettled = () =>
  waitFor(() => expect(draft()?.submitting).toBe(false));

beforeEach(() => {
  Object.assign(stored, newCloudPage());
  written = () => undefined;
  Object.assign(awaited, { run: null, marks: 0 });
  // The box says what became of its element once it has a place to stand in,
  // which takes sizes.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 800, 600),
  );
  mountTestSelectionAuthority({ hosts: [], readyComputers: [], pool: "ready" });
  recordNegotiatedHostManifest(POOL_HOST_ID, {
    "epic.createCommentThread": epicCreateCommentThreadV12.schemaVersion,
    "epic.editArtboard": epicEditArtboardV10.schemaVersion,
  });
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "viewer", userName: "Viewer", email: "viewer@example.test" },
      { userId: "viewer", username: "viewer" },
      [],
    );
});

afterEach(() => {
  cleanup();
  disposeBridges();
  vi.restoreAllMocks();
  resetNegotiatedManifests();
  useAnchoredDraftStore.setState({ byEpicId: {} });
  useCanvasSelectionStore.getState().clear();
  useAuthStore.setState({ status: "signed-out" });
  mocks.taskClient = null;
});

describe("a canvas comment whose page is told of as it is saved", () => {
  it("is asked about at a pick elsewhere once its reply is lost, and saved once", async () => {
    const { host, saved } = cloudHost();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const view = await writingOnElement("canvas", element(1));
    // The first press writes the id; the page loads again before the answer,
    // and finding the id there loses its answer: no thread yet.
    written = () => {
      view.frame.loads += 1;
    };
    host.fates.push("answered", "dropped-ambiguous");
    pressComment();
    await screen.findByRole("alert");
    await pressSettled();
    expect(saved).toEqual([]);

    // The second press: the new page is told of as the saving starts, the
    // thread is made, and its reply is lost.
    let reported = 0;
    asSavingStarts(() => {
      reported += 1;
      view.reportPage(element(2));
    });
    host.fates.push("answered", "dropped-ambiguous");
    pressComment();
    await waitFor(() => expect(saved).toHaveLength(1));
    await pressSettled();
    expect(reported).toBe(1);

    await view.pick();
    pressComment();
    await waitFor(() => expect(draft()).toBeUndefined());

    expect({ asked: confirm.mock.calls.length, saved }).toEqual({
      asked: 1,
      saved: ["written-1"],
    });
  });

  it("says nothing once its reply is lost and the written page is shown, and asks that page for the element's id", async () => {
    const { host, saved } = cloudHost();
    const view = await writingOnElement("canvas", element(1));
    host.fates.push("answered", "dropped-ambiguous");
    pressComment();
    await waitFor(() => expect(saved).toHaveLength(1));
    await pressSettled();

    const shown: LoadedPage[] = [];
    act(() => {
      shown.push(view.reportPage(element(2)));
    });
    const asked = () => shown[0].elementPlace.mock.calls;

    await waitFor(() =>
      expect(asked().at(-1)).toEqual([
        { tid: "written-1" },
        { watchesSight: true },
      ]),
    );
    expect(box().dataset.subject).toBeUndefined();
  });

  // The page was changed by someone else: the server refuses the save, and only
  // then does the line say so.
  it("says nothing of a page that is told of as it starts being saved, until the save ends", async () => {
    cloudHost();
    const view = await writingOnElement("canvas", element(1));
    stored.sha256 = "f".repeat(64);
    const said: (string | undefined)[] = [];
    asSavingStarts(() => {
      view.reportPage(element(2));
      said.push(box().dataset.subject);
    });

    pressComment();
    await screen.findByRole("alert");
    await pressSettled();

    expect(said).toHaveLength(1);
    expect(said).not.toContain("page-changed");
    await waitFor(() => expect(box().dataset.subject).toBe("page-changed"));
  });
});

/**
 * Someone else writes the page anew: `picked` stands in it, and the page says
 * `place` of the element commented on.
 */
async function rewritePage(
  reportPage: (next: CanvasElement) => LoadedPage,
  picked: CanvasElement,
  place: CanvasElementPlace,
): Promise<void> {
  stored.sha256 = "f".repeat(64);
  stored.ids.clear();
  await act(async () => {
    reportPage(picked).elementPlace.mockResolvedValue(place);
    // The page is asked again as the window changes size.
    window.dispatchEvent(new Event("resize"));
    await Promise.resolve();
  });
}

describe("a pick on a page that someone else has written anew", () => {
  // The host saved the comment and the answer was lost. Saved again on what now
  // stands at that place, it would be there twice.
  it.each([
    {
      id: "kept the written id",
      place: placeInView(element(1).box),
      fact: undefined,
    },
    { id: "lost the written id", place: "not-there" as const, fact: "page" },
  ])(
    "asks about another element at its place after a lost answer, and saves once, the page having $id",
    async ({ place, fact }) => {
      const { host, saved } = cloudHost();
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      const view = await writingOnElement("canvas", element(1));
      host.fates.push("answered", "dropped-ambiguous");
      pressComment();
      await waitFor(() => expect(saved).toHaveLength(1));
      await pressSettled();
      const key = draft()?.submissions?.[0].writeKey;
      await rewritePage(
        view.reportPage,
        { ...element(1), selector: "p.another" },
        place,
      );
      expect(draft()?.elementLost).toBe(fact);

      await view.pick();

      await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
      expect(draft()?.submissions?.[0].writeKey).toBe(key);
      expect(composerEditorAt(0).getText()).toBe("Needs attention");
      pressComment();
      await waitFor(() => expect(draft()).toBeUndefined());
      expect(saved).toEqual(["written-1"]);
    },
  );

  it("keeps its words with no question at a pick of its element, known by its own id, moved there", async () => {
    cloudHost();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const view = await writingOnElement("canvas", {
      ...element(1),
      tid: "own",
    });
    const moved = { ...element(3), tid: "own" };
    await rewritePage(view.reportPage, moved, placeInView(moved.box));

    await view.pick();

    await waitFor(() =>
      expect(draft()?.selection?.servedSha256).toBe("f".repeat(64)),
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(draft()?.selection?.element.marker).toBe(3);
    expect(composerEditorAt(0).getText()).toBe("Needs attention");
  });
});

describe("an answer from a frame that has begun its next document", () => {
  // One frame shows every page of an html artifact, and can hold the next one
  // while the last is still on the registry. A board has a frame to itself.
  it.each([
    { artifactType: "html", line: "says nothing", subject: undefined },
    { artifactType: "canvas", line: "says not found", subject: "not-found" },
  ] as const)(
    "$line when it is that the commented element is not there ($artifactType)",
    async ({ artifactType, subject }) => {
      const view = await writingOnElement(artifactType, element(1));
      const { elementPlace } = view.loaded;
      expect(elementPlace).toHaveBeenCalled();
      expect(box().dataset.subject).toBeUndefined();
      view.frame.loads += 1;
      elementPlace.mockClear().mockResolvedValue("not-there");

      // The page is asked again as the window changes size.
      await act(async () => {
        window.dispatchEvent(new Event("resize"));
        await Promise.resolve();
      });

      expect(elementPlace).toHaveBeenCalled();
      expect(box().dataset.subject).toBe(subject);
    },
  );
});

// The page watches the sight of the element the line asks after until it is told
// to stop, and goes on from its last answer when asked again.
describe("the page a comment's line asks", () => {
  /** An element with an id of its own, which every page of it can be asked by. */
  const kept = () => canvasElement({ tid: "kept", box: element(1).box });

  async function writing(picked: CanvasElement) {
    cloudHost();
    const view = await writingOnElement("canvas", picked);
    const stop = vi.spyOn(view.loaded.bridge, "stopWatchingSight");
    return { view, stop };
  }

  it("is told to stop as the comment is cancelled", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const { stop } = await writing(kept());

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(draft()).toBeUndefined());
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("is told to stop once the line says its page changed", async () => {
    const { view, stop } = await writing(element(1));

    act(() => {
      view.events().onServedSource?.(BOARD_PATH, "f".repeat(64));
    });

    await waitFor(() => expect(box().dataset.subject).toBe("page-changed"));
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("is told to stop as the view shows another page document in its place", async () => {
    const { view, stop } = await writing(kept());

    act(() => {
      view.reportPage(kept());
    });

    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("goes on watching as the comment starts being saved", async () => {
    const { view, stop } = await writing(kept());
    const asked = view.loaded.elementPlace.mock.calls.length;
    let asSaving = { stops: -1, asks: -1 };
    asSavingStarts(() => {
      asSaving = {
        stops: stop.mock.calls.length,
        asks: view.loaded.elementPlace.mock.calls.length,
      };
    });

    pressComment();
    await waitFor(() => expect(draft()).toBeUndefined());

    expect(asSaving.stops).toBe(0);
    expect(asSaving.asks).toBeGreaterThan(asked);
  });

  it("goes on watching as its board goes off show and back", async () => {
    const { view, stop } = await writing(kept());
    const asks = () => view.loaded.elementPlace.mock.calls.length;
    const onShow = canvasCommentView(true, () => undefined, [BOARD_PATH]);
    const before = asks();

    act(() => {
      view.events().onCanvasView?.({
        ...onShow,
        play: true,
        playedBoard: "boards/other.html",
      });
    });
    const offShow = asks();
    act(() => {
      view.events().onCanvasView?.(onShow);
    });

    expect(offShow).toBeGreaterThan(before);
    expect(asks()).toBeGreaterThan(offShow);
    expect(stop).not.toHaveBeenCalled();
  });
});
