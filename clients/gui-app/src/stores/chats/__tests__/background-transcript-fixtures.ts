import { vi } from "vitest";
import type { StoreApi } from "zustand";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  createChatSessionStore,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import type { ChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import type { ViewOpening } from "@/stores/chats/opening-screen";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  CHAT_ID,
  EPIC_ID,
  OWNER_ID,
  snapshot,
} from "@/stores/chats/__tests__/held-records-host-fixture";

/** A chat with its two views, for the suites of the background load. */

/** Such a chat with the host its view on screen is connected to. */
export interface BackgroundRun extends BackgroundChat {
  readonly host: {
    readonly callbacks: ChatStreamCallbacks;
    readonly sent: readonly ChatSubscribeClientFrame[];
  };
  readonly giveWay: () => void;
}

/** What a load reads of such a chat. */
export interface BackgroundChat {
  readonly screenStore: StoreApi<ChatSessionState>;
  readonly transcripts: ChatTranscriptViews;
}

type Index = "detailed" | "focused";

/** Two rows of Detailed. */
export const SCREEN_PX = 160;

/** A view that opens at the newest row, with nothing folded. */
export const AT_THE_NEWEST: ViewOpening = {
  savedPlace: null,
  oldHistory: null,
};

export function readAtTheNewest(): ViewOpening {
  return AT_THE_NEWEST;
}

export const idle = new Map<number, IdleRequestCallback>();
let idleIds = 0;
const handles: ChatSessionStoreHandle[] = [];

/** Before each case: fake timers, and an idle queue the case runs. */
export function installIdleQueue(): void {
  vi.useFakeTimers();
  idle.clear();
  vi.stubGlobal("requestIdleCallback", (run: IdleRequestCallback) => {
    idleIds += 1;
    idle.set(idleIds, run);
    return idleIds;
  });
  vi.stubGlobal("cancelIdleCallback", (id: number) => {
    idle.delete(id);
  });
}

/** After each case. */
export function removeIdleQueue(): void {
  for (const handle of handles.splice(0)) handle.dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
}

/** Lets every timer fire and the thread go idle. */
export function settle(): void {
  vi.advanceTimersByTime(10_000);
  const due = [...idle.values()];
  idle.clear();
  for (const run of due) {
    run({ didTimeout: false, timeRemaining: () => 50 });
  }
}

/** A chat on a connected host, which lets its owner act. */
function chatStore() {
  const sent: ChatSubscribeClientFrame[] = [];
  let connected: ChatStreamCallbacks | null = null;
  const read = (): ChatStreamCallbacks => {
    if (connected === null) throw new Error("expected a subscription");
    return connected;
  };
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    hostId: "host-A",
    userId: OWNER_ID,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (_epicId, _chatId, callbacks) => {
      connected = callbacks;
      return {
        sendAction: (frame) => {
          sent.push(frame);
        },
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    },
  });
  handles.push(handle);
  const callbacks = read();
  callbacks.onConnectionStatus("open", null, null, null);
  callbacks.onWindowedSnapshot(
    snapshot({ rowCount: 0, tailFromOrdinal: 0, tailMessages: [] }),
  );
  return { store: handle.store, callbacks, sent };
}

/** A window of `rowCount` rows, holding the rows from `heldFrom` on. */
export function windowFrom(input: {
  readonly rowCount: number;
  readonly heldFrom: number;
  readonly byteLength: number;
}): TranscriptWindow {
  const ids = Array.from({ length: input.rowCount }, (_, at) => `row-${at}`);
  const skeleton: RowSkeletonEntry[] = ids.map((id) => ({
    ...skeletonEntry(id),
    byteLength: input.byteLength,
  }));
  return windowOf({
    rowCount: input.rowCount,
    spans:
      input.heldFrom < input.rowCount
        ? [span(input.heldFrom, ids.slice(input.heldFrom))]
        : [],
    skeleton,
    skeletonComplete: true,
    invalidated: false,
  });
}

/** Big enough that every row counts the most a row can. */
export const TALL_ROW_BYTES = 100_000;

export const COMPLETE = windowFrom({
  rowCount: 4,
  heldFrom: 0,
  byteLength: TALL_ROW_BYTES,
});

export function focused(window: TranscriptWindow): TranscriptWindow {
  return { ...window, focused: { ruleVersion: 1 } };
}

/**
 * A chat showing `onScreen`, with the view `index` behind it in its own
 * session, or `"one-session"` when the host serves that view from the same one.
 */
export function chat(input: {
  readonly onScreen: TranscriptWindow;
  readonly index: Index;
  readonly behind: TranscriptWindow | "one-session";
}) {
  const host = chatStore();
  const screenStore = host.store;
  const behindStore =
    input.behind === "one-session" ? screenStore : chatStore().store;
  const releases: (() => void)[] = [];
  // Writes to the store, as the real hold does, so that store's listeners run
  // while the row is still being held.
  const writeHeld = (next: (held: readonly number[]) => number[]): void => {
    behindStore.setState((state) => ({
      heldReadOrdinals: next(state.heldReadOrdinals),
    }));
  };
  const hold = vi.fn((ordinals: readonly number[]) => {
    writeHeld((held) => [...held, ...ordinals]);
    const release = vi.fn(() => {
      writeHeld((held) => held.filter((at) => !ordinals.includes(at)));
    });
    releases.push(release);
    return release;
  });
  if (input.behind !== "one-session") {
    behindStore.setState({ transcriptWindow: input.behind });
  }
  screenStore.setState({ transcriptWindow: input.onScreen });
  behindStore.setState({ holdTranscriptOrdinals: hold });
  // Neither view waits for rows.
  screenStore.setState({ transcriptReadsSettled: true });
  behindStore.setState({ transcriptReadsSettled: true });
  const listeners = new Set<() => void>();
  let behindReady = false;
  let behindRests = false;
  let behindEnded = false;
  const open = vi.fn((_index: Index) => undefined);
  const giveWay = vi.fn();
  const openBehind = vi.fn((_index: Index) => {
    behindRests = false;
    behindEnded = false;
    return giveWay;
  });
  const transcripts = {
    storeOf: (index: Index) =>
      index === input.index ? behindStore : screenStore,
    open,
    openAgain: () => undefined,
    openBehind,
    openHeld: () => () => undefined,
    ready: (index: Index) => index !== input.index || behindReady,
    behind: (index: Index) => index === input.index && behindEnded,
    outOfReach: () => false,
    rest: (index: Index) => {
      if (index === input.index) behindRests = true;
    },
    resting: (index: Index) => index === input.index && behindRests,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    host,
    screenStore,
    behindStore,
    transcripts,
    open,
    openBehind,
    giveWay,
    hold,
    releases,
    becomeReady: () => {
      behindReady = true;
      for (const listener of listeners) listener();
    },
    rests: () => behindRests,
    /** A row the resting view would have to read for ends its stream. */
    fallBehind: () => {
      behindReady = false;
      behindEnded = true;
      for (const listener of listeners) listener();
    },
  };
}

/** Focused on screen, showing `window`, with Detailed behind it. */
export function background(window: TranscriptWindow) {
  return chat({ onScreen: window, index: "detailed", behind: COMPLETE });
}
