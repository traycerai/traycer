/**
 * Renaming an artifact from its tab across a loss of the index's standing, in
 * each of the three title editors: the desktop tab strip, the phone's tile bar
 * and the phone's header. The real editors on a task read through the index
 * lane, with the computer's rename held until the test answers it.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  markerOf,
  ROOT_LEVEL,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { TabStrip } from "@/components/epic-canvas/canvas/tab-strip";
import { useRenameCanvasTab } from "@/components/epic-canvas/canvas/use-rename-canvas-tab";
import { MobileCurrentTileBar } from "@/components/epic-canvas/mobile/mobile-current-tile-bar";
import {
  holdRenames,
  rowEntry,
  type RenameComputer,
} from "@/components/epic-canvas/sidebar/test-support/index-lane-artifacts-section";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LONG_PRESS_MS } from "@/hooks/ui/use-long-press";
import {
  createAttestedIndexLaneRig,
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { listedArtifactsOf } from "@/lib/registries/artifact-record-port";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import { createInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import {
  createLaneSessionDriver,
  laneArtifactRecord,
  laneTask,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";

const terminalRenames = vi.hoisted(() => ({ sent: [] as unknown[] }));

vi.mock("sonner", () => ({
  toast: Object.assign(() => "toast", {
    error: () => "toast",
    message: () => "toast",
    warning: () => "toast",
    info: () => "toast",
    success: () => "toast",
    dismiss: () => undefined,
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useRouter: () => ({
    state: { location: { pathname: "/" } },
    history: {},
    navigate: vi.fn(),
  }),
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => mockLocalHostEntry.hostId,
  useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
}));
vi.mock("@/hooks/terminal/use-terminal-rename-for-mutation", () => ({
  useTerminalRenameFor: () => ({
    mutate: (request: unknown) => {
      terminalRenames.sent.push(request);
    },
  }),
}));
// A host with no plain terminal verbs, whose rename the mock below records.
vi.mock(
  "@/components/epic-canvas/canvas/use-terminal-tab-control",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/canvas/use-terminal-tab-control")
    >()),
    useTerminalTabControl: () => ({
      mode: "legacy" as const,
      displayTitle: "Shell",
      hiddenProcessName: null,
      canMutate: true,
      rename: () => undefined,
    }),
  }),
);
vi.mock("@/hooks/environment/use-environment-arms", () => ({
  useEnvironmentArmChats: () => [],
}));
vi.mock("@/hooks/notifications/use-fleet-notification-indicators", () => ({
  useFleetNotificationIndicators: () => [],
}));
vi.mock("@dnd-kit/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dnd-kit/core")>()),
  useDraggable: () => ({
    setNodeRef: () => undefined,
    listeners: {},
    isDragging: false,
  }),
  useDroppable: () => ({ setNodeRef: () => undefined }),
}));
vi.mock("@/components/epic-canvas/mobile/use-tab-presented", () => ({
  useTabPresented: () => true,
}));
vi.mock("@/components/epic-canvas/mobile/mobile-task-panel-drawer", () => ({
  MobileTaskPanelDrawer: () => null,
}));

const EPIC_ID = "epic-tab-rename";
const TAB_ID = "tab-tab-rename";
const SENT = { epicId: EPIC_ID, artifactId: "a-1", title: "Local draft" };
/** How long a write with no answer is kept before it expires. */
const UNANSWERED_WRITE_MS = 30_000;

const ARTIFACT_TILE: EpicCanvasTileRef = {
  id: "a-1",
  instanceId: "inst-a-1",
  type: "spec",
  name: "Spec one",
  hostId: mockLocalHostEntry.hostId,
};
const TERMINAL_TILE: EpicCanvasTileRef = {
  id: "session-1",
  instanceId: "inst-session-1",
  type: "terminal",
  name: "Shell",
  hostId: mockLocalHostEntry.hostId,
  titleSource: "default",
  cwd: "/repo",
};

