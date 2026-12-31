import { noteListJoin, withListTrigger } from "@/lib/list-reads";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { AuthService } from "@/lib/auth/auth-service";
import { useHostBinding } from "@/lib/host";
import { useChatServing } from "@/lib/chats/chat-serving-witness";
import { useChatStreamSyncState } from "@/hooks/chats/use-chat-stream-sync-state";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import {
  lastSeenAt,
  useChatSandboxState,
} from "@/hooks/sandboxes/use-chat-sandbox-state";
import {
  sandboxConfigurationOf,
  useSandboxConfigurations,
} from "@/hooks/sandboxes/use-sandbox-configurations";
import {
  fetchSandboxListObservation,
  sandboxListQueryOptions,
  sandboxListReadAfter,
  sandboxListReadBoundary,
  useSandboxRow,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import type { SandboxArrival } from "@/hooks/sandboxes/use-sandbox-arrival";
import type {
  ChatSandboxState,
  ConnectingChatSandbox,
} from "@/lib/sandboxes/chat-sandbox-state";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

interface LifecycleActivity {
  readonly hostId: string;
  readonly known: boolean;
  readonly listed: boolean;
  readonly disconnected: boolean;
  readonly serving: string | null;
}

interface LifecycleSignal extends LifecycleActivity {
  readonly auth: AuthService | null;
  readonly userId: string | null;
}

interface LifecycleEdge {
  readonly boundary: number;
}

interface LifecycleObservation {
  readonly signal: LifecycleSignal;
  readonly edge: LifecycleEdge;
  readonly revision: LifecycleEdge | null;
}

/** Only an owner lifecycle edge starts a read, never a pool transcript retry. */
function lifecycleReadRequired(
  before: LifecycleSignal,
  after: LifecycleSignal,
  atRest: boolean,
): boolean {
  if (!after.known) return false;
  const rebound =
    before.auth !== after.auth ||
    before.userId !== after.userId ||
    before.hostId !== after.hostId;
  if (rebound || !before.known) return after.disconnected || atRest;
  if (after.disconnected && !before.disconnected) return true;
  return (
    after.serving !== null &&
    before.serving !== after.serving &&
    (before.serving !== null || atRest)
  );
}

/** Record the edge before children can paint stale awake availability. */
function useLifecycleRevision(
  signal: LifecycleSignal,
  atRest: boolean,
): LifecycleEdge | null {
  const [observation, setObservation] = useState<LifecycleObservation>(() => {
    const edge = { boundary: sandboxListReadBoundary() };
    return {
      signal,
      edge,
      revision: signal.known && (signal.disconnected || atRest) ? edge : null,
    };
  });
  const before = observation.signal;
  const sameEdge =
    before.auth === signal.auth &&
    before.userId === signal.userId &&
    before.hostId === signal.hostId &&
    before.disconnected === signal.disconnected &&
    before.serving === signal.serving;
  if (sameEdge && before.known === signal.known) return observation.revision;
  // The list sent after a disconnect may itself identify the sandbox.
  const edge =
    sameEdge && signal.known && signal.listed
      ? observation.edge
      : { boundary: sandboxListReadBoundary() };
  const revision = lifecycleReadRequired(before, signal, atRest)
    ? edge
    : observation.revision;
  setObservation({ signal, edge, revision });
  return revision;
}

/**
 * What a tile shows of the chat from its own host: nothing (`none`), its copy
 * over an open connection (`current`), what a dropped one left (`dropped`), or
 * that the host closed it (`refused`).
 */
export type HostCopyOnScreen = "none" | "current" | "dropped" | "refused";

interface LiveChatOwner {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly ownerReachable: boolean;
}

/**
 * A live tile's sandbox state: its owner's, and `connecting` while the tile
 * waits for the host's copy of its chat from a sandbox the list calls awake.
 */
export function useLiveChatSandboxState(
  input: LiveChatOwner & {
    readonly hostCopy: HostCopyOnScreen;
    readonly arrival: SandboxArrival;
  },
): { readonly state: ChatSandboxState; readonly reachable: boolean } {
  const { hostCopy, arrival } = input;
  const { state, reachable, reading, doubted } = useOwnerSandboxState(input);
  // The host's copy was on screen when its sandbox began to go: until the list
  // has answered, nothing says yet that it is asleep.
  const leavesHost =
    useOnScreenUntilRead(isHostCopy(hostCopy), reading) && reading && doubted;
  const connecting = useConnectingState(input.hostId, state, {
    late: !leavesHost && arrival === "late",
  });
  const arrives =
    arrival !== null && (hostCopy === "none" || hostCopy === "dropped");
  if (connecting !== null && (arrives || leavesHost))
    return { state: connecting, reachable: false };
  return { state, reachable };
}

/**
 * The state follows the owner's stream, not the pool's reachability. A stream
 * loss or serving change refreshes the shared lists once. That the server calls
 * the chat at rest says nothing else of its sandbox: a running one may have
 * dropped the chat.
 */
function useOwnerSandboxState(input: LiveChatOwner): {
  readonly state: ChatSandboxState;
  readonly reachable: boolean;
  /** Whether that refresh is under way. */
  readonly reading: boolean;
  /** Whether something speaks against a sandbox that the list calls awake. */
  readonly doubted: boolean;
} {
  const { epicId, chatId, hostId, ownerReachable } = input;
  const row = useSandboxRow("hostId", hostId, true);
  const serving = useChatServing({ hostId, epicId, chatId });
  const stream = useChatStreamSyncState(epicId, chatId, hostId);
  const atRest =
    serving !== null &&
    (serving.state !== "live" || serving.ownerHostId !== hostId);
  // A pool transcript reconnect does not mean the sandbox changed state.
  const reachable =
    ownerReachable &&
    (atRest || !stream.hasContent || stream.status === "open");
  const disconnected = !atRest && !reachable;
  const doubted = atRest || !reachable;
  const state = useChatSandboxState(epicId, hostId, reachable);
  const known =
    state.kind === "none" ? row !== undefined : state.kind !== "destroyed";
  const servingKey =
    serving === null
      ? null
      : JSON.stringify([
          serving.ownerHostId,
          serving.state,
          serving.catchingUp,
        ]);
  const reading = useSandboxLifecycleRead(
    {
      hostId,
      known,
      listed: row !== undefined,
      disconnected,
      serving: servingKey,
    },
    atRest,
  );

  if (state.kind === "unreachable" && reading) {
    return {
      state: { kind: "pending", name: state.sandbox.displayName },
      reachable: false,
      reading,
      doubted,
    };
  }
  return { state, reachable, reading, doubted };
}

function isHostCopy(hostCopy: HostCopyOnScreen): boolean {
  return hostCopy === "current" || hostCopy === "dropped";
}

/**
 * The state of a chat that waits for its sandbox; `null` unless the list calls
 * that awake and `otherwise` has nothing more to say of it.
 */
function useConnectingState(
  hostId: string,
  otherwise: ChatSandboxState,
  { late }: { readonly late: boolean },
): ConnectingChatSandbox | null {
  const row = useSandboxRow("hostId", hostId, true);
  const configurations = useSandboxConfigurations();
  const entry = useHostDirectoryEntry(hostId);
  if (row?.state !== "awake" || !saysNothingOfRest(otherwise)) return null;
  return {
    kind: "connecting",
    sandbox: row,
    configuration: sandboxConfigurationOf(row, configurations),
    late,
    lastSeenAt: lastSeenAt(entry),
    otherwise,
  };
}

function saysNothingOfRest({ kind }: ChatSandboxState): boolean {
  return kind === "none" || kind === "unreachable" || kind === "pending";
}

/** `onScreen`, kept after it ends for as long as a list read is under way. */
function useOnScreenUntilRead(onScreen: boolean, reading: boolean): boolean {
  const [kept, setKept] = useState(onScreen);
  const keeps = onScreen || (kept && reading);
  if (keeps !== kept) setKept(keeps);
  return keeps;
}

/** Reconcile each lifecycle edge with a read sent after it, under its account. */
function useSandboxLifecycleRead(
  activity: LifecycleActivity,
  atRest: boolean,
): boolean {
  const binding = useHostBinding();
  const auth = binding === null ? null : binding.auth;
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const signedIn = useAuthStore((state) => state.status === "signed-in");
  const queryClient = useQueryClient();
  const revision = useLifecycleRevision({ ...activity, auth, userId }, atRest);
  const [completedRevision, setCompletedRevision] =
    useState<LifecycleEdge | null>(null);
  const directory = binding === null ? null : binding.directory;
  useEffect(() => {
    if (revision === null || auth === null || !signedIn) return;
    let active = true;
    const isActive = (): boolean => active;
    const refresh = async (): Promise<void> => {
      // A list observer may have started the read during this same mount.
      const queryKey = sandboxQueryKeys.list(auth, userId);
      const shared = sandboxListReadAfter(
        queryClient,
        queryKey,
        revision.boundary,
      );
      await Promise.all([
        shared === null
          ? queryClient.cancelQueries({ queryKey, exact: true })
          : undefined,
        queryClient.cancelQueries({
          queryKey: authQueryKeys.registeredHosts(auth, userId),
          exact: true,
        }),
      ]);
      // The live tile may be replaced by its published copy while the
      // cancellation settles. That copy still needs this shared read;
      // only an account change prevents it from starting.
      const account = useAuthStore.getState();
      if (
        account.status !== "signed-in" ||
        (account.contextMetadata?.userId ?? null) !== userId
      )
        return;
      // Host chips read the registry as well as the directory and sandbox list.
      void withListTrigger(queryClient, "chat-lifecycle:reconcile", () =>
        queryClient.invalidateQueries({
          queryKey: authQueryKeys.registeredHosts(auth, userId),
          exact: true,
          refetchType: "all",
        }),
      );
      void directory?.refresh();
      try {
        if (shared === null)
          noteListJoin(queryClient, queryKey, "chat-lifecycle:reconcile");
        await (shared ??
          fetchSandboxListObservation(
            queryClient,
            sandboxListQueryOptions(
              auth,
              userId,
              true,
              "chat-lifecycle:reconcile",
            ),
          ));
      } catch {
        // The shared query retains its error and last good answer.
      }
      if (isActive()) setCompletedRevision(revision);
    };
    void refresh();
    return () => {
      active = false;
    };
  }, [auth, userId, revision, directory, queryClient, signedIn]);

  return auth !== null && signedIn && completedRevision !== revision;
}
