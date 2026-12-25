import { useEffect, useState } from "react";
import type {
  SetupCardViewModel,
  SetupCardWorkspace,
} from "@/components/chat/segments/setup-card-segment";
import { isVisibleRawTerminalSession } from "@/lib/terminals/terminal-session-filters";
import { worktreeCreateEntries } from "@/lib/worktree/worktree-create-request";
import { call, messageOf, remoteOf } from "../../../../live/directory/rpc";
import { useTranscript } from "../context";

type State = SetupCardWorkspace["state"];

/** The computer never made the worktree, so its setup cannot run again. */
export function notCreated(workspace: SetupCardWorkspace): boolean {
  return workspace.state === "failed" && workspace.retryFolderIntent !== null;
}

export function creationState(workspace: SetupCardWorkspace): State {
  if (notCreated(workspace)) return "failed";
  return workspace.state === "creating" ? "creating" : "ready";
}

export function setupState(workspace: SetupCardWorkspace): State {
  return notCreated(workspace) || workspace.state === "creating"
    ? "setting-up"
    : workspace.state;
}

export function isLive(model: SetupCardViewModel): boolean {
  return (
    model.isActive &&
    model.workspaces.some(
      ({ state }) => state === "creating" || state === "setting-up",
    )
  );
}

export function setupTitle({
  aggregate: { state },
  workspaces,
  isActive,
}: SetupCardViewModel): string {
  const total = workspaces.length;
  if (state === "failed" && workspaces.some(notCreated))
    return "Worktree creation failed";
  if (total > 1)
    switch (state) {
      case "ready":
        return `${total} worktrees ready`;
      case "failed":
        return "Worktree setup failed";
      case "cancelled":
        return "Worktree setup cancelled";
      case "creating":
        return `Creating ${total} worktrees`;
      case "setting-up":
        return `Setting up ${total} worktrees`;
    }
  switch (state) {
    case "ready":
      return "Worktree ready";
    case "failed":
      return "Setup failed";
    case "cancelled":
      return "Setup cancelled";
    case "creating":
      return "Creating worktree";
    case "setting-up":
      return isActive ? "Setting up worktree" : "Worktree setup incomplete";
  }
}

export function setupDetail({ workspaces }: SetupCardViewModel): string {
  const [first] = workspaces;
  if (workspaces.length > 1) {
    const ready = workspaces.filter(({ state }) => state === "ready").length;
    return `${ready} of ${workspaces.length} done`;
  }
  return first.state === "failed" && first.setupExitCode !== null
    ? `${first.label} (exit ${first.setupExitCode})`.trim()
    : first.label;
}

/**
 * The setup terminals still running, read while the card is open; `null`
 * until the computer answers.
 */
export function useRunningTerminals(
  epicId: string,
  state: State,
): ReadonlySet<string> | null {
  const { computer } = useTranscript();
  const { remote } = computer;
  const [running, setRunning] = useState<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (remote === null) return;
    const ended = new AbortController();
    call(
      remote,
      "terminal.list",
      { scope: { kind: "epic", epicId } },
      ended.signal,
    ).then(
      ({ sessions }) =>
        setRunning(
          new Set(
            sessions
              .filter(isVisibleRawTerminalSession)
              .map(({ sessionId }) => sessionId),
          ),
        ),
      () => undefined,
    );
    return () => ended.abort();
  }, [epicId, remote, state]);
  return running;
}

/** Makes the worktree again, or runs its setup again. */
export function useSetupRetry({ aggregate }: SetupCardViewModel): {
  readonly retrying: string | null;
  /** Why the last retry was refused; `null` when it was taken. */
  readonly refusal: string | null;
  readonly retry: (workspace: SetupCardWorkspace) => Promise<boolean>;
} {
  const { computer } = useTranscript();
  const [retrying, setRetrying] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const { epicId, ownerId, ownerKind } = aggregate;
  return {
    retrying,
    refusal,
    retry: async ({ workspacePath, retryFolderIntent }) => {
      setRetrying(workspacePath);
      setRefusal(null);
      const owner = { epicId, ownerId, ownerKind };
      try {
        if (retryFolderIntent === null) {
          await call(
            remoteOf(computer),
            "worktree.retrySetup",
            { ...owner, workspacePath },
            null,
          );
          return true;
        }
        const { perEntry } = await call(
          remoteOf(computer),
          "worktree.create",
          { ...owner, entries: worktreeCreateEntries([retryFolderIntent]) },
          null,
        );
        const failed = perEntry.find(
          (entry) => entry.workspacePath === workspacePath && !entry.ok,
        );
        if (failed === undefined) return true;
        setRefusal(failed.errorMessage ?? "Couldn't create worktree.");
        return false;
      } catch (error) {
        setRefusal(messageOf(error) || "Couldn't retry setup.");
        return false;
      } finally {
        setRetrying(null);
      }
    },
  };
}
