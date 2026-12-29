// A comment on a canvas tile whose task Traycer cloud holds. The REAL popover
// over the REAL `useArtboardEdit`, with one real `HostClient` and a recording
// transport: a comment on an element with an id saves to the pool, and one on
// an element with no id has the pool write an id into its source first.
import {
  CanvasFrameRegistry,
  type CanvasSelectionFrame,
} from "@/components/canvas-artifact/canvas-frame-registry";
import type { CanvasSelection } from "@/components/canvas-artifact/canvas-selection-store";
import { appLogger } from "@/lib/logger";
import { canvasSourceAuthority } from "@/lib/query-keys/canvas-query-keys";
import { openFrameCommentDraft } from "@/lib/comments/open-frame-comment-draft";
import {
  createKeyedLostAnswerHost,
  type AnswerFate,
} from "@/lib/host/test-support/keyed-lost-answer-host";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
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
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { createHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { epicEditArtboardV10 } from "@traycer/protocol/host/epic/artboard-edit";
import { epicCreateCommentThreadV12 } from "@traycer/protocol/host/epic/contracts";
import {
  BOARD_PATH,
  quotedSelection,
  textSelection,
  realBridge,
  disposeBridges,
} from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";
import { AnchoredDraftPopover } from "@/components/comments/anchored-draft-popover";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  useAnchoredDraftStore,
  type AnchoredCommentDraft,
} from "@/stores/comments/anchored-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import {
  activateTile,
  leaveEveryTile,
} from "@/stores/tile-find/test-support/activate-tile";
import {
  composerEditorAt,
  typeIntoEditor,
} from "./comment-submit-test-support";
import { createPageCloud, newCloudPage } from "./page-cloud-test-support";
import { STILL_COMMENT_SURFACE } from "@/components/comments/test-support/still-comment-surface";

const EPIC_ID = "epic-1";
const ARTIFACT_ID = "canvas-1";
const TILE_ID = "tile-1";

const mocks = vi.hoisted(() => ({
  taskClient: null as HostClient<HostRpcRegistry> | null,
}));

// The task's own client: the pool's requester, as on a cloud-served task.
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
vi.mock("@/components/ui/agent-spinning-dots", () => ({
  AgentSpinningDots: () => null,
}));

let messenger: MockHostMessenger<HostRpcRegistry>;
let poolClient: HostClient<HostRpcRegistry>;
const onClosed = vi.fn<() => void>();

function storeDraft(overrides: Partial<AnchoredCommentDraft>): void {
  useAnchoredDraftStore.getState().setDraft(EPIC_ID, {
    draftId: "draft-1",
    tileId: TILE_ID,
    artifactId: ARTIFACT_ID,
    artifactType: "canvas",
    anchor: {
      kind: "element",
      artboard: BOARD_PATH,
      elementId: null,
      label: "p",
    },
    quotedText: "",
    rect: { x: 10, y: 10, width: 100, height: 20 },
    selection: {
      ...quotedSelection("Hello big world", 6, 9, {
        tid: "t",
        tagName: "p",
        marker: 0,
      }),
      servedSha256: "a".repeat(64),
    },
    retargeted: false,
    ...overrides,
  });
}

function popover(captureFrameDocument: (path: string) => () => boolean) {
  return (
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <AnchoredDraftPopover
        epicId={EPIC_ID}
        artifactId={ARTIFACT_ID}
        tileId={TILE_ID}
        hostClient={poolClient}
        // The page commented on, in these trees, is what carries `data-page`.
        isOnPage={(target) => target.closest("[data-page]") !== null}
        onCreated={() => undefined}
        onClosed={onClosed}
        captureFrameDocument={captureFrameDocument}
        sendToChat={null}
        surface={STILL_COMMENT_SURFACE}
      />
    </QueryClientProvider>
  );
}

function renderPopover(
  captureFrameDocument: (path: string) => () => boolean,
): void {
  render(popover(captureFrameDocument));
  typeIntoEditor(composerEditorAt(0), "Needs attention");
  fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
}

