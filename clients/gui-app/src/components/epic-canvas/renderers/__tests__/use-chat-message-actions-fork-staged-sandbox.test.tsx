import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FORK_ON_SOURCE_HOST,
  useChatMessageActions,
} from "@/components/epic-canvas/renderers/use-chat-message-actions";
import type { ChatForkDialogTarget } from "@/components/chat/chat-fork-dialog";
import type { NewStagedSandboxTarget } from "@/components/composer/use-sandbox-staging";
import { openChatClone } from "@/lib/chats/chat-clone-registry";
import { chatMessageActionsInput } from "./chat-message-actions-input-fixture";

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-1",
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));

// A mounted hook keeps its chat's clone flow registered: unmount every one.
afterEach(cleanup);

const NEW_SANDBOX: NewStagedSandboxTarget = {
  kind: "new",
  configuration: { kind: "personal" },
  shape: {
    os: "linux",
    cpus: 2,
    memoryMb: 4096,
    diskMb: 20_480,
    region: "us-east",
    idleMinutes: 30,
    destroyAfterRestingMinutes: 10_080,
  },
  name: "",
  wakeString: "Suspend keeps memory",
};

function inputFor(
  setForkTarget: (target: ChatForkDialogTarget | null) => void,
) {
  return chatMessageActionsInput({
    epicId: "epic-1",
    chatId: "chat-1",
    instanceId: "instance-1",
    chatTitle: null,
    setForkTarget,
  });
}

describe("forkAtAssistantMessage's staged sandbox", () => {
  it("lands the fork dialog on the new sandbox a host chip's New row described", () => {
    const setForkTarget =
      vi.fn<(target: ChatForkDialogTarget | null) => void>();
    const { result } = renderHook(() =>
      useChatMessageActions(inputFor(setForkTarget)),
    );

    act(() => {
      result.current.forkAtAssistantMessage(null, "plain", null, {
        initialHostId: null,
        onlyHostIds: null,
        stagedSandbox: NEW_SANDBOX,
        carriesComposerDraft: false,
      });
    });

    expect(setForkTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceChatId: "chat-1",
        initialHostId: null,
        onlyHostIds: null,
        stagedSandbox: NEW_SANDBOX,
      }),
    );
  });

  it("stages no sandbox for a per-message fork", () => {
    const setForkTarget =
      vi.fn<(target: ChatForkDialogTarget | null) => void>();
    const { result } = renderHook(() =>
      useChatMessageActions(inputFor(setForkTarget)),
    );

    act(() => {
      result.current.forkAtAssistantMessage(
        "message-1",
        "plain",
        null,
        FORK_ON_SOURCE_HOST,
      );
    });

    expect(setForkTarget).toHaveBeenCalledWith(
      expect.objectContaining({ stagedSandbox: null }),
    );
  });
});

describe("the chat's clone flow, opened from beside its tile", () => {
  it("opens the fork dialog on the whole chat, carrying the draft, while the tile is mounted", () => {
    const setForkTarget =
      vi.fn<(target: ChatForkDialogTarget | null) => void>();
    const { unmount } = renderHook(() =>
      useChatMessageActions(inputFor(setForkTarget)),
    );

    act(() => {
      expect(openChatClone("instance-1")).toBe(true);
    });

    expect(setForkTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceChatId: "chat-1",
        assistantMessageId: null,
        initialHostId: null,
        onlyHostIds: null,
        stagedSandbox: null,
        carriesComposerDraft: true,
      }),
    );
    unmount();
    expect(openChatClone("instance-1")).toBe(false);
  });
});
