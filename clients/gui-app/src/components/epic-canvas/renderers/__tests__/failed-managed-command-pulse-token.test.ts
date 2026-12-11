import { describe, expect, it } from "vitest";
import type { ChatManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import { CHAT_DOCK_FAILURE_PULSE_PREFIX } from "@/components/chat/chat-dock-compact-chip";
import { failedManagedCommandPulseToken } from "@/components/epic-canvas/renderers/use-chat-dock-chrome";

function failedShell(over: Partial<ChatManagedCommand>): ChatManagedCommand {
  return {
    id: "cmd-1",
    monitoring: false,
    description: "build",
    command: "bun run build",
    cwd: "/work/repo",
    cadence: null,
    status: { state: "exited", exitCode: 1, signal: null, exitedAtMs: 90 },
    chatId: "chat-1",
    relaunchOnHostRestart: false,
    createdAtMs: 10,
    updatedAtMs: 90,
    ...over,
  };
}

describe("failedManagedCommandPulseToken", () => {
  it("rings for a shell that failed on another computer", () => {
    expect(
      failedManagedCommandPulseToken([
        failedShell({ id: "remote", hostId: "host-2" }),
      ]),
    ).toBe(`${CHAT_DOCK_FAILURE_PULSE_PREFIX}remote`);
  });

  it("stays quiet while a remote shell's stop is still owed", () => {
    expect(
      failedManagedCommandPulseToken([
        failedShell({ id: "failed", hostId: "host-2" }),
        failedShell({
          id: "stopping",
          hostId: "host-2",
          status: { state: "running", pid: 1, startedAtMs: 100 },
          stopPending: true,
          updatedAtMs: 100,
        }),
      ]),
    ).toBeNull();
  });

  it("does not let a shell of unknown status outrank an earlier failure", () => {
    expect(
      failedManagedCommandPulseToken([
        failedShell({ id: "failed" }),
        failedShell({
          id: "unknown",
          hostId: "host-2",
          status: {
            state: "exited",
            exitCode: 0,
            signal: null,
            exitedAtMs: 200,
          },
          statusUnknown: true,
          updatedAtMs: 200,
        }),
      ]),
    ).toBe(`${CHAT_DOCK_FAILURE_PULSE_PREFIX}failed`);
  });
});