let rig: IndexLaneRig;
let openTask: OpenEpicStoreHandle | null = null;
let restoreWorker: () => void = () => undefined;
let headerSlot: HTMLDivElement | null = null;

/** The strip hands its commit to the tab group, which this stands in for. */
function DesktopStrip(props: { readonly tile: EpicCanvasTileRef }): ReactNode {
  const rename = useRenameCanvasTab(EPIC_ID, TAB_ID);
  return (
    <TabStrip
      epicId={EPIC_ID}
      tabId={TAB_ID}
      groupId="group-1"
      tabs={[props.tile]}
      activeTabId={props.tile.instanceId}
      onSelectTab={() => undefined}
      onCloseTab={() => undefined}
      onPromotePreview={() => undefined}
      onSplit={null}
      onCloseGroup={null}
      onOpenBlankTab={() => undefined}
      canRenameTabs
      menuHandlers={{
        onClose: () => undefined,
        onCloseOthers: () => undefined,
        onCloseRight: () => undefined,
        onCloseAll: () => undefined,
        onSplit: null,
        onRevealInSidebar: () => undefined,
        onRename: rename,
      }}
    />
  );
}

/** Draws `children` once the task and its index are open. */
function WhenOpen(props: { readonly children: ReactNode }): ReactNode {
  const task = useMaybeOpenEpicHandle();
  const index = useArtifactIndexDisplaySession();
  const [indexed, setIndexed] = useState(false);
  if (!indexed && index !== null) setIndexed(true);
  useLayoutEffect(() => {
    if (task !== null) openTask = task;
  }, [task]);
  // Once drawn it stays, as a tab does when its task's index session goes.
  const drawn = task !== null && indexed;
  return (
    <TooltipProvider>
      <button type="button" data-testid="elsewhere">
        Elsewhere
      </button>
      {drawn ? props.children : null}
    </TooltipProvider>
  );
}

interface Editor {
  readonly name: string;
  readonly surface: (tile: EpicCanvasTileRef) => ReactNode;
  /** The title as it can be pressed, once drawn. */
  readonly title: () => Promise<HTMLElement>;
  /** The person's way to start a rename, whether or not it starts one. */
  readonly start: () => Promise<void>;
  readonly input: () => HTMLElement | null;
}

function holdPress(element: HTMLElement): void {
  vi.useFakeTimers();
  fireEvent.pointerDown(element, {
    pointerType: "touch",
    pointerId: 1,
    isPrimary: true,
    button: 0,
  });
  act(() => {
    vi.advanceTimersByTime(LONG_PRESS_MS);
  });
  fireEvent.pointerUp(element, { pointerType: "touch", pointerId: 1 });
  vi.useRealTimers();
}

function tileBar(tile: EpicCanvasTileRef, inHeader: boolean): ReactNode {
  return (
    <MobileCurrentTileBar
      epicId={EPIC_ID}
      tabId={TAB_ID}
      tile={tile}
      inHeader={inHeader}
      onSwitch={null}
      onLeadingSlotElement={undefined}
      trailing={null}
    />
  );
}

const desktop: Editor = {
  name: "the desktop tab strip",
  surface: (tile) => <DesktopStrip tile={tile} />,
  title: () => screen.findByTestId(`tab-item-${ARTIFACT_TILE.instanceId}`),
  start: async () => {
    fireEvent.contextMenu(await desktop.title());
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Edit Title" }),
    );
  },
  input: () => screen.queryByRole("textbox", { name: "Edit tab title" }),
};
const phoneBar: Editor = {
  name: "the phone's tile bar",
  surface: (tile) => tileBar(tile, false),
  title: () => screen.findByTestId("mobile-current-tile-title"),
  start: async () => {
    holdPress(await phoneBar.title());
  },
  input: () => screen.queryByRole("textbox", { name: "Tab title" }),
};
const phoneHeader: Editor = {
  name: "the phone's header",
  surface: (tile) => tileBar(tile, true),
  // The header names the tile by its text, which a rename that is out changes.
  title: () => screen.findByText(/^(Spec one|Local draft)$/),
  start: async () => {
    holdPress(await phoneHeader.title());
  },
  input: () => screen.queryByRole("textbox", { name: "Tab title" }),
};

