import type { CanonicalTerminalSessionInfo } from "@traycer/protocol/host/terminal/unary-schemas";

/**
 * Shared "is this a live raw terminal?" predicate for every surface that lists
 * user terminals (the terminals sidebar, the command-palette opener, and the
 * setup card's liveness check). `terminal.list` can also report a
 * `terminal-agent` PTY, which no surface opens. Plain terminals
 * (including a worktree-setup shell, which stays a live interactive terminal
 * after setup finishes) are shown while their PTY is running; an exited session
 * is on its way out via grace eviction.
 */
export function isVisibleRawTerminalSession(
  session: CanonicalTerminalSessionInfo,
): boolean {
  return session.sessionKind === "terminal" && session.status === "running";
}

/**
 * A host's terminal.list mixes landing sessions and sessions from different
 * epics. Check scope first so a landing PTY cannot appear inside an epic.
 */
export function isVisibleEpicTerminalSession(
  session: CanonicalTerminalSessionInfo,
  epicId: string,
): boolean {
  return (
    session.scope.kind === "epic" &&
    session.scope.epicId === epicId &&
    isVisibleRawTerminalSession(session)
  );
}
