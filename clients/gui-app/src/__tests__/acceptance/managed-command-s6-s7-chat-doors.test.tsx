/**
 * Independent acceptance suite — S6 and the shell-output doors: the chat-side surfaces.
 *
 * The chat's running work is the running subset of the set the chat's own
 * stream carries — running commands owned by THIS chat
 * appear as rows of the chat's Background panel, leave as soon as a later set
 * stops naming them as running, and click through to the output window. The
 * queued-delivery chip and the resume divider are the doors: they
 * open or focus the shell's
 * output window, the divider's terminal copy names the Shell entity (a
 * kind-only "monitor" trigger is the harness's own tool and keeps that name),
 * and one shell never has two windows.
 *
 * Expected behavior derives from the records only. Real stores, registry,
 * stream mount and canvas store; frames and triggers are authored through the
 * wire/persistence schemas so every fixture is one a host could have sent.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BackgroundItemsPanel } from "@/components/chat/chat-background-items-panel";
import { ManagedCommandBadge } from "@/components/chat/queued-message-surface";
import { AutonomousResumeSegment } from "@/components/chat/segments/autonomous-resume-segment";
import { ChatTranscriptProvider } from "@/components/chat/chat-transcript-context";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { type EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findOpenArtifactInTab } from "@/stores/epics/canvas/canvas-selectors";
import { findPaneById } from "@/stores/epics/canvas/tile-tree";
import {
  disposeManagedCommandChatSessions,
  installManagedCommandChatSession,
  type ManagedCommandChatSessionStub,
} from "@/stores/managed-commands/test-support/managed-command-chat-session";
import { chatSubscribeServerFrameSchema } from "@traycer/protocol/host/agent/gui/subscribe";
import { managedCommandSchema } from "@traycer/protocol/host/managed-command/unary-schemas";
import type { ManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import { autonomousResumeTriggerSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import type { AutonomousResumeTrigger } from "@traycer/protocol/persistence/epic/content-blocks";

const mocks = vi.hoisted(() => ({
  methodSupport: { value: "supported" },
}));

// The Background panel's managed rows carry the same lifecycle actions the
// chat's Shells menu does, so this suite fakes the one boundary behind them:
// the RPCs. What the rows render and where they lead is still real.
vi.mock(
  "@/hooks/managed-command/use-managed-command-lifecycle-mutations",
  () => ({
    useManagedCommandStart: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandStop: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandStopAll: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandStopAllIsPending: () => false,
    useManagedCommandDelete: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandConfigureIsPending: () => false,
    useManagedCommandRelaunchOnHostRestart: (
      _target: unknown,
      streamed: { relaunchOnHostRestart: boolean },
    ) => streamed.relaunchOnHostRestart,
    useManagedCommandConfigure: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandDeliverHeld: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandDeliverHeldIsPending: () => false,
  }),
);

vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => null,
  useStreamMethodSupport: () => mocks.methodSupport.value,
  useStreamMethodSchemaVersion: () => null,
}));

const EPIC_ID = "epic-s6";
const TAB_ID = "tab-s6";
const HOST_ID = "host-1";
const CHAT_A = "chat-a";
const CHAT_B = "chat-b";
const T0 = 1_722_000_000_000;

const noopEpicStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

let epicHandle: OpenedStoreForTest | null = null;

/**
 * One live chat session per chat under test: the commands ride each chat's own
 * `chat.subscribe` stream now, so "another chat's monitor" is a fact about a
 * different stream rather than a field this one filters on.
 */
const chatSessions = new Map<string, ManagedCommandChatSessionStub>();

function chatSession(chatId: string): ManagedCommandChatSessionStub {
  const existing = chatSessions.get(chatId);
  if (existing !== undefined) return existing;
  const created = installManagedCommandChatSession({
    epicId: EPIC_ID,
    chatId,
    hostId: HOST_ID,
  });
  chatSessions.set(chatId, created);
  return created;
}