function mount(editor: Editor, tile: EpicCanvasTileRef): void {
  render(<WhenOpen>{editor.surface(tile)}</WhenOpen>, {
    wrapper: rig.Wrapper,
  });
}

function activeIndex() {
  return getEpicSessionController().readArtifactIndexSession(EPIC_ID);
}

async function confirmed(): Promise<void> {
  await waitFor(() =>
    expect(activeIndex()?.pinAnswerConfirmed("a-1")).toBe(true),
  );
}

async function startEditing(editor: Editor): Promise<HTMLElement> {
  mount(editor, ARTIFACT_TILE);
  await editor.title();
  await confirmed();
  await editor.start();
  const input = await waitFor(() => {
    const found = editor.input();
    expect(found).not.toBeNull();
    return found;
  });
  if (input === null) throw new Error("no editor");
  fireEvent.change(input, { target: { value: "Local draft" } });
  return input;
}

/** How many title editors were mounted by a start, however briefly. */
async function startedEditors(editor: Editor): Promise<number> {
  const added: MutationRecord[] = [];
  const watch = new MutationObserver((records) => added.push(...records));
  watch.observe(document.body, { childList: true, subtree: true });
  await editor.start();
  added.push(...watch.takeRecords());
  watch.disconnect();
  return added
    .flatMap((record) => Array.from(record.addedNodes))
    .filter(
      (node) =>
        node instanceof Element &&
        (node.matches("input") || node.querySelector("input") !== null),
    ).length;
}

function pressEnter(input: HTMLElement): void {
  fireEvent.keyDown(input, { key: "Enter" });
}

function writeStates(): string[] {
  return (
    openTask?.store.getState().writeCommands.map((command) => command.state) ??
    []
  );
}

/** Lets a frame pass, where an editor would take the focus, and writes settle. */
async function settle(): Promise<void> {
  await waitFor(() => expect(writeStates()).not.toContain("pending"));
  await act(
    () =>
      new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => resolve());
      }),
  );
}

async function sendDraft(
  editor: Editor,
  computer: RenameComputer,
): Promise<void> {
  const input = await startEditing(editor);
  pressEnter(input);
  await waitFor(() => expect(computer.sent).toEqual([SENT]));
  expect(editor.input()).toBeNull();
}

beforeEach(() => {
  openTask = null;
  terminalRenames.sent.length = 0;
  headerSlot = document.createElement("div");
  document.body.appendChild(headerSlot);
  useMobileHeaderStore.setState({ frontTabSlot: headerSlot });
  // A queued write goes out only under the account that queued it.
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: AUTHENTICATED_USER_FIXTURE_ID,
      userName: AUTHENTICATED_USER_FIXTURE_ID,
      email: AUTHENTICATED_USER_FIXTURE_ID,
    },
    contextMetadata: {
      userId: AUTHENTICATED_USER_FIXTURE_ID,
      username: AUTHENTICATED_USER_FIXTURE_ID,
    },
  });
  rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
  recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
    "epic.renameArtifact",
  ]);
  rig.lane.upsert([rowEntry("a-1", 1)]);
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  disposeIndexLaneRig();
  restoreWorker();
  restoreWorker = () => undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  useMobileHeaderStore.setState(useMobileHeaderStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  headerSlot?.remove();
  headerSlot = null;
});

