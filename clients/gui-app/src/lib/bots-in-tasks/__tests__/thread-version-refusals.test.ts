import "./start-thread-stubs";
import { describe, expect, it, vi } from "vitest";
import { TASK_UPDATING_MESSAGE } from "@/lib/chats/task-updating-copy";
import {
  TASK_ID,
  boot,
  installStartThreadLifecycle,
} from "./start-thread-harness";

installStartThreadLifecycle();

describe("reportThreadCreateRefusal", () => {
  async function refusal(
    code: "CHAT_STORE_FEATURE_UNAVAILABLE" | "TASK_UPDATING" | "RPC_ERROR",
  ): Promise<{
    readonly handled: boolean;
    readonly toasts: string[];
  }> {
    const app = await boot();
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
    );
    return {
      handled,
      toasts: vi
        .mocked(toast.error)
        .mock.calls.map(([text]) => (typeof text === "string" ? text : "")),
    };
  }

  it("says the task can't hold threads yet", async () => {
    expect(await refusal("CHAT_STORE_FEATURE_UNAVAILABLE")).toEqual({
      handled: true,
      toasts: ["This task can't hold threads yet."],
    });
  });

  it("handles a task whose chats are still being updated", async () => {
    expect(await refusal("TASK_UPDATING")).toEqual({
      handled: true,
      toasts: [TASK_UPDATING_MESSAGE],
    });
  });

  it("leaves any other code to the caller", async () => {
    expect(await refusal("RPC_ERROR")).toEqual({ handled: false, toasts: [] });
  });
});
