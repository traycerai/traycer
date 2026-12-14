import { describe, expect, it, vi } from "vitest";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  ReadThreadStartsResponse,
  ThreadStart,
} from "@traycer/protocol/host/epic/thread-starts";
import {
  holdThreadStartReader,
  liveThreadStartSource,
  peekThreadStartReader,
  subscribeHeldThreadStartReaders,
  ThreadStartReader,
  threadStartFromReply,
  type ThreadStartSource,
} from "@/lib/bots-in-tasks/thread-start-reader";

interface PendingRead {
  readonly signal: AbortSignal;
  resolve(answer: ThreadStart): void;
  reject(): void;
}

/** A source whose reads stay out until the test answers them. */
function fakeSource(key: string): {
  readonly source: ThreadStartSource;
  readonly reads: PendingRead[];
} {
  const reads: PendingRead[] = [];
  return {
    reads,
    source: {
      key,
      read: (signal) =>
        new Promise<ThreadStart>((resolve, reject) => {
          reads.push({
            signal,
            resolve,
            reject: () => {
              reject(new Error("read failed"));
            },
          });
        }),
    },
  };
}

/** Resolves on the reader's next change of answer. */
function nextChange(reader: ThreadStartReader): Promise<ThreadStart> {
  return new Promise((resolve) => {
    const unsubscribe = reader.subscribe(() => {
      unsubscribe();
      resolve(reader.current);
    });
  });
}

describe("ThreadStartReader", () => {
  it("runs exactly one follow-up read for three refreshes while one read is out", async () => {
    const { source, reads } = fakeSource("coalesce");
    const reader = new ThreadStartReader(source);
    reader.refresh();
    reader.refresh();
    reader.refresh();
    reader.refresh();
    expect(reads).toHaveLength(1);

    const changed = nextChange(reader);
    reads[0].resolve("present");
    await changed;
    expect(reads).toHaveLength(2);

    const settled = nextChange(reader);
    reads[1].resolve("removed");
    await settled;
    expect(reads).toHaveLength(2);
    expect(reader.current).toBe("removed");
  });

  it("applies every reply when a refresh arrives during every read", async () => {
    const { source, reads } = fakeSource("no-starvation");
    const reader = new ThreadStartReader(source);
    reader.refresh();

    const applied: ThreadStart[] = [];
    reader.subscribe(() => {
      applied.push(reader.current);
    });
    for (const [index, answer] of (
      ["present", "removed", "present"] as const
    ).entries()) {
      reader.refresh();
      const changed = nextChange(reader);
      reads[index].resolve(answer);
      await changed;
    }
    expect(applied).toEqual(["present", "removed", "present"]);
    expect(reads).toHaveLength(4);
  });

  it("withdraws a removed answer on changed() and keeps a present one", async () => {
    const { source, reads } = fakeSource("changed-withdraws");
    const reader = new ThreadStartReader(source);
    reader.refresh();
    let change = nextChange(reader);
    reads[0].resolve("removed");
    await change;
    expect(reader.current).toBe("removed");

    reader.changed();
    expect(reader.current).toBe("unknown");
    expect(reads).toHaveLength(2);
    change = nextChange(reader);
    reads[1].resolve("present");
    await change;
    expect(reader.current).toBe("present");

    reader.changed();
    expect(reader.current).toBe("present");
    expect(reads).toHaveLength(3);
  });

  it("drops the reply to a read sent before changed() and applies the follow-up's", async () => {
    const { source, reads } = fakeSource("changed-stale");
    const reader = new ThreadStartReader(source);
    reader.refresh();
    reader.changed();
    expect(reads).toHaveLength(1);

    const listener = vi.fn();
    reader.subscribe(listener);
    reads[0].resolve("removed");
    await vi.waitFor(() => {
      expect(reads).toHaveLength(2);
    });
    expect(reader.current).toBe("unknown");
    expect(listener).not.toHaveBeenCalled();

    const change = nextChange(reader);
    reads[1].resolve("present");
    await change;
    expect(reader.current).toBe("present");
  });

  it("reads as unknown when a read fails", async () => {
    const { source, reads } = fakeSource("failed");
    const reader = new ThreadStartReader(source);
    reader.refresh();
    let change = nextChange(reader);
    reads[0].resolve("present");
    await change;

    reader.refresh();
    change = nextChange(reader);
    reads[1].reject();
    await change;
    expect(reader.current).toBe("unknown");
  });

  it("ignores a late reply after close()", async () => {
    const closing = fakeSource("close-late");
    const reader = new ThreadStartReader(closing.source);
    reader.refresh();
    reader.close();
    expect(closing.reads[0].signal.aborted).toBe(true);

    const probe = fakeSource("close-probe");
    const probeReader = new ThreadStartReader(probe.source);
    probeReader.refresh();
    const probed = nextChange(probeReader);
    // Both chains have the same depth, so the probe answering means the
    // earlier late reply has been handled.
    closing.reads[0].resolve("removed");
    probe.reads[0].resolve("present");
    await probed;

    expect(reader.current).toBe("unknown");
    reader.refresh();
    expect(closing.reads).toHaveLength(1);
  });
});