beforeEach(() => {
  mountTestSelectionAuthority({ hosts: [], readyComputers: [], pool: "ready" });
  recordNegotiatedHostManifest(POOL_HOST_ID, {
    "epic.createCommentThread": epicCreateCommentThreadV12.schemaVersion,
    "epic.editArtboard": epicEditArtboardV10.schemaVersion,
  });
  const queryClient = new QueryClient();
  messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-pool",
    handlers: {
      "epic.listCollaborators": () => ({
        collaborators: [],
        collaboratorsAvailable: true,
      }),
      "epic.createCommentThread": () => {
        throw new Error("the pool was asked to save a thread");
      },
      "epic.editArtboard": () => ({
        ok: true,
        tid: "written-id",
        sha256After: "b".repeat(64),
        splices: [],
      }),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === POOL_HOST_ID ? poolEntry : null),
    messenger,
    routing: {
      plan: createHostRpcTierPlan(poolEntry),
      selectedHostId: () => null,
      serving: () => ({
        servingPeer: poolEntry,
        servingPeerMethods: null,
        servingPeerEnvironmentId: null,
      }),
    },
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  poolClient = spine.createRequesterForHostId(POOL_HOST_ID);
  mocks.taskClient = poolClient;
  useAnchoredDraftStore.setState({ byEpicId: {} });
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
  resetNegotiatedManifests();
  onClosed.mockReset();
  useAnchoredDraftStore.setState({ byEpicId: {} });
  useAuthStore.setState({ status: "signed-out" });
  mocks.taskClient = null;
});

function sentMethods(): string[] {
  return messenger.calls
    .map((call) => call.method)
    .filter((method) => method !== "epic.listCollaborators");
}

describe("a comment on a canvas tile on Traycer cloud", () => {
  it("retries the same submission after reopening Comment on its canvas element", async () => {
    let threads = 0;
    const host = createKeyedLostAnswerHost("pool", (keyed) => ({
      "epic.listCollaborators": () => ({
        collaborators: [],
        collaboratorsAvailable: true,
      }),
      "epic.createCommentThread": keyed("epic.createCommentThread", () => ({
        threadId: `thread-${++threads}`,
        commentId: "comment-1",
      })),
    }));
    onTestFinished(() => host.dispose());
    poolClient = host.requester;
    mocks.taskClient = poolClient;
    host.fates.push("dropped-ambiguous");
    const bridge = realBridge();
    onTestFinished(disposeBridges);
    vi.spyOn(bridge, "describeElement").mockResolvedValue(null);
    const queryClient = new QueryClient();
    const reopen = () =>
      openFrameCommentDraft({
        epicId: EPIC_ID,
        tileId: TILE_ID,
        artifactType: "canvas",
        selection: {
          ...textSelection(null, { tid: "t" }),
          artifactId: ARTIFACT_ID,
        },
        bridge,
        board: { adoptedText: null, source: null },
        registry: new CanvasFrameRegistry(),
        queryClient,
        isCurrent: () => true,
      });
    await reopen();
    renderPopover(() => () => true);
    await waitFor(() => {
      expect(threads).toBe(1);
      expect(
        useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.submitting,
      ).toBe(false);
    });
    await act(async () => {
      await reopen();
    });
    expect(composerEditorAt(0).getText()).toBe("Needs attention");
    fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
    await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
    expect(host.arrivals).toHaveLength(2);
    expect(threads).toBe(1);
  });

  it("on an element with no id has the pool write one, then sends the thread to the pool on that id", async () => {
    storeDraft({});
    renderPopover(() => () => true);

    await waitFor(() => {
      expect(sentMethods()).toEqual([
        "epic.editArtboard",
        "epic.createCommentThread",
      ]);
    });
    const [edit, thread] = messenger.calls.filter(
      (call) => call.method !== "epic.listCollaborators",
    );
    expect(edit.params).toMatchObject({ edit: { kind: "insert-tid-only" } });
    expect(thread.params).toMatchObject({
      anchor: { kind: "element", elementId: "written-id" },
    });
    for (const call of [edit, thread])
      expect(call.authority.endpoint.hostId).toBe(POOL_HOST_ID);
    expect(screen.queryByTestId("comment-draft-computer-needed")).toBeNull();
  });

  it("on an element with an id sends the thread to the pool", async () => {
    storeDraft({
      anchor: {
        kind: "element",
        artboard: BOARD_PATH,
        elementId: "t",
        label: "p",
      },
    });
    renderPopover(() => () => true);

    await waitFor(() => {
      expect(sentMethods()).toEqual(["epic.createCommentThread"]);
    });
    expect(
      messenger.calls.find((call) => call.method === "epic.createCommentThread")
        ?.authority.endpoint.hostId,
    ).toBe(POOL_HOST_ID);
  });
});