describe("renaming an artifact from a tab while its level is held", () => {
  it("keeps a tab Rename after a pre-hold watch answers with a replacement during the hold", async () => {
    const computer = holdRenames();
    const input = await startEditing(desktop);
    const session = activeIndex();
    if (session === null) throw new Error("expected the index session");
    const previousConfirmation = session.store.getState().indexConfirmations;
    rig.lane.mode = "queued";
    act(() => {
      session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    });
    await waitFor(() =>
      expect(rig.lane.session.queued.map((frame) => frame.kind)).toContain(
        "watch",
      ),
    );

    act(() => rig.lane.setIndexConfirmed(false));
    expect(activeIndex()).toBeNull();
    act(() => {
      rig.lane.remove([markerOf("a-1")]);
      rig.lane.upsert([rowEntry("a-1", 2)]);
      const { session: subscription } = rig.lane;
      for (const frame of subscription.queued.splice(0)) {
        if (frame.kind === "watch") rig.lane.answer(subscription, frame);
        else subscription.queued.push(frame);
      }
    });

    expect(session.store.getState().indexConfirmed).toBe(false);
    expect(
      listedArtifactsOf(session.store.getState(), "a-1").map(
        (artifact) => artifact.createdAt,
      ),
    ).toEqual([2]);
    expect(desktop.input()).toBe(input);

    act(() => rig.lane.setIndexConfirmed(true));
    await waitFor(() => expect(activeIndex()).toBe(session));
    expect(session.store.getState().indexConfirmations).toBe(
      previousConfirmation + 1,
    );
    expect(session.pinAnswerConfirmed("a-1")).toBe(false);
    expect(desktop.input()?.getAttribute("value")).toBe("Local draft");
    expect(computer.sent).toEqual([]);
  });

  it("closes as soon as a current row is another creation, with the pin still silent, and sends nothing", async () => {
    const computer = holdRenames();
    const input = await startEditing(desktop);
    const session = activeIndex();
    if (session === null) throw new Error("expected the index session");
    const listed = (): number[] =>
      listedArtifactsOf(session.store.getState(), "a-1").map(
        (artifact) => artifact.createdAt,
      );
    act(() => {
      session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 10 });
    });
    await waitFor(() => expect(listed()).toEqual([1]));

    // The row changes while the subscription is down, and the next one has
    // its levels answered and not its pin.
    act(() => rig.lane.session.drop());
    act(() => {
      rig.lane.remove([markerOf("a-1")]);
      rig.lane.upsert([rowEntry("a-1", 2)]);
    });
    rig.lane.mode = "queued";
    act(() => rig.lane.session.connect());
    await waitFor(() =>
      expect(rig.lane.session.queued.map((frame) => frame.kind)).toContain(
        "watch",
      ),
    );
    expect(desktop.input()).toBe(input);
    act(() => {
      const { session: subscription } = rig.lane;
      for (const frame of subscription.queued.splice(0)) {
        if (frame.kind === "watch") rig.lane.answer(subscription, frame);
        else subscription.queued.push(frame);
      }
    });

    await waitFor(() => expect(desktop.input()).toBeNull());
    expect(listed()).toEqual([2]);
    expect(session.pinAnswerConfirmed("a-1")).toBe(false);
    expect(writeStates()).toEqual([]);
    expect(computer.sent).toEqual([]);

    act(() => {
      rig.lane.mode = "sync";
      rig.lane.flush();
    });
    await confirmed();
    await settle();
    expect(desktop.input()).toBeNull();
    expect(writeStates()).toEqual([]);
    expect(computer.sent).toEqual([]);
  });
});

