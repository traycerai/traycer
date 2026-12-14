import type { ThreadStart } from "@traycer/protocol/host/epic/thread-starts";

/**
 * The computer that holds a thread, answering `epic.readThreadStarts` for the
 * one thread named in `answer`. Suites install it behind
 * `resolveNamedHostClient` and `useHostReachability` with `vi.mock`.
 */
export const threadStartHost = {
  answer: {
    chatId: "",
    ownerUserId: "",
    start: "unknown" as ThreadStart | "refuse",
  },
  requests: [] as Array<{ method: string; params: unknown }>,
  replies: [] as Array<Promise<unknown>>,
  reset(): void {
    this.answer = { chatId: "", ownerUserId: "", start: "unknown" };
    this.requests.length = 0;
    this.replies.length = 0;
  },
};

export const threadStartHostClient = {
  getActiveHostId: () => "host-1",
  getRequestContextUserId: () => "viewer-1",
  requestWithSignal: (method: string, params: unknown) => {
    threadStartHost.requests.push({ method, params });
    const { chatId, ownerUserId, start } = threadStartHost.answer;
    const reply =
      start === "refuse"
        ? Promise.reject(new Error("refused"))
        : Promise.resolve({ threads: [{ chatId, ownerUserId, start }] });
    threadStartHost.replies.push(reply.catch(() => null));
    return reply;
  },
};
