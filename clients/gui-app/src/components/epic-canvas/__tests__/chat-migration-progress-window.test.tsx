import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import type { EpicStatusTransitionFrame } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { ChatMigrationProgressWindow } from "@/components/epic-canvas/chat-migration-progress-window";
import { ChatMigrationRow } from "@/components/epic-canvas/chat-migration-row";
import { CHAT_MIGRATION_RUN_SHOW_AFTER_MS } from "@/components/epic-canvas/use-chat-migration-run";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  openLaneRig,
  type LaneRig,
} from "@/stores/epics/open-epic/test-support/lane-arm-rig";

// The progress window and the row, over a real task store driven by the status
// lane's frames: the window opens only for a run that is still going after a
// second, closes on its own or by hand, and never comes back for the run once
// closed by hand. The row says the same while the run is shown, window or not.
//
// The module state (the runs first seen, the runs closed by hand) outlives a
// test, so every test names its own host process (`generation`).

const HOST_ID = "progress-window-host";
const EPOCH = "progress-window-epoch";
const TITLE = "Updating this task's chats";
const SENTENCE = "This task's chats are still being updated.";
const STILL_USABLE = "The task is still usable.";
const SHOW_AFTER = CHAT_MIGRATION_RUN_SHOW_AFTER_MS;
const REAL_SET_TIMEOUT = globalThis.setTimeout;
const REAL_CLEAR_TIMEOUT = globalThis.clearTimeout;

type ResultFrame = Extract<
  EpicStatusTransitionFrame,
  { readonly kind: "chatMigrationResult" }
>;

let rig: LaneRig;
let generation = "";
let generations = 0;
let seq = 0;

async function openTask(): Promise<void> {
  generations += 1;
  generation = `progress-window-generation-${String(generations)}`;
  rig = openLaneRig({ unaries: { ...absentLaneUnaries() } });
  handleHostIds.set(rig.handle, HOST_ID);
  recordNegotiatedHostManifest(HOST_ID, {
    "epic.retryChatMigration": { major: 1, minor: 0 },
  });
  rig.openLaneSockets();
  rig.deliverChatMigrationSnapshot(EPOCH, generation);
  rig.deliverStateSnapshot(EPOCH, "cold", 1);
  await act(() => rig.handle.flush());
}

async function deliver(overrides: Partial<ResultFrame>): Promise<void> {
  seq += 1;
  rig.deliverStatusTransition({
    kind: "chatMigrationResult",
    authorityEpoch: EPOCH,
    generation,
    seq,
    runId: 1,
    quiet: false,
    outcome: "updating",
    reason: null,
    kindlessAreUpdating: true,
    chatCreateReadiness: "ready",
    uncheckedChatIds: [],
    setAsideChatIds: [],
    hasBinaryPayload: false,
    counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
    ...overrides,
  });
  await act(() => rig.handle.flush());
}

/** A snapshot of the same host process, and the restatement the host follows it with. */
async function resnapshotAndRestate(
  restated: Partial<ResultFrame>,
): Promise<void> {
  rig.deliverChatMigrationSnapshot(EPOCH, generation);
  await act(() => rig.handle.flush());
  await deliver(restated);
}

async function elapse(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    // A zero-delay timer runs on the real clock.
    await new Promise<void>((resolve) => {
      REAL_SET_TIMEOUT(resolve, 0);
    });
  });
}

function task(props: {
  readonly window: boolean;
  readonly row: boolean;
  readonly beside?: ReactNode;
}): ReactNode {
  return (
    <EpicSessionContext value={rig.handle}>
      {props.window ? <ChatMigrationProgressWindow /> : null}
      {props.row ? <ChatMigrationRow /> : null}
      {props.beside ?? null}
    </EpicSessionContext>
  );
}

function windowOf(): HTMLElement | null {
  return screen.queryByTestId("chat-migration-progress-window");
}

function rowState(): string | null {
  return (
    screen.queryByTestId("chat-migration-row")?.getAttribute("data-state") ??
    null
  );
}

function closeWithTheX(): void {
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
  });
}

/**
 * The rig's `flush()` waits on `setTimeout(resolve, 0)`, so it needs a clock
 * that runs. The one second is faked: a timer with a delay is, a zero-delay
 * one is not.
 */
