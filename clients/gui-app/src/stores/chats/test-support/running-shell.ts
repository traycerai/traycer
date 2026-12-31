import type { ManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";

export function runningShell(chatId: string): ManagedCommand {
  return {
    id: `cmd-${chatId}`,
    monitoring: false,
    description: "dev server",
    command: "tail -f deploy.log",
    cwd: "/work/repo",
    cadence: { debounceMs: 500, maxWaitMs: 15_000, throttleMs: 5_000 },
    status: { state: "running", pid: 4242, startedAtMs: 1 },
    chatId,
    relaunchOnHostRestart: false,
    createdAtMs: 1,
    updatedAtMs: 1,
  };
}