// The other buttons move the page or open a menu: neither is a wish to leave.
it.each([
  { press: "middle", keys: "[MouseMiddle]" },
  { press: "right", keys: "[MouseRight]" },
])(
  "asks nothing at a $press press on the page, which acts, and leaves the box and its words",
  async ({ keys }) => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    onTestFinished(() => confirm.mockRestore());
    const acted = vi.fn();
    render(
      <p data-page onAuxClick={acted}>
        Page words
      </p>,
    );
    storeDraft({});
    render(popover(() => () => true));
    const press = () =>
      userEvent.pointer({ keys, target: screen.getByText("Page words") });

    // With nothing typed too, where a left press would close the box.
    await press();
    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toBeDefined();
    typeIntoEditor(composerEditorAt(0), "Needs attention");
    await press();

    expect(acted).toHaveBeenCalledTimes(2);
    expect(confirm).not.toHaveBeenCalled();
    expect(composerEditorAt(0).getText()).toBe("Needs attention");
  },
);

it("leaves a click elsewhere alone, and asks nothing, while the comment is being saved", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  onTestFinished(() => confirm.mockRestore());
  const clicked = vi.fn();
  const pressed = vi.fn();
  render(
    <button onClick={clicked} onPointerDown={pressed}>
      Elsewhere
    </button>,
  );
  storeDraft({ submitting: true });
  renderPopover(() => () => true);

  await userEvent.click(screen.getByRole("button", { name: "Elsewhere" }));

  expect(clicked).toHaveBeenCalledOnce();
  expect(pressed).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
});

/**
 * The box beside the page it is a comment on, with two controls that take it
 * off screen, as a switch of tabs does.
 */
function PageAndBox() {
  const [shown, setShown] = useState(true);
  const toggle = () => setShown((was) => !was);
  return (
    <>
      <div data-page>
        <button type="button" onClick={toggle}>
          Pin on the page
        </button>
      </div>
      <button type="button" onClick={toggle}>
        Elsewhere
      </button>
      <input aria-label="Field elsewhere" />
      {shown ? popover(() => () => true) : null}
    </>
  );
}

describe("a comment with words in it", () => {
  /** Words typed beside the page, with "Cancel" ready for any question. */
  const writeBesidePage = (): MockInstance<Window["confirm"]> => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    onTestFinished(() => confirm.mockRestore());
    storeDraft({});
    render(<PageAndBox />);
    typeIntoEditor(composerEditorAt(0), "Needs attention");
    return confirm;
  };
  const box = () => screen.queryByRole("dialog", { name: "New comment" });

  it.each([
    { on: "a button on the page", name: "Pin on the page" },
    { on: "a control off the page", name: "Elsewhere" },
  ])(
    "asks nothing at a press on $on, which acts, and keeps the words for when the box is back",
    async ({ name }) => {
      const confirm = writeBesidePage();
      const control = screen.getByRole("button", { name });

      await userEvent.click(control);
      expect(box()).toBeNull();
      await userEvent.click(control);

      expect(composerEditorAt(0).getText()).toBe("Needs attention");
      expect(confirm).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      where: "in its own tile",
      activeTile: TILE_ID,
      target: () => document.body,
      asked: 1,
    },
    {
      where: "in a field outside the box",
      activeTile: TILE_ID,
      target: () => screen.getByRole("textbox", { name: "Field elsewhere" }),
      asked: 0,
    },
    {
      where: "while another tile is the active one",
      activeTile: "tile-2",
      target: () => document.body,
      asked: 0,
    },
  ])(
    "asks $asked times at an Escape $where",
    ({ activeTile, target, asked }) => {
      onTestFinished(leaveEveryTile);
      activateTile(activeTile, ARTIFACT_ID);
      const confirm = writeBesidePage();

      fireEvent.keyDown(target(), { key: "Escape" });

      expect(confirm).toHaveBeenCalledTimes(asked);
      expect(composerEditorAt(0).getText()).toBe("Needs attention");
    },
  );

  it("is hidden while another tab is in front, and has its words when its own is again", () => {
    storeDraft({});
    const comment = popover(() => () => true);
    const inTab = (selected: boolean) => (
      <TabBodySelectedContext value={selected}>
        {comment}
      </TabBodySelectedContext>
    );
    const view = render(inTab(true));
    typeIntoEditor(composerEditorAt(0), "Needs attention");

    view.rerender(inTab(false));
    expect(box()?.classList.contains("invisible")).toBe(true);
    view.rerender(inTab(true));

    expect(box()?.classList.contains("invisible")).toBe(false);
    expect(composerEditorAt(0).getText()).toBe("Needs attention");
  });
});

