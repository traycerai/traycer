import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import type { BorrowedComputer, ComputerClient, Connection } from "../client";
import { hostDirectory } from "./directory/hosts";
import { createPlane, type Plane, type Readable } from "./directory/plane";

/** A computer that answers sooner than this is waited for. */
const graceMs = 1_500;

export interface ChatServing {
  /**
   * Who to open the chat through. `cloud` is Traycer cloud's read-only copy,
   * for while the chat's computer is away or no longer has the chat.
   */
  readonly place: "computer" | "cloud" | "connecting" | "nowhere";
  /** Null while `connecting`, and when neither has the chat. */
  readonly client: ComputerClient | null;
  /** The chat's own computer answered that it no longer has the chat. */
  readonly refused: boolean;
}

export interface ChatServingSource extends Readable<ChatServing> {
  /** Tries the chat's computer again now. */
  retry(): void;
}

const connecting: ChatServing = {
  place: "connecting",
  client: null,
  refused: false,
};

interface ChatAddress {
  readonly hostId: string;
  readonly taskId: string;
  readonly chatId: string;
}

/**
 * Where a chat of another computer is read, kept current while someone reads
 * it: from that computer when it answers, else from its copy, and from the
 * computer again as soon as it is back.
 */
export function chatServing(
  computer: ComputerClient,
  address: ChatAddress,
): ChatServingSource {
  let retry: () => void = () => undefined;
  const plane = createPlane<ChatServing>(connecting, (own) => {
    const run = follow(computer, address, own);
    retry = run.retry;
    return () => {
      retry = () => undefined;
      run.stop();
    };
  });
  return {
    get: plane.get,
    subscribe: plane.subscribe,
    retry: () => retry(),
  };
}

function follow(
  computer: ComputerClient,
  { hostId, taskId, chatId }: ChatAddress,
  plane: Plane<ChatServing>,
): { retry(): void; stop(): void } {
  const directory = hostDirectory(computer);
  const registry = getChatSessionRegistry();
  let stopped = false;
  let owner: ComputerClient | null = null;
  const borrowed = new Set<BorrowedComputer>();
  let finding = false;
  let waited = false;
  let stopOwner: () => void = () => undefined;
  let copy: ComputerClient | null = null;
  let stopCopy: () => void = () => undefined;
  let watched: ChatSessionStoreHandle | null = null;
  let stopSession: () => void = () => undefined;
  let refused = false;
  let wasReachable = false;

  if (plane.get().client?.remote?.signal.aborted) plane.set(connecting);

  /** Gives back every computer but the chat's own and the one on screen. */
  function giveBack(): void {
    for (const held of borrowed) {
      const used =
        held.computer === owner || held.computer === plane.get().client;
      if (used && !stopped) continue;
      borrowed.delete(held);
      held.release();
    }
  }

  const stateOf = (client: ComputerClient | null) =>
    client?.remote?.connection.get().state ?? null;
  const watch = (connection: Connection | undefined) =>
    connection?.subscribe(show) ?? (() => undefined);

  function show(): void {
    if (stopped) return;
    choose();
    giveBack();
  }

  function choose(): void {
    const state = stateOf(owner);
    if (state === "lost") {
      stopOwner();
      owner = null;
    }
    const shown = plane.get();
    if (state === "connected" && !refused) {
      plane.set(place("computer", owner));
      return;
    }
    // A drop the connection recovers from keeps the transcript on screen.
    if (state === "reconnecting" && shown.place === "computer") return;
    const trying =
      finding || state === "connecting" || state === "reconnecting";
    if (trying && !waited && !refused) return;
    if (copy === null) {
      copy = computer.copies(hostId);
      stopCopy = watch(copy?.remote?.connection);
    }
    if (stateOf(copy) === "connected") plane.set(place("cloud", copy));
    else if (!trying && (copy === null || stateOf(copy) === "lost"))
      plane.set(place("nowhere", null));
  }

  function place(
    name: "computer" | "cloud" | "nowhere",
    client: ComputerClient | null,
  ): ChatServing {
    const shown = plane.get();
    return shown.place === name &&
      shown.client === client &&
      shown.refused === refused
      ? shown
      : { place: name, client, refused };
  }

  /** The computer can run and still say it no longer has the chat. */
  function watchSession(): void {
    const handle = registry.peek(taskId, chatId, hostId);
    if (handle === watched) return;
    stopSession();
    stopSession = () => undefined;
    watched = handle;
    if (handle === null || handle.servingHostId === POOL_HOST_ID) return;
    const read = (state: ChatSessionState) => {
      const now = state.fatalClose?.code === "CHAT_NOT_VISIBLE";
      if (now === refused) return;
      refused = now;
      show();
    };
    stopSession = handle.store.subscribe(read);
    read(handle.store.getState());
  }

  function find(): void {
    if (finding || owner !== null || stopped) return;
    finding = true;
    (computer.borrow?.(hostId) ?? Promise.reject(new Error("No peers."))).then(
      (held) => {
        finding = false;
        if (stopped) return held.release();
        borrowed.add(held);
        owner = held.computer;
        stopOwner = watch(owner.remote?.connection);
        show();
      },
      () => {
        finding = false;
        show();
      },
    );
  }

  /** The list of computers says when one that was away can be reached again. */
  function look(): void {
    const row = directory
      .getSnapshot()
      .hosts.find((host) => host.hostId === hostId);
    const reachable = row?.connectable === true;
    if (reachable && !wasReachable) find();
    wasReachable = reachable;
  }
  const grace = setTimeout(() => {
    waited = true;
    show();
  }, graceMs);
  const stopDirectory = directory.subscribe(look);
  const stopRegistry = registry.subscribe(watchSession);
  watchSession();
  look();
  find();

  return {
    retry() {
      refused = false;
      if (owner === null) find();
      else owner.remote?.connection.retry();
      copy?.remote?.connection.retry();
    },
    stop() {
      stopped = true;
      clearTimeout(grace);
      stopDirectory();
      stopRegistry();
      stopSession();
      stopOwner();
      stopCopy();
      giveBack();
    },
  };
}
