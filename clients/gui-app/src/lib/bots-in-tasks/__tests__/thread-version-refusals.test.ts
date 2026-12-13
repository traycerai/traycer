import "./start-thread-stubs";
import { describe, expect, it, vi } from "vitest";
import { TASK_UPDATING_MESSAGE } from "@/lib/chats/task-updating-copy";
import {
  BOT_ID,
  TASK_ID,
  chatRow,
  boot,
  settle,
  installStartThreadLifecycle,
  type App,
} from "./start-thread-harness";

installStartThreadLifecycle();

describe("reportThreadCreateRefusal", () => {
  async function refusal(
    code:
      | "CHAT_STORE_FEATURE_UNAVAILABLE"
      | "TASK_UPDATING"
      | "RPC_ERROR"
      | "E_INVALID_ARGUMENT",
    fromMessage: boolean,
  ): Promise<{
    readonly handled: boolean;
    readonly toasts: string[];
  }> {
    const app = await boot("answer");
    const { reportThreadCreateRefusal } =
      await import("@/lib/bots-in-tasks/start-thread");
    const { HostRpcError } =
      await import("@traycer-clients/shared/host-transport/host-messenger");
    const { toast } = await import("sonner");
    vi.mocked(toast.error).mockClear();
    const handled = reportThreadCreateRefusal(
      TASK_ID,
      app.taskHostId,
      new HostRpcError({
        code,
        message: "refused",
        requestId: "r",
        method: "epic.createChat",
        fatalDetails: null,
      }),
      fromMessage,
    );
    return {
      handled,
      toasts: vi
        .mocked(toast.error)
        .mock.calls.map(([text]) => (typeof text === "string" ? text : "")),
    };
  }

  it("says the task can't hold threads yet", async () => {
    expect(await refusal("CHAT_STORE_FEATURE_UNAVAILABLE", false)).toEqual({
      handled: true,
      toasts: ["This task can't hold threads yet."],
    });
  });

  it("handles a task whose chats are still being updated", async () => {
    expect(await refusal("TASK_UPDATING", false)).toEqual({
      handled: true,
      toasts: [TASK_UPDATING_MESSAGE],
    });
  });

  it("leaves any other code to the caller", async () => {
    expect(await refusal("RPC_ERROR", true)).toEqual({
      handled: false,
      toasts: [],
    });
  });

  it("says the message was deleted when a thread started from a message is refused as invalid", async () => {
    expect(await refusal("E_INVALID_ARGUMENT", true)).toEqual({
      handled: true,
      toasts: ["That message was deleted, so a thread can't start from it."],
    });
  });

  it("leaves an invalid refusal of a fresh thread to the caller", async () => {
    expect(await refusal("E_INVALID_ARGUMENT", false)).toEqual({
      handled: false,
      toasts: [],
    });
  });
});

describe("a thread sent to a computer that has rolled back since it was read", () => {
  async function errorToasts(): Promise<string[]> {
    const { toast } = await import("sonner");
    return vi
      .mocked(toast.error)
      .mock.calls.map(([text]) =>
        typeof text === "string" ? text : "not text",
      );
  }

  it.each([
    ["the bot's +", (app: App) => app.startFreshThread()],
    [
      "a thread branched from a bubble",
      (app: App) => app.startThreadFrom("m-1", "a sentence", { kind: "block" }),
    ],
  ] as const)(
    "%s sends nothing and says the computer is older, though its cached handshake read 1.6",
    async (_how, start) => {
      const app = await boot("answer");
      app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
      app.connectionNegotiatesCreateChat(5);
      const { toast } = await import("sonner");
      vi.mocked(toast.error).mockClear();

      start(app);
      await settle();

      expect(app.createChatRequests).toEqual([]);
      expect(await errorToasts()).toEqual([
        "This bot's computer runs an older Traycer, so it can't start a thread. Update Traycer there to start one.",
      ]);
    },
  );

  it("still adds a bot there: only a thread needs 1.6", async () => {
    const app = await boot("answer");
    app.connectionNegotiatesCreateChat(5);

    app.createTaskBot();
    await settle();

    expect(app.createChatRequests).toHaveLength(1);
  });
});