describe.each([desktop, phoneBar, phoneHeader])(
  "renaming an artifact from $name",
  (editor) => {
    it("keeps the draft through a hold, sends once the index stands again, and takes a refusal back without the focus", async () => {
      const computer = holdRenames();
      const input = await startEditing(editor);

      act(() => rig.lane.setIndexConfirmed(false));
      expect(activeIndex()).toBeNull();
      expect(input).toHaveProperty("value", "Local draft");
      pressEnter(input);
      fireEvent.blur(input);
      expect(editor.input()).toBe(input);
      expect(input).toHaveProperty("value", "Local draft");
      expect(writeStates()).toEqual([]);

      // The index stands again while the row's pin is still unanswered.
      act(() => {
        rig.lane.setIndexConfirmed(true);
        rig.lane.session.hold();
      });
      expect(activeIndex()?.pinAnswerConfirmed("a-1")).toBe(false);
      pressEnter(input);
      await waitFor(() => expect(computer.sent).toEqual([SENT]));
      expect(editor.input()).toBeNull();
      act(() => rig.lane.session.resume());
      await confirmed();

      const elsewhere = screen.getByTestId("elsewhere");
      act(() => elsewhere.focus());
      act(() => computer.reply("refused"));
      await waitFor(() => expect(editor.input()).not.toBeNull());
      await settle();
      const reopened = editor.input();
      if (reopened === null) throw new Error("the editor did not stay open");
      expect(reopened).toHaveProperty("value", "Local draft");
      expect(document.activeElement).toBe(elsewhere);

      pressEnter(reopened);
      await waitFor(() => expect(computer.sent).toEqual([SENT, SENT]));
      act(() => {
        rig.lane.upsert([
          entryOf("a-1", { kind: "spec", title: "Local draft" }),
        ]);
        computer.reply("updated");
      });
      await settle();
      expect(editor.input()).toBeNull();
    });

    it("starts no editor during a hold", async () => {
      mount(editor, ARTIFACT_TILE);
      await editor.title();
      await confirmed();
      act(() => rig.lane.setIndexConfirmed(false));
      expect(activeIndex()).toBeNull();

      if (editor === desktop) {
        fireEvent.contextMenu(await editor.title());
        const item = await screen.findByRole("menuitem", {
          name: "Edit Title",
        });
        expect(item.getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(item);
      } else {
        await editor.start();
      }

      expect(editor.input()).toBeNull();
    });

    it("keeps the draft while a row the pin heard during a hold is another creation and unconfirmed, and closes once that is confirmed", async () => {
      const computer = holdRenames();
      const input = await startEditing(editor);
      act(() => rig.lane.setIndexConfirmed(false));
      act(() => {
        rig.lane.remove([markerOf("a-1")]);
        rig.lane.upsert([rowEntry("a-1", 2)]);
      });

      // The index stands, and nothing asked of it is answered yet.
      act(() => {
        rig.lane.mode = "queued";
        rig.lane.setIndexConfirmed(true);
      });
      await waitFor(() => expect(activeIndex()).not.toBeNull());
      expect(activeIndex()?.pinAnswerConfirmed("a-1")).toBe(false);
      expect(editor.input()).toBe(input);
      expect(input).toHaveProperty("value", "Local draft");

      act(() => {
        rig.lane.mode = "sync";
        rig.lane.flush();
      });
      await waitFor(() => expect(editor.input()).toBeNull());
      await settle();
      expect(writeStates()).toEqual([]);
      expect(computer.sent).toEqual([]);
    });

    it("sends a rename as made on the artifact it opened on, where only a later creation of it has been heard and not confirmed", async () => {
      const computer = holdRenames();
      const input = await startEditing(editor);
      act(() => rig.lane.setIndexConfirmed(false));
      act(() => {
        rig.lane.remove([markerOf("a-1")]);
        rig.lane.upsert([
          entryOf("a-1", {
            kind: "spec",
            title: "Replacement",
            createdAt: 2,
          }),
        ]);
      });
      act(() => {
        rig.lane.mode = "queued";
        rig.lane.setIndexConfirmed(true);
      });
      await waitFor(() => expect(activeIndex()).not.toBeNull());
      expect(activeIndex()?.store.getState().pins["a-1"]?.answer).toMatchObject(
        { row: { artifact: { createdAt: 2 } } },
      );
      expect(activeIndex()?.pinAnswerConfirmed("a-1")).toBe(false);

      pressEnter(input);

      await waitFor(() => expect(computer.sent).toEqual([SENT]));
      expect(editor.input()).toBeNull();
      const opened = { kind: "spec", createdAt: 1 };
      expect(
        openTask?.store
          .getState()
          .writeCommands.map((command) => command.intent),
      ).toStrictEqual([
        {
          kind: "rename-artifact",
          artifactId: "a-1",
          title: "Local draft",
          lane: {
            pair: "state2Index1",
            authorityEpoch: rig.lane.authorityEpoch,
            baseline: { identity: opened, value: "Spec one" },
            identity: opened,
            destinationChain: null,
          },
        },
      ]);
    });

    it("closes and sends nothing when the same row returns under a new authority epoch", async () => {
      const computer = holdRenames();
      await startEditing(editor);

      act(() => rig.lane.changeAuthorityEpoch("creation-c91e"));

      await waitFor(() => expect(editor.input()).toBeNull());
      act(() => rig.serveCurrentEpoch());
      await confirmed();
      await settle();
      expect(editor.input()).toBeNull();
      expect(writeStates()).toEqual([]);
      expect(computer.sent).toEqual([]);
    });

    it("opens nothing when a rename is refused after the same row returns under a new authority epoch", async () => {
      const computer = holdRenames();
      await sendDraft(editor, computer);

      act(() => rig.lane.changeAuthorityEpoch("creation-c91e"));
      act(() => rig.serveCurrentEpoch());
      await confirmed();
      act(() => computer.reply("refused"));
      await settle();

      expect(editor.input()).toBeNull();
      expect(computer.sent).toEqual([SENT]);
    });

    it("offers no rename of an artifact the index answers as gone, and offers it again once that answer is from before a hold", async () => {
      mount(editor, ARTIFACT_TILE);
      await editor.title();
      await confirmed();
      act(() => {
        if (editor === phoneBar) rig.lane.forget(["a-1"]);
        else rig.lane.remove([markerOf("a-1")]);
      });
      await confirmed();

      if (editor === desktop) {
        fireEvent.contextMenu(await editor.title());
        const item = await screen.findByRole("menuitem", {
          name: "Edit Title",
        });
        expect(item.getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(item);
      } else {
        // An editor that opens and closes at once leaves nothing to see.
        expect(await startedEditors(editor)).toBe(0);
      }
      expect(editor.input()).toBeNull();

      act(() => rig.lane.setIndexConfirmed(false));
      act(() => {
        rig.lane.setIndexConfirmed(true);
        rig.lane.session.hold();
      });
      expect(activeIndex()?.pinAnswerConfirmed("a-1")).toBe(false);
      if (editor === desktop) {
        const item = screen.getByRole("menuitem", { name: "Edit Title" });
        expect(item.getAttribute("aria-disabled")).not.toBe("true");
        fireEvent.click(item);
      } else {
        await editor.start();
      }
      await waitFor(() => expect(editor.input()).not.toBeNull());
    });

    it("opens nothing when the write expires without an answer", async () => {
      const computer = holdRenames();
      await sendDraft(editor, computer);
      vi.useFakeTimers({ shouldAdvanceTime: true });

      act(() => computer.reply("outcomeUnknown"));
      await act(() => vi.advanceTimersByTimeAsync(UNANSWERED_WRITE_MS));
      await settle();

      expect(writeStates()).toEqual(["superseded"]);
      expect(editor.input()).toBeNull();
    });
  },
);

/** The task reads no index lane: its records lane lists every artifact. */
async function mountOnWholeList(editor: Editor): Promise<void> {
  disposeIndexLaneRig();
  rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: false });
  const previous = getEpicRuntimeWorkerFactoryOverride();
  restoreWorker = () => __setEpicRuntimeWorkerFactoryForTests(previous);
  const tasks: LaneSessionDriver[] = [];
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const task = createLaneSessionDriver({
      unaries: absentLaneUnaries(),
      onLanesOpened: () => tasks.push(task),
    });
    return createInProcessEpicRuntimeWorker(task.factories).createWorker();
  });
  render(<WholeList>{editor.surface(ARTIFACT_TILE)}</WholeList>, {
    wrapper: rig.Wrapper,
  });
  await waitFor(() => expect(tasks).not.toHaveLength(0));
  await act(async () => {
    tasks[0].serve(
      laneTask({
        artifactRecords: [
          laneArtifactRecord({
            kind: "spec",
            id: "a-1",
            title: "Spec one",
            parentId: null,
            revision: 1,
          }),
        ],
      }),
    );
    await Promise.resolve();
  });
  await waitFor(() =>
    expect(openTask?.store.getState().permissionRole).toBe("editor"),
  );
  await editor.title();
}

