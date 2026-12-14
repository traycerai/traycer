import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  ReadThreadStartsResponse,
  ThreadStart,
} from "@traycer/protocol/host/epic/thread-starts";

/**
 * Where a thread's start answer comes from. A live thread asks the computer
 * that owns its bot ({@link liveThreadStartSource}); a published copy may
 * answer from the copy being read. `key` names the question - which thread,
 * asked of which computer, for which viewer - so everything showing the same
 * thread shares one reader, and an answer is never shown under another key.
 */
export interface ThreadStartSource {
  readonly key: string;
  read(signal: AbortSignal): Promise<ThreadStart>;
}

/**
 * The one answer a reply holds for the thread, found by its owner and chat
 * id, never by its place in the list; none, or more than one, is `unknown`.
 */
export function threadStartFromReply(
  reply: ReadThreadStartsResponse,
  chatId: string,
  ownerUserId: string,
): ThreadStart {
  const [only, ...more] = reply.threads.filter(
    (thread) => thread.chatId === chatId && thread.ownerUserId === ownerUserId,
  );
  return only !== undefined && more.length === 0 ? only.start : "unknown";
}

/**
 * Asks the computer that owns the thread's bot (`epic.readThreadStarts`).
 * The request names the thread alone; the computer reads its start from its
 * own saved thread. A refusal of any kind, an older computer's "unsupported"
 * included, reads as `unknown`.
 */
export function liveThreadStartSource(input: {
  readonly client: Pick<HostRequester<HostRpcRegistry>, "requestWithSignal">;
  readonly viewerUserId: string;
  readonly hostId: string;
  readonly taskId: string;
  readonly chatId: string;
  readonly ownerUserId: string;
}): ThreadStartSource {
  const { client, taskId, chatId, ownerUserId } = input;
  return {
    key: JSON.stringify([
      "live",
      input.viewerUserId,
      input.hostId,
      taskId,
      ownerUserId,
      chatId,
    ]),
    read: async (signal) =>
      threadStartFromReply(
        await client.requestWithSignal(
          "epic.readThreadStarts",
          { epicId: taskId, threads: [{ chatId, ownerUserId }] },
          signal,
        ),
        chatId,
        ownerUserId,
      ),
  };
}

/**
 * One thread's start in this window, read one request at a time: a refresh
 * asked while a read is out is combined into one more read after it, so
 * every reply is applied and none is thrown away for a newer poll. An answer
 * holds as of its read: when the bot's chat is seen to change
 * ({@link changed}), a `removed` read before it is no longer shown, and a
 * reply to a read sent before the change is not applied.
 */
export class ThreadStartReader {
  private answer: ThreadStart = "unknown";
  private running: AbortController | null = null;
  private again = false;
  private epoch = 0;
  private closed = false;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly source: ThreadStartSource) {}

  get current(): ThreadStart {
    return this.answer;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Asks again: now, or once when the read out now has answered. */
  refresh(): void {
    if (this.closed) return;
    if (this.running !== null) {
      this.again = true;
      return;
    }
    this.start();
  }

  /** The bot's chat changed: a `removed` from before is withdrawn, then asked again. */
  changed(): void {
    if (this.closed) return;
    this.epoch += 1;
    if (this.answer === "removed") this.set("unknown");
    this.refresh();
  }

  close(): void {
    this.closed = true;
    this.running?.abort();
    this.running = null;
    this.listeners.clear();
  }

  private start(): void {
    const controller = new AbortController();
    const epoch = this.epoch;
    this.running = controller;
    void this.source
      .read(controller.signal)
      .catch((): ThreadStart => "unknown")
      .then((answer) => {
        if (this.closed || this.running !== controller) return;
        this.running = null;
        if (epoch === this.epoch) this.set(answer);
        if (this.again) {
          this.again = false;
          this.start();
        }
      });
  }

  private set(answer: ThreadStart): void {
    if (this.answer === answer) return;
    this.answer = answer;
    for (const listener of [...this.listeners]) listener();
  }
}

const heldReaders = new Map<
  string,
  { readonly reader: ThreadStartReader; holders: number }
>();
const heldReaderListeners = new Set<() => void>();

function heldReadersChanged(): void {
  for (const listener of [...heldReaderListeners]) listener();
}

/** Calls `listener` when a reader is first held or closed. */
export function subscribeHeldThreadStartReaders(
  listener: () => void,
): () => void {
  heldReaderListeners.add(listener);
  return () => {
    heldReaderListeners.delete(listener);
  };
}

/** The reader held for `key` now, `null` when none is. */
export function peekThreadStartReader(key: string): ThreadStartReader | null {
  return heldReaders.get(key)?.reader ?? null;
}

/**
 * The reader for `source.key`, shared by every holder in this window (a
 * thread's opening line and its header ask once between them). The last
 * release closes it.
 */
export function holdThreadStartReader(source: ThreadStartSource): {
  readonly reader: ThreadStartReader;
  release(): void;
} {
  const existing = heldReaders.get(source.key);
  const held = existing ?? {
    reader: new ThreadStartReader(source),
    holders: 0,
  };
  held.holders += 1;
  if (existing === undefined) {
    heldReaders.set(source.key, held);
    heldReadersChanged();
  }
  let released = false;
  return {
    reader: held.reader,
    release: () => {
      if (released) return;
      released = true;
      held.holders -= 1;
      if (held.holders > 0) return;
      held.reader.close();
      if (heldReaders.get(source.key) === held) {
        heldReaders.delete(source.key);
        heldReadersChanged();
      }
    },
  };
}