it("closes an empty box at a press off the page", async () => {
  storeDraft({});
  render(<button type="button">Elsewhere</button>);
  render(popover(() => () => true));

  await userEvent.click(screen.getByRole("button", { name: "Elsewhere" }));

  expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]).toBeUndefined();
});

/** Opens a comment on the paragraph at `marker`, as a pick in the page does. */
async function pick(marker: number, tid: string | null): Promise<void> {
  await openOn(textSelection(null, { tid, marker }), {
    adoptedText: null,
    source: null,
  });
}

/** Opens a comment on `picked` in the page as it is stored now. */
async function openOn(
  picked: CanvasSelection,
  board: Pick<CanvasSelectionFrame, "adoptedText" | "source">,
): Promise<void> {
  const bridge = realBridge();
  vi.spyOn(bridge, "describeElement").mockResolvedValue(null);
  await act(() =>
    openFrameCommentDraft({
      epicId: EPIC_ID,
      tileId: TILE_ID,
      artifactType: "html",
      selection: {
        ...picked,
        artifactId: ARTIFACT_ID,
        servedSha256: page.sha256,
      },
      bridge,
      board,
      registry: new CanvasFrameRegistry(),
      queryClient: new QueryClient(),
      isCurrent: () => true,
    }),
  );
}

/** The page as Traycer cloud stores it, and how often the app loaded it. */
const page = { ...newCloudPage(), loads: 0 };

/**
 * Traycer cloud shows the app the page with the new id before it answers the
 * request that wrote it, so the app has loaded the page again by then.
 */
function cloudThatShowsThePageFirst(afterWrite: () => void) {
  const { host, saved } = createPageCloud(page, () => {
    page.loads += 1;
    afterWrite();
  });
  onTestFinished(() => host.dispose());
  poolClient = host.requester;
  mocks.taskClient = poolClient;
  return { fates: host.fates, saved };
}

const captureLoads = () => {
  const { loads } = page;
  return () => page.loads === loads;
};
const pressComment = () =>
  fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
const pressSettled = () =>
  waitFor(() =>
    expect(useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.submitting).toBe(
      false,
    ),
  );
const SELECT_AGAIN =
  "The page changed. Select the element again. Your text is kept.";

/** What the provider writes once the page no longer has the element. */
function pageSaysElementLost(): void {
  const { byEpicId, updateDraft } = useAnchoredDraftStore.getState();
  const draft = byEpicId[EPIC_ID];
  if (draft === undefined) throw new Error("no comment box is open");
  updateDraft(EPIC_ID, draft.draftId, { elementLost: "page" });
}

/** Takes the last `typed` back out of the box, as it was before. */
function erase(typed: string): void {
  act(() => {
    const editor = composerEditorAt(0);
    const { to } = editor.state.selection;
    editor.commands.deleteRange({ from: to - typed.length, to });
  });
}

