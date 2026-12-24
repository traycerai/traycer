import "fake-indexeddb/auto";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState, useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuitInterceptBridge } from "@/components/layout/bridges/quit-intercept-bridge";
import {
  getOpenEpicRegistry,
  handleHostIds,
  handleStreamClients,
} from "@/lib/registries/epic-session-registry";
import type { UnsyncedEditsEntry } from "@/stores/epics/open-epic/session-registry";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { CanvasNoteContent } from "../canvas-note-content";
import type { RecordsCanvasLayoutStore } from "../records-canvas-layout-store";
import { useRecordsCanvasLayout } from "../use-canvas-layout";
import { BOARD, FakePeer, layout, NOTE } from "./canvas-peer-test-support";

function OpenNote({ store }: { readonly store: RecordsCanvasLayoutStore }) {
  const { notes } = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
  ).layout;
  const [editing, setEditing] = useState(true);
  return (
    <CanvasNoteContent
      inkGrabWidth={null}
      note={notes.n}
      imageSource={null}
      editing={editing}
      onCommit={(text) => {
        if (text !== null) store.setNoteText("n", text);
        setEditing(false);
      }}
    />
  );
}

function Canvas() {
  const store = useRecordsCanvasLayout("task", "canvas")?.store ?? null;
  return store === null ? null : <OpenNote store={store} />;
}

interface FreshReply {
  readonly snapshot: readonly UnsyncedEditsEntry[];
}

/** What the desktop's main process asks this window, and what it answers. */
interface MainProcess {
  ask: (request: object) => void;
  question: (request: object) => void;
  readonly replies: FreshReply[];
  readonly answers: unknown[];
}

function installMainProcess(): MainProcess {
  const main: MainProcess = {
    ask: () => undefined,
    question: () => undefined,
    replies: [],
    answers: [],
  };
  const dispose = () => undefined;
  vi.stubGlobal("runnerHost", {
    appLifecycle: {
      setUnsyncedEditsSnapshot: () => Promise.resolve(),
      onGetFreshUnsyncedSnapshot: (handler: typeof main.ask) => {
        main.ask = handler;
        return { dispose };
      },
      respondFreshUnsyncedSnapshot: (reply: FreshReply) => {
        main.replies.push(reply);
        return Promise.resolve();
      },
      onQuitRequested: (handler: typeof main.question) => {
        main.question = handler;
        return { dispose };
      },
      respondToQuitRequest: (answer: unknown) => {
        main.answers.push(answer);
        return Promise.resolve();
      },
    },
  });
  return main;
}

describe("quitting while a note is being typed", () => {
  let computer: FakePeer;
  let main: MainProcess;
  beforeEach(async () => {
    main = installMainProcess();
    computer = new FakePeer(1, "computer");
    const task = openStoreForTest({
      epicId: "task",
      userId: "person",
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    handleHostIds.set(task, computer.hostId);
    handleStreamClients.set(task, computer.client as never);
    getOpenEpicRegistry().acquireMounted("task", () => task);
    await task.flush();
    render(
      <>
        <QuitInterceptBridge />
        <Canvas />
      </>,
    );
    act(() => computer.last.snapshot(layout(NOTE, BOARD), 10, 0));
  });
  afterEach(() => {
    cleanup();
    act(() => getOpenEpicRegistry().disposeAll());
    vi.unstubAllGlobals();
  });

  /** Main asks for the unsaved work, as it does on Quit and on closing a window. */
  async function quit(): Promise<readonly UnsyncedEditsEntry[]> {
    act(() => main.ask({ requestId: "1", reviewOnly: true }));
    await vi.waitFor(() => expect(main.replies).toHaveLength(1));
    return main.replies[0].snapshot;
  }
  const field = () => screen.getByRole("textbox", { name: "Sticky note text" });

  it("asks about the text, and still has and saves it after Cancel", async () => {
    fireEvent.change(field(), { target: { value: "half a sentence" } });
    const snapshot = await quit();
    expect(snapshot).toMatchObject([
      { epicId: "task", isDirty: true, unsyncable: true },
    ]);
    act(() => main.question({ requestId: "2", kind: "quit", snapshot }));
    fireEvent.click(screen.getByTestId("quit-intercept-cancel"));
    expect(main.answers).toMatchObject([{ decision: "userCancelled" }]);

    expect(screen.getByText("half a sentence")).toBeTruthy();
    expect(computer.last.edits()).toMatchObject([
      { kind: "updateNote", patch: { text: "half a sentence" } },
    ]);
    const saved = { n: { ...NOTE.n, text: "half a sentence" } };
    act(() => computer.last.savedSnapshot(layout(saved, BOARD), 10, 1));
    expect(getOpenEpicRegistry().getUnsyncedEdits()).toEqual([]);
  });

  it("keeps what an input method has put in so far", async () => {
    fireEvent.compositionStart(field());
    fireEvent.input(field(), { target: { value: "にほ" } });
    await quit();
    expect(computer.last.edits()).toMatchObject([{ patch: { text: "にほ" } }]);
  });

  it("neither asks nor edits when nothing was typed", async () => {
    expect(await quit()).toEqual([]);
    expect(computer.last.edits()).toEqual([]);
  });
});
