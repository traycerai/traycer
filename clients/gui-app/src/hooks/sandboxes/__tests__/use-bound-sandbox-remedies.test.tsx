import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useBoundSandboxRemedies } from "@/hooks/sandboxes/use-bound-sandbox-remedies";
import { registerChatCloneOpener } from "@/lib/chats/chat-clone-registry";

const sandbox = sandboxSummaryFixture({ hostId: "sandbox-host" });
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({ data: { sandboxes: [sandbox] } }),
}));

afterEach(cleanup);

it("ignores clone opener changes off sandbox and reads the current opener when bound", () => {
  const onCancelMessage = vi.fn();
  const openClone = vi.fn();
  const { result, rerender } = renderHook(
    (hostId: string) => ({
      remedies: useBoundSandboxRemedies({
        chatId: "chat",
        epicId: "task",
        viewTabId: null,
        hostId,
        restingSandbox: null,
        onCancelMessage,
      }),
    }),
    { initialProps: "local-host" },
  );
  const local = result.current;
  expect(local.remedies).toEqual({ onCancelMessage });

  let unregister: () => void;
  act(() => {
    unregister = registerChatCloneOpener("chat", openClone);
  });
  try {
    expect(result.current).toBe(local);
    rerender("sandbox-host");
    result.current.remedies.onChooseAnotherHost?.();
    expect(openClone).toHaveBeenCalledOnce();
  } finally {
    act(() => unregister());
  }
  expect(result.current.remedies.onChooseAnotherHost).toBeUndefined();
});
