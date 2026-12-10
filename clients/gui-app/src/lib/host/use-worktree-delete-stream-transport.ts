import { useCallback, useEffect, useRef } from "react";
import { useHostClient, useHostDirectory } from "@/lib/host";
import { useRunnerHost } from "@/providers/use-runner-host";
import { openOneShotStreamTransport } from "@/lib/host/one-shot-stream-transport";
import type { DurableStreamTransport } from "@/lib/host/durable-stream-transport";
import { dialableHostEndpoint } from "@/lib/host/transport-key";
import {
  pressEndedError,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";

/** What a refused open names: every worktree delete stream is this method's. */
const WORKTREE_DELETE_STREAM_METHOD = "worktree.deleteByPath";

/** The worktree delete streams one press may open, each on that press alone. */
export type WorktreeDeleteStreamOpener = (
  press: WritePress,
) => (hostId: string) => DurableStreamTransport;

/**
 * Opener for the Settings ▸ Worktrees `worktree.deleteByPath` stream transport.
 *
 * The delete is a ONE-SHOT, side-effecting host operation (teardown script + git
 * removal). It must survive the Worktrees tile unmounting so a backgrounded
 * delete keeps its socket (ownership lives in `useWorktreeDeleteRun`), but it
 * must NOT silently re-run if the machine sleeps/wakes or the host respawns -
 * every reconnect re-sends the stream's `subscribe` frame, which re-runs the
 * pipeline host-side. So unlike the chat/terminal durable factory this wires no
 * wake/endpoint re-dial and passes `auth: null` (see `openOneShotStreamTransport`):
 * a dropped socket surfaces the failure instead of re-issuing the delete.
 *
 * Each opener belongs to the press that asked for the delete. It refuses to
 * open once that press's sign-in ended, checked with no await before the user
 * and bearer are read, and its bearer answers null from then on, so a delete
 * pressed under one sign-in never dials as another, however long after the
 * press its stream opens or redials. An open counts as a leg of the press.
 *
 * `endpoint`/`bearer` are read live per dial through a ref refreshed each render
 * so a credential rotation is reflected, mirroring the durable factory's
 * stale-capture-proofing.
 */
export function useWorktreeDeleteStreamTransportFactory(): WorktreeDeleteStreamOpener {
  const directory = useHostDirectory();
  const globalClient = useHostClient();
  const { authnBaseUrl, hostTokens } = useRunnerHost();
  const liveRef = useRef({ directory, globalClient, authnBaseUrl, hostTokens });
  useEffect(() => {
    liveRef.current = { directory, globalClient, authnBaseUrl, hostTokens };
  });
  return useCallback(
    (press: WritePress) => (hostId: string) => {
      if (writePressEnded(press)) {
        throw pressEndedError(press, WORKTREE_DELETE_STREAM_METHOD, null, null);
      }
      const target = liveRef.current.directory.findById(hostId);
      if (target === null) {
        // The worktrees panel only starts a delete for a host row it is already
        // rendering from this same directory, so an absent entry here means the
        // panel and the directory disagreed — a caller bug, not a condition to
        // degrade from gracefully.
        throw new Error(`No directory entry for host ${hostId}`);
      }
      const userId = liveRef.current.globalClient.getRequestContextUserId();
      if (userId === null) {
        // The worktrees panel only renders (and can start a delete) once the
        // global client has a signed-in user, so a null here is likewise a
        // caller-bug condition, not one to degrade from gracefully.
        throw new Error(`No signed-in user for host ${hostId}`);
      }
      const transport = openOneShotStreamTransport({
        target,
        userId,
        endpoint: () =>
          dialableHostEndpoint(liveRef.current.directory.findById(hostId)),
        bearer: () =>
          writePressEnded(press)
            ? null
            : (liveRef.current.globalClient.getRequestContext()?.credentials ??
              null),
        authnBaseUrl: liveRef.current.authnBaseUrl,
        hostTokens: liveRef.current.hostTokens,
      });
      // Counted only once the stream exists: an open that threw dialled nothing.
      void press.legs.send(() => Promise.resolve());
      return transport;
    },
    [],
  );
}