function makeCommand(over: Partial<ManagedCommand>): ManagedCommand {
  return managedCommandSchema.parse({
    id: "cmd-default",
    monitoring: true,
    description: "deploy watcher",
    command: "tail -f deploy.log",
    cwd: "/work/repo",
    cadence: { debounceMs: 500, maxWaitMs: 15_000, throttleMs: 5_000 },
    status: { state: "running", pid: 4410, startedAtMs: T0 },
    chatId: CHAT_A,
    relaunchOnHostRestart: false,
    createdAtMs: T0,
    updatedAtMs: T0,
    ...over,
  });
}

/**
 * A chat's whole set, authored through the wire schema so each fixture is
 * exactly what the host would deliver. There is no per-command delta on this
 * stream: every change re-sends the set.
 */
function emitCommands(
  commands: readonly ManagedCommand[],
  chatId: string,
): void {
  const frame = chatSubscribeServerFrameSchema.parse({
    kind: "managedCommandsChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId,
    managedCommands: commands,
  });
  if (frame.kind !== "managedCommandsChanged") {
    throw new Error("unreachable");
  }
  act(() => {
    chatSession(chatId).setCommands(frame.managedCommands);
  });
}

/**
 * Triggers are persisted chat state: authoring them through the persistence
 * schema means each fixture is exactly what a chat replay would hand the
 * renderer — including the defaulted keys an old host would have stripped.
 */
function makeTrigger(
  over: Partial<AutonomousResumeTrigger>,
): AutonomousResumeTrigger {
  return autonomousResumeTriggerSchema.parse({
    kind: "monitor",
    title: "deploy watcher",
    status: "completed",
    summary: "",
    blockId: "blk-1",
    ...over,
  });
}

function renderInChatContext(children: React.ReactNode): void {
  epicHandle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    // The factories go to the COMPOSITION now, not the store:
    // `createOpenEpicStore` stopped constructing a runtime, so a
    // suite that used to hand it a `streamClientFactory` has nothing
    // to hand it. `handle.doc` still resolves because this harness
    // builds the runtime in THIS thread.
    factories: {
      streamClientFactory: noopEpicStreamClientFactory,
      laneSelection: null,
    },
    // Explicit: `null` means this suite never writes, so a write in
    // one that said so fails rather than resolving quietly.
    writeCommand: null,
  });
  render(
    <TabHostProvider hostId={HOST_ID}>
      <EpicSessionContext.Provider value={epicHandle}>
        <TooltipProvider>{children}</TooltipProvider>
      </EpicSessionContext.Provider>
    </TabHostProvider>,
  );
}

/**
 * Same providers as `renderInChatContext`, plus the transcript identity a
 * segment's presence read needs to tell "this chat's own set has spoken" from
 * "no chat is bound here at all". Only the tests that exercise presence
 * (remote-vs-local, cloned-onto-its-own-host, shallow-parsed) need this; every
 * other door test renders without a bound chat, where presence is always
 * `unknown` and no door ever reads as deleted.
 */
function renderInOwnedChatContext(children: React.ReactNode): void {
  renderInChatContext(
    <ChatTranscriptProvider
      value={{ chatId: CHAT_A, hostId: HOST_ID, payerHostId: HOST_ID }}
    >
      {children}
    </ChatTranscriptProvider>,
  );
}

/**
 * The chat's Background panel, which is where a running monitor or shell shows
 * up now. It is a drawer that starts closed, so opening it is part of reaching
 * the rows under test; `items` stays empty because every S6 assertion is about
 * the managed rows the panel joins in, not the harness work beside them.
 */
function renderBackgroundPanelInChat(alongside: React.ReactNode): void {
  renderInChatContext(
    <>
      <BackgroundItemsPanel
        items={[]}
        epicId={EPIC_ID}
        chatId={CHAT_A}
        viewTabId={TAB_ID}
        canAct
        readOnly={false}
        pendingStopTaskIds={new Set()}
        stopAllPending={false}
        sessionStopPending={false}
        turnActive={false}
        scrollRegionMaxHeightClass="max-h-96"
        separated={false}
        onItemClick={() => undefined}
        onStopItem={() => null}
        onStopAll={() => null}
        onStopSession={() => null}
      />
      {alongside}
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: /Background/ }));
}