/** Draws `children` once the task is open, with no index to wait for. */
function WholeList(props: { readonly children: ReactNode }): ReactNode {
  const task = useMaybeOpenEpicHandle();
  useLayoutEffect(() => {
    if (task !== null) openTask = task;
  }, [task]);
  return (
    <TooltipProvider>
      <button type="button" data-testid="elsewhere">
        Elsewhere
      </button>
      {task === null ? null : props.children}
    </TooltipProvider>
  );
}

async function startOnWholeList(editor: Editor): Promise<HTMLElement> {
  await editor.start();
  const input = await waitFor(() => {
    const found = editor.input();
    expect(found).not.toBeNull();
    return found;
  });
  if (input === null) throw new Error("no editor");
  fireEvent.change(input, { target: { value: "Local draft" } });
  return input;
}

describe.each([phoneBar, phoneHeader])(
  "renaming an artifact of a whole-list task from $name while its rename is out",
  (editor) => {
    it("opens an editor, sends no second rename, and returns on that draft", async () => {
      const computer = holdRenames();
      await mountOnWholeList(editor);
      pressEnter(await startOnWholeList(editor));
      await waitFor(() => expect(computer.sent).toEqual([SENT]));

      const second = await startOnWholeList(editor);
      fireEvent.change(second, { target: { value: "Second draft" } });
      pressEnter(second);
      expect(editor.input()).toBeNull();
      expect(computer.sent).toEqual([SENT]);

      await waitFor(() => expect(editor.input()).not.toBeNull());
      expect(editor.input()).toHaveProperty("value", "Second draft");
      expect(computer.sent).toEqual([SENT]);
    });
  },
);

