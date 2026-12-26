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
import {
  epicEditArtboardV10,
  type EpicEditArtboardRequest,
} from "@traycer/protocol/host/epic/artboard-edit";
import { epicCreateCommentThreadV12 } from "@traycer/protocol/host/epic/contracts";
import type { CreateCommentThreadRequest } from "@traycer/protocol/host/epic/unary-schemas";
import {
  composerEditorAt,
  typeIntoEditor,
} from "@/components/comments/__tests__/comment-submit-test-support";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";
import type { HostRpcRegistry } from "@/lib/host";
import { createKeyedLostAnswerHost } from "@/lib/host/test-support/keyed-lost-answer-host";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type { CanvasElement } from "@/lib/sandbox/canvas-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { useCanvasSelectionStore } from "../canvas-selection-store";
import { CanvasSelectionProvider } from "../canvas-selection-provider";
import type { CanvasFrameEvents } from "../canvas-frame";
import { CanvasFrameEventsContext } from "../canvas-surface-context";
import {
  BOARD_PATH,
  disposeBridges,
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

/** The page as Traycer cloud stores it, and the threads made on it. */
const cloud = {
  sha256: "0".repeat(64),
  ids: new Set<string>(),
  writes: 0,
  /** The element each thread was made on. */
  saved: [] as (string | null)[],
  /** Told as the page takes a new id, before the answer. */
  wrote: (): void => undefined,
};

function cloudHost() {
  const host = createKeyedLostAnswerHost("pool", (keyed) => ({
    "epic.listCollaborators": () => ({
      collaborators: [],
      collaboratorsAvailable: true,
    }),
    "epic.editArtboard": keyed(
      "epic.editArtboard",
      ({ locator, servedSha256 }: EpicEditArtboardRequest) => {
        const answer = (tid: string) => ({
          ok: true as const,
          tid,
          sha256After: cloud.sha256,
          splices: [],
        });
        const refusal = (reason: string) => ({
          ok: false as const,
          reason,
          detail: "The artboard changed. Select the element again and retry.",
        });
        if (locator.kind === "tid")
          return cloud.ids.has(locator.tid)
            ? answer(locator.tid)
            : refusal("not-found");
        if (servedSha256 !== cloud.sha256) return refusal("stale");
        cloud.writes += 1;
        const tid = `written-${String(cloud.writes)}`;
        cloud.ids.add(tid);
        cloud.sha256 = String(cloud.writes).repeat(64);
        cloud.wrote();
        return answer(tid);
      },
    ),
    "epic.createCommentThread": keyed(
      "epic.createCommentThread",
      ({ anchor }: CreateCommentThreadRequest) => {
        cloud.saved.push(anchor?.kind === "element" ? anchor.elementId : null);
        return {
          threadId: `thread-${String(cloud.saved.length)}`,
          commentId: "comment-1",
        };
      },
    ),
  }));
  onTestFinished(() => host.dispose());
  mocks.taskClient = host.requester;
  return host;
}

function element(marker: number): CanvasElement {
  return {
    marker,
    tid: null,
    tagName: "p",
    selector: `p:nth-of-type(${String(marker)})`,
    elementId: null,
    classNames: [],
    textPreview: "",
    ariaRole: null,
    accessibleName: null,
    box: { x: 10, y: 10 * marker, width: 100, height: 20 },
    computedStyles: [],
    generated: false,
  };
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
    .mockResolvedValue(picked.box);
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

/** A canvas view in comment mode, with a comment half written on `picked`. */
async function writingOnElement(picked: CanvasElement) {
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
            artifactType="canvas"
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
    events().onServedSource?.(BOARD_PATH, cloud.sha256);
    events().onFrame?.(BOARD_PATH, iframe);
    events().onCanvasView?.({
      tool: "comment",
      play: false,
      playedBoard: null,
      commenting: true,
      setCommenting: () => undefined,
      order: [BOARD_PATH],
      drawn: { pages: [""], boards: [] },
      sourceForBoard: () => null,
      revealBoard: () => true,
      notePages: new Map(),
      placedNotesOn: () => new Map(),
      revealCanvasPin: () => true,
      clearNodeSelection: () => undefined,
    });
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
    frame,
    pick,
    /** The page as the cloud now stores it, loaded in place of the old one. */
    reportPage: (next: CanvasElement) => {
      const loaded = page(next);
      vi.spyOn(loaded.bridge, "servedDocumentGeneration").mockReturnValue(1);
      events().onBridge(BOARD_PATH, loaded.bridge);
      events().onServedSource?.(BOARD_PATH, cloud.sha256);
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
  Object.assign(cloud, {
    sha256: "0".repeat(64),
    ids: new Set(),
    writes: 0,
    saved: [],
    wrote: () => undefined,
  });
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
    const host = cloudHost();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const view = await writingOnElement(element(1));
    // The first press writes the id; the page loads again before the answer,
    // and finding the id there loses its answer: no thread yet.
    cloud.wrote = () => {
      view.frame.loads += 1;
    };
    host.fates.push("answered", "dropped-ambiguous");
    pressComment();
    await screen.findByRole("alert");
    await pressSettled();
    expect(cloud.saved).toEqual([]);

    // The second press: the new page is told of as the saving starts, the
    // thread is made, and its reply is lost.
    let reported = 0;
    asSavingStarts(() => {
      reported += 1;
      view.reportPage(element(2));
    });
    host.fates.push("answered", "dropped-ambiguous");
    pressComment();
    await waitFor(() => expect(cloud.saved).toHaveLength(1));
    await pressSettled();
    expect(reported).toBe(1);

    await view.pick();
    pressComment();
    await waitFor(() => expect(draft()).toBeUndefined());

    expect({ asked: confirm.mock.calls.length, saved: cloud.saved }).toEqual({
      asked: 1,
      saved: ["written-1"],
    });
  });

  it("says nothing once its reply is lost and the written page is shown, and asks that page for the element's id", async () => {
    const host = cloudHost();
    const view = await writingOnElement(element(1));
    host.fates.push("answered", "dropped-ambiguous");
    pressComment();
    await waitFor(() => expect(cloud.saved).toHaveLength(1));
    await pressSettled();

    const shown: LoadedPage[] = [];
    act(() => {
      shown.push(view.reportPage(element(2)));
    });
    const asked = () => shown[0].elementPlace.mock.calls;

    await waitFor(() => expect(asked().at(-1)).toEqual([{ tid: "written-1" }]));
    expect(box().dataset.subject).toBeUndefined();
  });

  // The page was changed by someone else: the server refuses the save, and only
  // then does the line say so.
  it("says nothing of a page that is told of as it starts being saved, until the save ends", async () => {
    cloudHost();
    const view = await writingOnElement(element(1));
    cloud.sha256 = "f".repeat(64);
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