function runZeroDelayTimersForReal(): void {
  const fakedSet = globalThis.setTimeout;
  const fakedClear = globalThis.clearTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, delay) =>
    delay === undefined || delay === 0
      ? REAL_SET_TIMEOUT(callback, 0)
      : fakedSet(callback, delay),
  );
  vi.spyOn(globalThis, "clearTimeout").mockImplementation((id) => {
    REAL_CLEAR_TIMEOUT(id);
    fakedClear(id);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  runZeroDelayTimersForReal();
  useDesktopDialogStore.setState({ reportIssueAvailable: true });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the progress window", () => {
  it("the second window stands back for a lesson word and opens again after that word ends", async () => {
    await openTask();
    render(task({ window: true, row: true }));

    await deliver({ runId: 1 });
    await elapse(SHOW_AFTER);
    expect(windowOf()).not.toBeNull();

    act(() => rig.handle.store.setState({ lesson: { state: "pending" } }));
    expect(windowOf()).toBeNull();
    expect(rowState()).toBe("updating");

    act(() => rig.handle.store.setState({ lesson: null }));
    await elapse(0);
    expect(windowOf()).not.toBeNull();
  });

  it("never opens, and the row never changes, for a run that ends before a second", async () => {
    await openTask();
    await deliver({ seq: 1, runId: 1, outcome: "waiting-for-next-open" });
    render(task({ window: true, row: true }));
    expect(rowState()).toBe("waiting");

    await deliver({ runId: 2 });
    await elapse(SHOW_AFTER - 1);
    expect(windowOf()).toBeNull();
    expect(rowState()).toBe("waiting");
    await deliver({ runId: 2, outcome: "done" });
    await elapse(SHOW_AFTER * 3);

    expect(windowOf()).toBeNull();
    expect(screen.queryByTestId("chat-migration-updating")).toBeNull();
    expect(rowState()).toBeNull();
  });

  it("opens when the run has gone on for a second, titled and worded, with the row saying updating too", async () => {
    await openTask();
    render(task({ window: true, row: true }));

    await deliver({ runId: 1 });
    await elapse(SHOW_AFTER - 1);
    expect(windowOf()).toBeNull();
    expect(rowState()).toBeNull();
    await elapse(1);

    const dialog = windowOf();
    if (dialog === null) throw new Error("the window should be open");
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(screen.getByText(TITLE)).not.toBeNull();
    expect(dialog.textContent).toContain(`${SENTENCE} ${STILL_USABLE}`);
    expect(rowState()).toBe("updating");
    expect(screen.getByTestId("chat-migration-row").textContent).toContain(
      SENTENCE,
    );
  });

  it("closes by itself on a done frame, and the row then shows the result", async () => {
    await openTask();
    render(task({ window: true, row: true }));
    await deliver({ runId: 1 });
    await elapse(SHOW_AFTER);
    expect(windowOf()).not.toBeNull();

    await deliver({
      runId: 1,
      outcome: "done",
      counts: { labelled: 5, unchecked: 2, setAside: 0, waiting: 0 },
    });

    expect(windowOf()).toBeNull();
    expect(rowState()).toBe("leftovers");
    expect(screen.getByTestId("chat-migration-row").textContent).toContain(
      "2 chats couldn't be checked.",
    );
    expect(screen.queryByTestId("chat-migration-updating")).toBeNull();
  });

  it.each([
    {
      how: "the X",
      close: closeWithTheX,
    },
    {
      how: "Escape",
      close: () => {
        act(() => {
          fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
        });
      },
    },
  ])(
    "closed with $how, it stays closed for that run after a snapshot and its restatement, and the row keeps saying updating",
    async ({ close }) => {
      await openTask();
      render(task({ window: true, row: true }));
      await deliver({ runId: 1 });
      await elapse(SHOW_AFTER);
      expect(windowOf()).not.toBeNull();

      close();
      expect(windowOf()).toBeNull();
      expect(rowState()).toBe("updating");

      await resnapshotAndRestate({ runId: 1, seq: 1 });
      await elapse(SHOW_AFTER * 3);

      expect(windowOf()).toBeNull();
      expect(rowState()).toBe("updating");
    },
  );

  it("closed by hand, it stays closed for that run after a remount, and the row keeps saying updating", async () => {
    await openTask();
    const mounted = render(task({ window: true, row: true }));
    await deliver({ runId: 1 });
    await elapse(SHOW_AFTER);
    closeWithTheX();
    mounted.unmount();

    render(task({ window: true, row: true }));
    await elapse(SHOW_AFTER * 3);

    expect(windowOf()).toBeNull();
    expect(rowState()).toBe("updating");
  });

  it("a new run opens it again after the one closed by hand has ended", async () => {
    await openTask();
    render(task({ window: true, row: true }));
    await deliver({ runId: 1 });
    await elapse(SHOW_AFTER);
    closeWithTheX();
    await deliver({ runId: 1, outcome: "done" });
    expect(rowState()).toBeNull();

    await deliver({ runId: 2 });
    await elapse(SHOW_AFTER - 1);
    expect(windowOf()).toBeNull();
    await elapse(1);

    expect(windowOf()).not.toBeNull();
    expect(rowState()).toBe("updating");
  });

  it("a run of another host process opens it again, even under the same run id", async () => {
    await openTask();
    const mounted = render(task({ window: true, row: true }));
    await deliver({ runId: 1 });
    await elapse(SHOW_AFTER);
    closeWithTheX();
    mounted.unmount();
    cleanup();

    await openTask();
    render(task({ window: true, row: true }));
    await deliver({ runId: 1 });
    await elapse(SHOW_AFTER);

    expect(windowOf()).not.toBeNull();
  });

  it("is not opened, and the row not changed, for a quiet recheck", async () => {
    await openTask();
    render(task({ window: true, row: true }));

    await deliver({ runId: 1, quiet: true });
    await elapse(SHOW_AFTER * 3);

    expect(windowOf()).toBeNull();
    expect(rowState()).toBeNull();
  });

  it("a lost binding closes the window by itself and takes the row's updating away", async () => {
    await openTask();
    render(task({ window: true, row: true }));
    await deliver({ runId: 1 });
    await elapse(SHOW_AFTER);
    expect(windowOf()).not.toBeNull();

    // The host's next snapshot names another process: this run is no longer known.
    rig.deliverChatMigrationSnapshot(EPOCH, "progress-window-other-process");
    await act(() => rig.handle.flush());

    expect(windowOf()).toBeNull();
    expect(rowState()).toBeNull();
  });

  it("a run that began while the task's pane was inactive opens it once, when the pane becomes active", async () => {
    await openTask();
    // The row is always there; the window is mounted for the active pane only.
    const view = render(task({ window: false, row: true }));
    await deliver({ runId: 1 });
    await elapse(SHOW_AFTER + 4000);
    expect(windowOf()).toBeNull();
    expect(rowState()).toBe("updating");

    view.rerender(task({ window: true, row: true }));
    await elapse(0);
    expect(windowOf()).not.toBeNull();

    closeWithTheX();
    view.rerender(task({ window: false, row: true }));
    view.rerender(task({ window: true, row: true }));
    await elapse(SHOW_AFTER * 2);
    expect(windowOf()).toBeNull();
  });

  it("opens only after the run has been going a second whichever of the row and window mounted first", async () => {
    await openTask();
    const view = render(task({ window: false, row: true }));
    await deliver({ runId: 1 });
    await elapse(600);

    view.rerender(task({ window: true, row: true }));
    await elapse(399);
    expect(windowOf()).toBeNull();
    await elapse(1);

    expect(windowOf()).not.toBeNull();
  });

  describe("never takes the focus from someone working elsewhere", () => {
    /** A focusable element of each kind that counts as busy, drawn beside the row. */
    const BUSY = [
      { where: "a textarea", element: <textarea data-testid="busy" /> },
      { where: "an input", element: <input data-testid="busy" /> },
      {
        where: "a select",
        element: (
          <select data-testid="busy">
            <option>a</option>
          </select>
        ),
      },
      {
        where: "editable content",
        element: (
          <div data-testid="busy" role="textbox" contentEditable tabIndex={0} />
        ),
      },
      {
        where: "another dialog",
        element: (
          <div role="dialog">
            <button type="button" data-testid="busy">
              Inside
            </button>
          </div>
        ),
      },
    ];

    function focusBusy(): HTMLElement {
      const busy = screen.getByTestId("busy");
      // jsdom does not model editable content, as a browser does.
      if (busy.getAttribute("contenteditable") !== null) {
        Object.defineProperty(busy, "isContentEditable", { value: true });
      }
      act(() => {
        busy.focus();
      });
      expect(document.activeElement).toBe(busy);
      return busy;
    }

    it.each(BUSY)(
      "focus in $where when a second passes: no window, the row says updating, the focus stays, and the window never comes later in the run",
      async ({ element }) => {
        await openTask();
        const view = render(task({ window: true, row: true, beside: element }));
        const busy = focusBusy();
        await deliver({ runId: 1 });

        await elapse(SHOW_AFTER);

        expect(windowOf()).toBeNull();
        expect(rowState()).toBe("updating");
        expect(document.activeElement).toBe(busy);

        // Focus leaves, time passes, the pane is remounted: still nothing.
        act(() => {
          busy.blur();
        });
        await elapse(SHOW_AFTER * 3);
        expect(windowOf()).toBeNull();
        view.rerender(task({ window: false, row: true, beside: element }));
        view.rerender(task({ window: true, row: true, beside: element }));
        await elapse(SHOW_AFTER * 3);
        expect(windowOf()).toBeNull();
        expect(rowState()).toBe("updating");

        // A new run is judged afresh.
        await deliver({ runId: 1, outcome: "done" });
        await deliver({ runId: 2 });
        await elapse(SHOW_AFTER);
        expect(windowOf()).not.toBeNull();
      },
    );

    it("nothing editable focused when a second passes: the window opens", async () => {
      await openTask();
      render(
        task({
          window: true,
          row: true,
          beside: (
            <button type="button" data-testid="plain">
              Plain
            </button>
          ),
        }),
      );
      act(() => {
        screen.getByTestId("plain").focus();
      });
      await deliver({ runId: 1 });

      await elapse(SHOW_AFTER);

      expect(windowOf()).not.toBeNull();
      expect(rowState()).toBe("updating");
    });

    it("no element focused at all when a second passes: the window opens", async () => {
      await openTask();
      render(task({ window: true, row: true }));
      expect(document.activeElement).toBe(document.body);
      await deliver({ runId: 1 });

      await elapse(SHOW_AFTER);

      expect(windowOf()).not.toBeNull();
    });
  });

  it("the row says updating while the run is shown, with no window mounted at all", async () => {
    await openTask();
    render(task({ window: false, row: true }));

    await deliver({ runId: 1 });
    await elapse(SHOW_AFTER - 1);
    expect(rowState()).toBeNull();
    await elapse(1);

    expect(rowState()).toBe("updating");
    expect(screen.getByTestId("chat-migration-updating")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();
  });
});
