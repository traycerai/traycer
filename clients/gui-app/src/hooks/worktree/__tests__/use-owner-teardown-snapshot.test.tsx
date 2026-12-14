import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ChatManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import { useOwnerTeardownSnapshot } from "@/hooks/worktree/use-owner-teardown-snapshot";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  disposeManagedCommandChatSessions,
  installManagedCommandChatSession,
} from "@/stores/managed-commands/test-support/managed-command-chat-session";

const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";
const HOST_ID = "host-1";
const WORKTREE = "/work/repo";

function runningShell(over: Partial<ChatManagedCommand>): ChatManagedCommand {
  return {
    id: "cmd-1",
    monitoring: false,
    description: "dev server",
    command: "bun run dev",
    cwd: WORKTREE,
    cadence: null,
    status: { state: "running", pid: 4410, startedAtMs: 10 },
    chatId: CHAT_ID,
    relaunchOnHostRestart: false,
    createdAtMs: 10,
    updatedAtMs: 10,
    ...over,
  };
}

afterEach(() => {
  cleanup();
  disposeManagedCommandChatSessions();
});

describe("useOwnerTeardownSnapshot", () => {
  it("does not claim managed shells when the owner's chat handle is not registered", () => {
    const { result } = renderHook(() =>
      useOwnerTeardownSnapshot({
        epicId: EPIC_ID,
        hostId: HOST_ID,
        ownerKind: "chat",
        ownerId: CHAT_ID,
        ownerLabel: "Agent",
        hasActiveTurn: false,
      }),
    );

    const snapshot = result.current([WORKTREE]);

    expect(
      snapshot.stopTargets.filter(
        (target) => target.kind === "supervised-shell",
      ),
    ).toEqual([]);
  });

  it("counts the chat's shells on this host and leaves out one running elsewhere", () => {
    const session = installManagedCommandChatSession({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      hostId: HOST_ID,
    });
    act(() => {
      session.setCommands([
        runningShell({ id: "local" }),
        runningShell({ id: "remote", hostId: "host-2" }),
      ]);
    });
    const { result } = renderHook(() =>
      useOwnerTeardownSnapshot({
        epicId: EPIC_ID,
        hostId: HOST_ID,
        ownerKind: "chat",
        ownerId: CHAT_ID,
        ownerLabel: "Agent",
        hasActiveTurn: false,
      }),
    );

    const snapshot = result.current([WORKTREE]);

    expect(
      snapshot.stopTargets.flatMap((target) =>
        target.kind === "supervised-shell" ? [target.commandId] : [],
      ),
    ).toEqual(["local"]);
  });

  it("uses the mounted tile's bound handle after its registry entry is released", () => {
    const session = installManagedCommandChatSession({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      hostId: HOST_ID,
    });
    session.setCommands([runningShell({ id: "bound-shell", cwd: WORKTREE })]);
    const handle = getChatSessionRegistry().peek(EPIC_ID, CHAT_ID, HOST_ID);
    if (handle === null) throw new Error("expected the registered chat");
    session.dispose();
    expect(getChatSessionRegistry().peek(EPIC_ID, CHAT_ID, HOST_ID)).toBeNull();

    const scope = {
      epicId: EPIC_ID,
      hostId: HOST_ID,
      address: { chatId: CHAT_ID, tileInstanceId: "tile-1" },
      boundHandle: handle,
    };
    const { result } = renderHook(
      () =>
        useOwnerTeardownSnapshot({
          epicId: EPIC_ID,
          hostId: HOST_ID,
          ownerKind: "chat",
          ownerId: CHAT_ID,
          ownerLabel: "Agent",
          hasActiveTurn: false,
        }),
      {
        wrapper: ({ children }) => (
          <ChatTileSessionContext value={scope}>
            {children}
          </ChatTileSessionContext>
        ),
      },
    );

    expect(
      result
        .current([WORKTREE])
        .stopTargets.filter((target) => target.kind === "supervised-shell"),
    ).toMatchObject([{ kind: "supervised-shell", commandId: "bound-shell" }]);
  });
});