describe("renaming from a tab opened on a whole list that becomes paged", () => {
  it("sends nothing and keeps the draft while there is no index to ask", async () => {
    const computer = holdRenames();
    await mountOnWholeList(desktop);
    const input = await startOnWholeList(desktop);

    act(() =>
      openTask?.store.setState((state) => ({
        artifactRecordMode:
          state.artifactRecordMode === null
            ? null
            : { ...state.artifactRecordMode, pair: "state2Index1" },
      })),
    );
    expect(openTask?.store.getState().artifactRecordMode?.pair).toBe(
      "state2Index1",
    );
    expect(activeIndex()).toBeNull();
    pressEnter(input);

    expect(desktop.input()).toBe(input);
    expect(input).toHaveProperty("value", "Local draft");
    expect(writeStates()).toEqual([]);
    expect(computer.sent).toEqual([]);
  });
});

describe("renaming a terminal from its tab during a hold", () => {
  it("renames it as before", async () => {
    mount(desktop, TERMINAL_TILE);
    const tab = await screen.findByTestId(
      `tab-item-${TERMINAL_TILE.instanceId}`,
    );
    // A terminal asks for no pin, so there is only the index to wait for.
    await waitFor(() => expect(activeIndex()).not.toBeNull());
    act(() => rig.lane.setIndexConfirmed(false));
    expect(activeIndex()).toBeNull();

    fireEvent.contextMenu(tab);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Edit Title" }),
    );
    const input = await screen.findByRole("textbox", {
      name: "Edit tab title",
    });
    fireEvent.change(input, { target: { value: "Build shell" } });
    pressEnter(input);

    expect(terminalRenames.sent).toEqual([
      { sessionId: "session-1", title: "Build shell" },
    ]);
  });
});
