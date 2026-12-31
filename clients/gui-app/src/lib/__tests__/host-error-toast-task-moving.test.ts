import { afterEach, describe, expect, it, vi } from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { queryClient } from "@/lib/query-client";
import { toastFromHostError } from "@/lib/host-error-toast";
import { TASK_MOVING_MESSAGE } from "@/lib/task-move/task-move-progress";

const toasts = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: toasts.error, dismiss: vi.fn() }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  toasts.error.mockClear();
});

describe("a write refused because the task is moving", () => {
  it("toasts the moving sentence and reads the move again", () => {
    const invalidate = vi
      .spyOn(queryClient, "invalidateQueries")
      .mockResolvedValue(undefined);
    toastFromHostError(
      new HostRpcError({
        code: "TASK_MOVING",
        requestId: "",
        method: "epic.updateTitle",
        message: "the task is moving",
        fatalDetails: null,
      }),
      "Couldn't rename the task.",
    );
    expect(toasts.error).toHaveBeenCalledWith(TASK_MOVING_MESSAGE);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["task-move", "move"],
    });
  });

  it("reads the code from a computer's refusal on the wire", () => {
    vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue(undefined);
    toastFromHostError(
      HostRpcError.fromWireEnvelope(
        { code: "TASK_MOVING", message: "the task is moving" },
        "req-1",
        "agent.sendMessage",
      ),
      "Couldn't send the message.",
    );
    expect(toasts.error).toHaveBeenCalledWith(TASK_MOVING_MESSAGE);
  });
});