describe("held readers", () => {
  it("shares one reader per key, closes it on the last release, and tells subscribers", () => {
    const { source, reads } = fakeSource("held-key");
    const told = vi.fn();
    const unsubscribe = subscribeHeldThreadStartReaders(told);

    const first = holdThreadStartReader(source);
    const second = holdThreadStartReader(source);
    expect(second.reader).toBe(first.reader);
    expect(peekThreadStartReader(source.key)).toBe(first.reader);
    expect(told).toHaveBeenCalledTimes(1);

    first.reader.refresh();
    first.release();
    first.release();
    expect(peekThreadStartReader(source.key)).toBe(first.reader);
    expect(reads[0].signal.aborted).toBe(false);
    expect(told).toHaveBeenCalledTimes(1);

    second.release();
    expect(peekThreadStartReader(source.key)).toBeNull();
    expect(reads[0].signal.aborted).toBe(true);
    expect(told).toHaveBeenCalledTimes(2);

    const again = holdThreadStartReader(source);
    expect(again.reader).not.toBe(first.reader);
    again.release();
    unsubscribe();
  });
});

describe("threadStartFromReply", () => {
  const reply: ReadThreadStartsResponse = {
    threads: [
      { chatId: "c1", ownerUserId: "alice", start: "present" },
      { chatId: "c1", ownerUserId: "bob", start: "removed" },
    ],
  };

  it("picks the pair's own answer when two owners share a chat id", () => {
    expect(threadStartFromReply(reply, "c1", "alice")).toBe("present");
    expect(threadStartFromReply(reply, "c1", "bob")).toBe("removed");
  });

  it("is unknown for a missing pair", () => {
    expect(threadStartFromReply(reply, "c1", "carol")).toBe("unknown");
    expect(threadStartFromReply({ threads: [] }, "c1", "alice")).toBe(
      "unknown",
    );
  });

  it("is unknown for a duplicated pair", () => {
    expect(
      threadStartFromReply(
        {
          threads: [
            { chatId: "c1", ownerUserId: "alice", start: "present" },
            { chatId: "c1", ownerUserId: "alice", start: "removed" },
          ],
        },
        "c1",
        "alice",
      ),
    ).toBe("unknown");
  });
});

describe("liveThreadStartSource", () => {
  it("asks with the task and the one thread's id pair, and nothing else", async () => {
    const requestWithSignal = vi.fn(async () => ({
      threads: [{ chatId: "chat-1", ownerUserId: "owner-1", start: "removed" }],
    }));
    const client: Pick<HostRequester<HostRpcRegistry>, "requestWithSignal"> = {
      requestWithSignal:
        requestWithSignal as HostRequester<HostRpcRegistry>["requestWithSignal"],
    };
    const source = liveThreadStartSource({
      client,
      viewerUserId: "viewer-1",
      hostId: "host-1",
      taskId: "task-1",
      chatId: "chat-1",
      ownerUserId: "owner-1",
    });
    const signal = new AbortController().signal;

    await expect(source.read(signal)).resolves.toBe("removed");
    expect(requestWithSignal).toHaveBeenCalledExactlyOnceWith(
      "epic.readThreadStarts",
      {
        epicId: "task-1",
        threads: [{ chatId: "chat-1", ownerUserId: "owner-1" }],
      },
      signal,
    );
  });
});