/** Sends the draft, the thread made and the answer to that lost. */
async function sendAndLoseTheAnswer(
  saved: readonly (string | null)[],
): Promise<void> {
  renderPopover(captureLoads);
  await waitFor(() => expect(saved).toHaveLength(1));
  await pressSettled();
}

describe("a comment on a page that loads again before Traycer cloud answers", () => {
  beforeEach(async () => {
    Object.assign(page, newCloudPage(), { loads: 0 });
    onTestFinished(disposeBridges);
    await pick(12, null);
  });

  it("is saved at the first press, once, however often it is pressed", async () => {
    const { saved } = cloudThatShowsThePageFirst(() => undefined);
    renderPopover(captureLoads);
    pressComment();

    await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
    expect(page.loads).toBe(1);
    expect(saved).toEqual(["written-1"]);
  });

  it("is saved once when the answer to saving it is lost", async () => {
    const { fates, saved } = cloudThatShowsThePageFirst(() => undefined);
    // The id is written and found again; then the saving loses its answer.
    fates.push("answered", "answered", "dropped-ambiguous");
    renderPopover(captureLoads);
    await waitFor(() => expect(saved).toHaveLength(1));
    await pressSettled();
    pressComment();

    await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
    expect(saved).toEqual(["written-1"]);
    expect(page.writes).toBe(1);
  });

  it("is saved by the next press when the first one failed after the id was written", async () => {
    const { fates, saved } = cloudThatShowsThePageFirst(() => undefined);
    fates.push("answered", "dropped-ambiguous");
    renderPopover(captureLoads);
    await screen.findByRole("alert");
    expect(saved).toEqual([]);
    pressComment();

    await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
    expect(saved).toEqual(["written-1"]);
    expect(page.writes).toBe(1);
  });

  it("keeps the text for the element selected next when someone else removed this one", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const warn = vi.spyOn(appLogger, "warn");
    const { saved } = cloudThatShowsThePageFirst(() => {
      page.ids.clear();
      page.ids.add("other");
    });
    renderPopover(captureLoads);
    expect((await screen.findByRole("alert")).textContent).toBe(SELECT_AGAIN);
    expect(warn).toHaveBeenCalledWith("[comments] comment not saved", {
      artifactId: ARTIFACT_ID,
      reason: "not-found",
    });
    pressComment();
    expect((await screen.findByRole("alert")).textContent).toBe(SELECT_AGAIN);
    expect(saved).toEqual([]);

    await pressSettled();
    await pick(40, "other");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(composerEditorAt(0).getText()).toBe("Needs attention");
    pressComment();
    await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
    expect(saved).toEqual(["other"]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks to select again when someone else changed the page before the press", async () => {
    const { saved } = cloudThatShowsThePageFirst(() => undefined);
    page.sha256 = "f".repeat(64);
    renderPopover(captureLoads);

    expect((await screen.findByRole("alert")).textContent).toBe(SELECT_AGAIN);
    expect(page.writes).toBe(0);
    expect(saved).toEqual([]);
    await pressSettled();

    // The same element again: the sentence asks for this, so it must help.
    const confirm = vi.spyOn(window, "confirm");
    await pick(12, null);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(composerEditorAt(0).getText()).toBe("Needs attention");
    pressComment();
    await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
    expect(saved).toEqual(["written-1"]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("is saved after a failed press when the same element is selected again", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const { fates, saved } = cloudThatShowsThePageFirst(() => undefined);
    fates.push("answered", "dropped-ambiguous");
    renderPopover(captureLoads);
    await screen.findByRole("alert");
    await pressSettled();

    // The page has loaded again, so the element now carries its new id.
    await pick(12, "written-1");
    expect(composerEditorAt(0).getText()).toBe("Needs attention");
    pressComment();

    await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
    expect(saved).toEqual(["written-1"]);
    expect(page.writes).toBe(1);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("keeps the id when the same element is selected before the page shows it", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const shown = page.sha256;
    const { fates, saved } = cloudThatShowsThePageFirst(() => undefined);
    fates.push("answered", "dropped-ambiguous");
    renderPopover(captureLoads);
    await screen.findByRole("alert");
    await pressSettled();

    const written = page.sha256;
    page.sha256 = shown;
    await pick(12, null);
    page.sha256 = written;
    pressComment();

    await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
    expect(saved).toEqual(["written-1"]);
    expect(page.writes).toBe(1);
    expect(confirm).not.toHaveBeenCalled();
  });

  // The page shows the id only after the first pick, or not yet at the second.
  it.each([
    { then: "it is pressed", second: undefined, refused: false },
    { then: "it is selected again", second: null, refused: false },
    { then: "its id shows and it is selected", second: "id", refused: false },
    { then: "the server refuses its id", second: undefined, refused: true },
  ])(
    "is saved once when the saving lost its answer, the element is selected before the page shows its id, and $then",
    async ({ second, refused }) => {
      const confirm = vi.spyOn(window, "confirm");
      onTestFinished(() => confirm.mockRestore());
      const shown = page.sha256;
      const { fates, saved } = cloudThatShowsThePageFirst(() => undefined);
      fates.push("answered", "answered", "dropped-ambiguous");
      renderPopover(captureLoads);
      await waitFor(() => expect(saved).toHaveLength(1));
      await pressSettled();

      const written = page.sha256;
      page.sha256 = shown;
      await pick(12, null);
      if (second === null) await pick(12, null);
      page.sha256 = written;
      if (second === "id") await pick(12, "written-1");
      if (refused) page.ids.clear();
      pressComment();

      await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
      expect(saved).toEqual(["written-1"]);
      expect(confirm).not.toHaveBeenCalled();
    },
  );

  it("asks before words selected in the element take a comment whose answer was lost", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    onTestFinished(() => confirm.mockRestore());
    const { fates, saved } = cloudThatShowsThePageFirst(() => undefined);
    fates.push("answered", "answered", "dropped-ambiguous");
    await sendAndLoseTheAnswer(saved);

    await openOn(
      quotedSelection("Hello big world", 6, 9, {
        tid: "written-1",
        marker: 12,
      }),
      {
        adoptedText: {
          sha256: page.sha256,
          authority: canvasSourceAuthority(null),
          text: "<p>Hello big world</p>",
        },
        source: null,
      },
    );

    expect(confirm).toHaveBeenCalledOnce();
    pressComment();
    await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
    expect(saved).toEqual(["written-1"]);
  });

  // The host answers a key it knows with what it saved under it, so changed
  // words sent under the first one would be lost.
  it("sends words changed after a lost answer as a comment of their own", async () => {
    const { fates, saved } = cloudThatShowsThePageFirst(() => undefined);
    fates.push("answered", "answered", "dropped-ambiguous");
    await sendAndLoseTheAnswer(saved);

    typeIntoEditor(composerEditorAt(0), " now");
    pressComment();

    await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
    expect(saved).toEqual(["written-1", "written-1"]);
  });

  // Words changed after the send do not undo it, and as they were they are the
  // same comment.
  it.each([
    { where: "with the element in place", isLost: false },
    { where: "with the element lost", isLost: true },
  ])(
    "asks before another element takes words changed after a lost answer, and saves them once as they were, $where",
    async ({ isLost }) => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      onTestFinished(() => confirm.mockRestore());
      const { fates, saved } = cloudThatShowsThePageFirst(() => undefined);
      fates.push("answered", "answered", "dropped-ambiguous");
      await sendAndLoseTheAnswer(saved);
      typeIntoEditor(composerEditorAt(0), " now");
      if (isLost) pageSaysElementLost();

      await pick(40, "other");

      expect(confirm).toHaveBeenCalledOnce();
      expect(composerEditorAt(0).getText()).toBe("Needs attention now");
      erase(" now");
      pressComment();
      await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
      expect(saved).toEqual(["written-1"]);
    },
  );

  // Nothing was sent. Only the page's word that the element is lost gives the
  // words to whatever stands at its place on a page someone else changed.
  it.each([
    { then: "asks", isLost: false, asked: 1, on: "0" },
    {
      then: "takes the words with no question",
      isLost: true,
      asked: 0,
      on: "e",
    },
  ])(
    "$then at a pick of the same place, unsent, on a changed page",
    async ({ isLost, asked, on }) => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      onTestFinished(() => confirm.mockRestore());
      render(popover(captureLoads));
      typeIntoEditor(composerEditorAt(0), "Needs attention");
      page.sha256 = "e".repeat(64);
      if (isLost) pageSaysElementLost();

      await pick(12, null);

      expect(confirm).toHaveBeenCalledTimes(asked);
      expect(
        useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.selection
          ?.servedSha256,
      ).toBe(on.repeat(64));
      expect(composerEditorAt(0).getText()).toBe("Needs attention");
    },
  );

  // Any wording sent may be saved, its answer lost. So each keeps its key,
  // whatever is done with the box until it is sent again.
  it.each([
    {
      after: "changed words were sent and lost too",
      // One for the first words and one for the changed.
      threads: 2,
      between: async (
        fates: AnswerFate[],
        saved: readonly (string | null)[],
      ) => {
        typeIntoEditor(composerEditorAt(0), " now");
        fates.push("dropped-ambiguous");
        pressComment();
        await waitFor(() => expect(saved).toHaveLength(2));
        await pressSettled();
        erase(" now");
      },
    },
    {
      after: "the box was emptied and they were typed again",
      threads: 1,
      between: () => {
        act(() => {
          composerEditorAt(0).commands.clearContent(true);
        });
        expect(composerEditorAt(0).getText()).toBe("");
        typeIntoEditor(composerEditorAt(0), "Needs attention");
        return Promise.resolve();
      },
    },
  ])(
    "sends the first words as the same comment after $after",
    async ({ between, threads }) => {
      const { fates, saved } = cloudThatShowsThePageFirst(() => undefined);
      fates.push("answered", "answered", "dropped-ambiguous");
      await sendAndLoseTheAnswer(saved);
      await between(fates, saved);

      pressComment();

      await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
      expect(saved).toHaveLength(threads);
    },
  );

  it("writes a new id when the same place is selected on a changed page", async () => {
    const { fates, saved } = cloudThatShowsThePageFirst(() => undefined);
    fates.push("answered", "dropped-ambiguous");
    renderPopover(captureLoads);
    await screen.findByRole("alert");
    await pressSettled();

    page.sha256 = "e".repeat(64);
    pageSaysElementLost();
    await pick(12, null);
    expect(composerEditorAt(0).getText()).toBe("Needs attention");
    pressComment();

    await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
    expect(saved).toEqual(["written-2"]);
  });

  it("is saved once when a press after the refusal loses its answer and the element is selected again", async () => {
    const { fates, saved } = cloudThatShowsThePageFirst(() => undefined);
    const shown = page.sha256;
    page.sha256 = "f".repeat(64);
    renderPopover(captureLoads);
    expect((await screen.findByRole("alert")).textContent).toBe(SELECT_AGAIN);
    await pressSettled();

    // The page is back as it was picked in: the press finds the element.
    page.sha256 = shown;
    fates.push("answered", "answered", "dropped-ambiguous");
    pressComment();
    await waitFor(() => expect(saved).toHaveLength(1));
    await pressSettled();
    await pick(12, "written-1");
    pressComment();

    await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
    expect(saved).toEqual(["written-1"]);
  });

  it("asks to select again when the answer to writing the id is lost, and keeps the text", async () => {
    const { fates, saved } = cloudThatShowsThePageFirst(() => undefined);
    fates.push("dropped-ambiguous");
    renderPopover(captureLoads);
    await screen.findByRole("alert");
    await pressSettled();
    pressComment();
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(SELECT_AGAIN),
    );
    await pressSettled();

    await pick(12, "written-1");
    expect(composerEditorAt(0).getText()).toBe("Needs attention");
    pressComment();

    await waitFor(() => expect(onClosed).toHaveBeenCalledOnce());
    expect(saved).toEqual(["written-1"]);
    expect(page.writes).toBe(1);
  });
});