/**
 * The instance id the pane is currently holding as its PREVIEW tab, if any -
 * the one an italic tab title and the next preview's eviction both read.
 */
function previewInstanceIdFor(tabId: string, paneId: string): string | null {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) return null;
  const pane = findPaneById(canvas.root, paneId);
  return pane === null ? null : pane.previewTabId;
}

/** Panes across the whole canvas currently holding this command's window. */
function openWindowCountFor(commandId: string): number {
  const canvasByTabId = useEpicCanvasStore.getState().canvasByTabId;
  return Object.values(canvasByTabId).reduce((count, canvas) => {
    const tiles = Object.values(canvas?.tilesByInstanceId ?? {});
    return (
      count +
      tiles.filter((ref) => ref !== undefined && ref.id === commandId).length
    );
  }, 0);
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.setState({
    tabsById: { [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Epic" } },
    openTabOrder: [TAB_ID],
    activeTabId: TAB_ID,
  });
  mocks.methodSupport.value = "supported";
});

afterEach(() => {
  cleanup();
  chatSessions.clear();
  disposeManagedCommandChatSessions();
  epicHandle?.dispose();
  epicHandle = null;
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  vi.clearAllMocks();
});

/** The host the open output window for `commandId` is pinned to. */
function openWindowHostFor(commandId: string): string | null {
  const found = findOpenArtifactInTab(TAB_ID, commandId);
  if (found === null) return null;
  const ref =
    useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.tilesByInstanceId[
      found.instanceId
    ];
  return ref === undefined || ref.type !== "managed-command-output"
    ? null
    : ref.hostId;
}

describe("S6 · running work in the chat's Background panel", () => {
  it("S6a: shows only THIS chat's running commands, kind-explicit, and none of another chat's or terminal ones", () => {
    renderBackgroundPanelInChat(null);
    emitCommands(
      [
        makeCommand({ id: "cmd-mine-running", description: "deploy watcher" }),
        makeCommand({
          id: "cmd-mine-done",
          monitoring: false,
          description: "db migration",
          status: {
            state: "exited",
            exitCode: 0,
            signal: null,
            exitedAtMs: T0,
          },
        }),
      ],
      CHAT_A,
    );
    emitCommands(
      [
        makeCommand({
          id: "cmd-theirs-running",
          chatId: CHAT_B,
          description: "other watcher",
        }),
      ],
      CHAT_B,
    );

    const mine = screen.getByTestId(
      "managed-command-background-row-cmd-mine-running",
    );
    expect(mine.textContent).toContain("Monitor · deploy watcher");
    expect(
      screen.queryByTestId("managed-command-background-row-cmd-theirs-running"),
    ).toBeNull();
    expect(
      screen.queryByTestId("managed-command-background-row-cmd-mine-done"),
    ).toBeNull();
  });

  it("S6b: rows appear and disappear as the set is re-sent — removed the moment the command reaches a terminal state", () => {
    renderBackgroundPanelInChat(null);
    emitCommands([], CHAT_A);
    expect(
      screen.queryByTestId("managed-command-background-row-cmd-live"),
    ).toBeNull();

    emitCommands(
      [makeCommand({ id: "cmd-live", description: "fresh watcher" })],
      CHAT_A,
    );
    expect(
      screen.getByTestId("managed-command-background-row-cmd-live"),
    ).toBeTruthy();

    emitCommands(
      [
        makeCommand({
          id: "cmd-live",
          description: "fresh watcher",
          status: {
            state: "exited",
            exitCode: 1,
            signal: null,
            exitedAtMs: T0 + 1,
          },
          updatedAtMs: T0 + 1,
        }),
      ],
      CHAT_A,
    );
    expect(
      screen.queryByTestId("managed-command-background-row-cmd-live"),
    ).toBeNull();
  });

  it("S6c: clicking a background row opens the command's output window", () => {
    renderBackgroundPanelInChat(null);
    emitCommands([makeCommand({ id: "cmd-door" })], CHAT_A);

    fireEvent.click(
      screen.getByTestId("managed-command-background-row-cmd-door"),
    );
    expect(findOpenArtifactInTab(TAB_ID, "cmd-door")).not.toBeNull();
  });
});

describe("S7 · doors", () => {
  it("S7a: the queued-delivery chip names the shell and opens the output window", () => {
    renderInChatContext(
      <ManagedCommandBadge
        commandId="cmd-chip"
        monitoring={false}
        hostId={null}
      />,
    );
    const badge = screen.getByTestId("queued-managed-command-badge");
    expect(badge.textContent).toContain("Shell output");

    fireEvent.click(badge);
    expect(findOpenArtifactInTab(TAB_ID, "cmd-chip")).not.toBeNull();
  });

  it("S7b: a chip from a build that recorded no monitor flag still names the shell", () => {
    renderInChatContext(
      <ManagedCommandBadge
        commandId="cmd-old"
        monitoring={null}
        hostId={null}
      />,
    );
    const badge = screen.getByTestId("queued-managed-command-badge");
    expect(badge.textContent).toContain("Shell output");
    // Only the glyph waits on the flag - it is not guessed either way.
    expect(badge.querySelector("[data-monitor-icon]")).toBeNull();
  });

  it("S7c: the divider names the shell by its monitor state", () => {
    renderInChatContext(
      <AutonomousResumeSegment
        variant="card"
        ending={null}
        folded={[]}
        triggers={[
          makeTrigger({
            blockId: "blk-quiet",
            title: "db migration",
            status: "completed",
            managedCommand: {
              commandId: "cmd-quiet",
              monitoring: false,
              hostId: null,
            },
          }),
          makeTrigger({
            blockId: "blk-watcher",
            title: "deploy watcher",
            status: "failed",
            managedCommand: {
              commandId: "cmd-watcher",
              monitoring: true,
              hostId: null,
            },
          }),
        ]}
      />,
    );
    expect(screen.getByText("Shell completed")).toBeTruthy();
    expect(screen.getByText("Monitor failed")).toBeTruthy();
  });

  it("S7d: the divider is a door — Open in tab opens the named shell's window", () => {
    renderInChatContext(
      <AutonomousResumeSegment
        variant="card"
        ending={null}
        folded={[]}
        triggers={[
          makeTrigger({
            blockId: "blk-door",
            managedCommand: {
              commandId: "cmd-divider",
              monitoring: true,
              hostId: null,
            },
          }),
        ]}
      />,
    );
    const door = screen.getByTestId("resume-managed-command-door-blk-door");
    // The same Open-in-Tab affordance every other shell surface offers, rather
    // than this divider's own words for it.
    expect(door.getAttribute("aria-label")).toBe("Open in tab");
    fireEvent.click(door);
    expect(findOpenArtifactInTab(TAB_ID, "cmd-divider")).not.toBeNull();
    // No host of its own (a shell this host runs, or a divider written before
    // the field): the window is pinned to the tab's host, as it always was.
    expect(openWindowHostFor("cmd-divider")).toBe(HOST_ID);
  });

  it("S7e: a kind-only monitor trigger keeps the harness tool's name, and gets no dead door", () => {
    renderInChatContext(
      <AutonomousResumeSegment
        variant="card"
        ending={null}
        folded={[]}
        triggers={[
          makeTrigger({ blockId: "blk-legacy", managedCommand: null }),
        ]}
      />,
    );
    // No `managedCommand` block means this is NOT a Traycer shell: the live
    // producer of kind-only "monitor" triggers is Claude Code's own Monitor
    // tool, which keeps its real name.
    expect(screen.getByText("Monitor completed")).toBeTruthy();
    expect(
      screen.queryByTestId("resume-managed-command-door-blk-legacy"),
    ).toBeNull();
  });

  it("S7f: a still-running producer's divider says so instead of inventing a terminal outcome", () => {
    renderInChatContext(
      <AutonomousResumeSegment
        variant="card"
        ending={null}
        folded={[]}
        triggers={[
          makeTrigger({
            blockId: "blk-live",
            live: true,
            managedCommand: {
              commandId: "cmd-live",
              monitoring: true,
              hostId: null,
            },
          }),
        ]}
      />,
    );
    // A watching shell gets the concise monitor label from its kind and
    // identity, including while the producer is still active.
    expect(screen.getByText("Monitor update")).toBeTruthy();
    expect(screen.queryByText(/completed|failed|stopped/)).toBeNull();
  });

  it("S7g: one window per shell — every door and a second press converge on a single pane", () => {
    renderBackgroundPanelInChat(
      <ManagedCommandBadge commandId="cmd-one" monitoring hostId={null} />,
    );
    emitCommands(
      [makeCommand({ id: "cmd-one", description: "solo watcher" })],
      CHAT_A,
    );

    fireEvent.click(screen.getByTestId("queued-managed-command-badge"));
    expect(openWindowCountFor("cmd-one")).toBe(1);

    // A different door for the same command focuses the existing window.
    fireEvent.click(
      screen.getByTestId("managed-command-background-row-cmd-one"),
    );
    expect(openWindowCountFor("cmd-one")).toBe(1);

    // And the same door twice does not stack a second pane either.
    fireEvent.click(screen.getByTestId("queued-managed-command-badge"));
    expect(openWindowCountFor("cmd-one")).toBe(1);
  });

  it("S7h: a door opens a PREVIEW tab, and the next shell replaces it", () => {
    renderBackgroundPanelInChat(null);
    emitCommands(
      [makeCommand({ id: "cmd-first" }), makeCommand({ id: "cmd-second" })],
      CHAT_A,
    );

    fireEvent.click(
      screen.getByTestId("managed-command-background-row-cmd-first"),
    );
    const first = findOpenArtifactInTab(TAB_ID, "cmd-first");
    expect(first).not.toBeNull();
    if (first === null) throw new Error("first window never opened");
    // Every door here is a glance, so the strip holds it as a preview rather
    // than keeping a log tab nobody asked for.
    expect(previewInstanceIdFor(TAB_ID, first.paneId)).toBe(first.instanceId);

    fireEvent.click(
      screen.getByTestId("managed-command-background-row-cmd-second"),
    );
    const second = findOpenArtifactInTab(TAB_ID, "cmd-second");
    expect(second).not.toBeNull();
    if (second === null) throw new Error("second window never opened");
    expect(previewInstanceIdFor(TAB_ID, second.paneId)).toBe(second.instanceId);
    // Standard preview eviction: the glance the reader moved on from goes.
    expect(findOpenArtifactInTab(TAB_ID, "cmd-first")).toBeNull();
  });

  it("S7i: a divider for a shell on another host opens the window on THAT host, and one without a host reads as deleted", () => {
    renderInOwnedChatContext(
      <AutonomousResumeSegment
        variant="card"
        ending={null}
        folded={[]}
        triggers={[
          makeTrigger({
            blockId: "blk-remote",
            managedCommand: {
              commandId: "cmd-remote",
              monitoring: true,
              hostId: "host-far",
            },
          }),
          makeTrigger({
            blockId: "blk-local",
            managedCommand: {
              commandId: "cmd-local",
              monitoring: true,
              hostId: null,
            },
          }),
        ]}
      />,
    );
    // The owner chat has spoken and knows neither shell.
    act(() => {
      chatSession(CHAT_A).setConnectionStatus("open");
    });
    emitCommands([], CHAT_A);

    // A local divider is judged by THIS chat's own set: the owner has spoken
    // and named nothing, so the deletion gate applies.
    const localDoor = screen.getByTestId(
      "resume-managed-command-door-blk-local",
    );
    expect(localDoor.getAttribute("aria-disabled")).toBe("true");

    // A remote shell is never in this host's set, so its presence is not
    // judged here (only its own host could answer, and this tab is not bound
    // to it): the door stays open, and opens on the shell's host.
    const remoteDoor = screen.getByTestId(
      "resume-managed-command-door-blk-remote",
    );
    expect(remoteDoor.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(remoteDoor);
    expect(openWindowHostFor("cmd-remote")).toBe("host-far");
  });

  it("S7i2: a present local shell's divider opens on the tab's host", () => {
    renderInOwnedChatContext(
      <AutonomousResumeSegment
        variant="card"
        ending={null}
        folded={[]}
        triggers={[
          makeTrigger({
            blockId: "blk-local",
            managedCommand: {
              commandId: "cmd-local",
              monitoring: true,
              hostId: null,
            },
          }),
        ]}
      />,
    );
    emitCommands([makeCommand({ id: "cmd-local" })], CHAT_A);

    const localDoor = screen.getByTestId(
      "resume-managed-command-door-blk-local",
    );
    expect(localDoor.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(localDoor);
    expect(openWindowHostFor("cmd-local")).toBe(HOST_ID);
  });

  it("S7i3: a divider cloned onto the shell's own host is not judged by this chat's own set", () => {
    // Chat A got a digest for its shell on host B, then was cloned onto B.
    // The copied divider's explicit `hostId: B` equals the clone's transcript
    // host, but the clone's own set never lists that shell - the source chat
    // on host B owns it, not this one.
    renderInOwnedChatContext(
      <AutonomousResumeSegment
        variant="card"
        ending={null}
        folded={[]}
        triggers={[
          makeTrigger({
            blockId: "blk-cloned",
            managedCommand: {
              commandId: "cmd-cloned",
              monitoring: true,
              hostId: HOST_ID,
            },
          }),
        ]}
      />,
    );
    act(() => {
      chatSession(CHAT_A).setConnectionStatus("open");
    });
    emitCommands([], CHAT_A);

    const clonedDoor = screen.getByTestId(
      "resume-managed-command-door-blk-cloned",
    );
    expect(clonedDoor.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(clonedDoor);
    expect(openWindowHostFor("cmd-cloned")).toBe(HOST_ID);
  });

  it("S7i4: an older host's shallow-parsed body normalizes an absent hostId to local, not remote", () => {
    // The shallow snapshot path (`isStructuralRecord` /
    // `z.custom<Message>(isStructuralRecord)` in
    // `protocol/src/host/agent/gui/subscribe.ts`) validates a message body
    // structurally, so a key an older host never wrote - `managedCommand.hostId`
    // - is `undefined` at runtime although the deep schema types it as
    // `string | null`. Before normalization, `undefined !== null` made a
    // deleted local shell's divider look remote and re-enabled it.
    const trigger = makeTrigger({
      blockId: "blk-shallow",
      managedCommand: {
        commandId: "cmd-shallow",
        monitoring: true,
        hostId: null,
      },
    });
    if (trigger.managedCommand === null) {
      throw new Error("expected a managedCommand block");
    }
    const { hostId: _hostId, ...withoutHost } = trigger.managedCommand;
    const shallowTrigger = z
      .custom<AutonomousResumeTrigger>(
        (value) => typeof value === "object" && value !== null,
      )
      .parse({ ...trigger, managedCommand: withoutHost });

    renderInOwnedChatContext(
      <AutonomousResumeSegment
        variant="card"
        ending={null}
        folded={[]}
        triggers={[shallowTrigger]}
      />,
    );
    act(() => {
      chatSession(CHAT_A).setConnectionStatus("open");
    });
    emitCommands([], CHAT_A);

    const door = screen.getByTestId("resume-managed-command-door-blk-shallow");
    expect(door.getAttribute("aria-disabled")).toBe("true");
  });

  it("S7j: the queued chip for a shell on another host opens the window on that host", () => {
    renderInChatContext(
      <ManagedCommandBadge
        commandId="cmd-queued-remote"
        monitoring
        hostId="host-far"
      />,
    );
    fireEvent.click(screen.getByTestId("queued-managed-command-badge"));
    expect(openWindowHostFor("cmd-queued-remote")).toBe("host-far");
  });
});
