import type { CreateArtifactRequest } from "@traycer/protocol/host/epic/unary-schemas";
import {
  isMarkdownArtifactKind,
  type CreatableArtifactKind,
} from "@/lib/artifacts/node-display";
import { pruneRecoveryTiles } from "@/lib/tab-recovery/history";
import { useQueryClient } from "@tanstack/react-query";

import {
  hostClientUnavailableError,
  useHostMutation,
} from "@/hooks/host/use-host-query";
import {
  epicIndexConfirmationOf,
  subscribeToEpicIndexConfirmationLoss,
} from "@/hooks/epic/use-epic-index-question";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { isEditableRole } from "@/lib/epic-permissions";
import type { HostRpcRegistry } from "@/lib/host";
import { listedArtifactsOf } from "@/lib/registries/artifact-record-port";
import { handleHostClients } from "@/lib/registries/epic-session-registry";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  ExpiredEpicWriteOutcomeError,
  PoolReplacementAbandonedWriteError,
  poolReplacementWriteFailureDetail,
  SupersededEpicWriteError,
} from "@/lib/local-epic-write-outcome";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { toastIndeterminateHostWrite } from "@/lib/owner-host-write-error-toast";
import { writeKeyForVariables } from "@/lib/host/write-retry-keys";
import { appLogger } from "@/lib/logger";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  useMaybeOpenEpicHandle,
  useOpenEpicHandle,
} from "@/providers/use-open-epic-handle";
import type { CommandRecord } from "@traycer-clients/shared/replica-runtime";
import type { LaneArtifactIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  HostRequestAbortedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { identityOf } from "@/stores/epics/open-epic/lane-write-evidence";
import {
  isUnconfirmedWriteExpiry,
  sameLaneIdentity,
  type EpicWriteCommandIntent,
} from "@/stores/epics/open-epic/runtime/epic-write-command";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { DeleteAdoptionWitness } from "@/stores/epics/open-epic/runtime/epic-write-adoption-baseline";
import { toast } from "sonner";
import { useStore } from "zustand";
import { useCallback } from "react";
import { useWriteFieldBusy } from "@/hooks/epic/use-write-field-busy";

function writeFailureDescription(error: Error): string | undefined {
  return error instanceof PoolReplacementAbandonedWriteError
    ? (poolReplacementWriteFailureDetail() ?? undefined)
    : error.message;
}

interface CommandMutationCallbacks<Response, Variables> {
  readonly onSuccess?: (response: Response, variables: Variables) => void;
  readonly onError?: (error: Error, variables: Variables) => void;
}

/**
 * Enqueues `intent` and waits for its terminal state.
 *
 * A rejection is thrown as a `HostRpcError` carrying the authority's own
 * `code` (an unknown one reads as `RPC_ERROR`), not as a bare `Error`: a
 * caller that reports refusals by their code - the sidebar's batch notice,
 * whose members raise no toast of their own - would otherwise see only a
 * generic failure and lose the refusal's guidance (out of disk space,
 * view-only access). `method` names the RPC the write stands for.
 */
async function enqueueAndWait(
  handle: OpenEpicStoreHandle,
  intent: EpicWriteCommandIntent,
  method: string,
): Promise<CommandRecord<EpicWriteCommandIntent> | null> {
  const state = handle.store.getState();
  // AWAITED: the queue is worker-side now, so it mints the id over the bridge.
  // A `Promise<string | null>` here is TRUTHY, so the `=== null` refusal check
  // below would pass for a refused write and hand a promise to
  // `waitForWriteCommand` as if it were an id.
  const submission =
    intent.kind === "delete-artifact"
      ? state.enqueueWriteCommand(intent)
      : state.submitWriteCommand(intent);
  if (submission === "busy") return null;
  const commandId = await submission;
  if (commandId === null) {
    throw new Error("The write was refused by the current task projection");
  }
  const command = await state.waitForWriteCommand(commandId);
  if (command.state === "committed") return command;
  if (isUnconfirmedWriteExpiry(command.resolution)) {
    throw new ExpiredEpicWriteOutcomeError();
  }
  if (command.resolution?.kind === "rejected") {
    throw HostRpcError.fromWireEnvelope(
      {
        code: command.resolution.code,
        message: command.resolution.reason,
      },
      commandId,
      method,
    );
  }
  throw new SupersededEpicWriteError();
}

/**
 * EVERY MUTATION HERE ADDRESSES THE EPIC SESSION'S HOST, never the app-wide
 * one, because an artifact is a row IN an Epic and the Epic is projected from
 * exactly one machine.
 *
 * These used to resolve `useHostClient()`. That is the ambient effective host,
 * and it and the session host disagree for a bounded but entirely reachable
 * window: `EpicSessionProvider` keeps the previous handle registered and
 * RENDERED while its replacement establishes, and after a re-point that
 * failed. Only the canvas is made inert for that window (`epic-shell.tsx`
 * passes `readOnly` to the tile subtree alone) - the sidebar is hoisted beside
 * it and stays fully interactive. So a Delete clicked on a row projected from
 * host A was sent to host B: at best a not-found failure, at worst a delete
 * applied to whatever B has under that id.
 *
 * Every call site of these four hooks is inside the Epic shell (sidebar tree,
 * artifact tiles, the canvas tab rename), so there is no consumer for which
 * "the surrounding session" is the wrong question - checked rather than
 * assumed.
 *
 * A null client (no surrounding session) is REFUSED by `useHostMutation`
 * rather than silently redirected, which is the difference that matters here:
 * `useHostClientForHostId(null)` would have followed the effective host and
 * reproduced the defect on the exact render where the session is absent.
 *
 * ## Why the three command-backed hooks take an `artifactId`
 *
 * `isPending` is a per-AFFORDANCE flag - every consumer feeds it to one row's
 * `disabled` and one row's spinner (`ticket-tile`, `story-tile`,
 * `switcher-row-actions`, `epic-sidebar-artifact-tree`). Matching on the
 * command KIND alone made it epic-wide: one artifact's in-flight status change
 * disabled and spun every status pill in the epic, and an offline-RETAINED
 * command held all of them for as long as the queue retained it
 * (`command-overlay.ts`). So each hook is told which artifact it speaks for
 * and matches the intent's own `artifactId`, which every artifact-shaped
 * intent already carries.
 *
 * `string | null`, not `string`, because THREE of the nine production callers
 * genuinely speak for no single artifact: the sidebar's bulk-delete controller
 * (`epic-sidebar.tsx`), which dispatches one `mutateAsync` per selected row,
 * and the two rename commit hooks - `useSwitcherRename` and its desktop twin
 * `useRenameCanvasTab` - whose node id arrives as an argument to the returned
 * callback rather than as a value at hook-call time. None of the three reads
 * `isPending`; the bulk dialog has its own `deletePending`. `null` reports
 * `false` rather than "any", so a caller that starts reading it gets an inert
 * flag instead of a resurrected epic-wide one.
 */

type CreateArtifactVariables = CreateArtifactRequest & {
  artifactType: CreatableArtifactKind;
};

/**
 * One press of Add on a task read through its index lane. The create goes out,
 * and is sent again after a lost answer, only while what it was pressed on
 * stands: the same index confirmation and client, a role that may edit, and
 * for a child the same parent, live under that confirmation.
 */
interface PagedCreatePress {
  /** The key of the variables pressed with, which a press again with them keeps. */
  readonly writeKey: string;
  /** Settles once the parent is answered, or no longer can be. */
  readonly parentAnswered: Promise<void>;
  /** Read as the request leaves each queue, dial and retry it waits on. */
  readonly signal: AbortSignal;
  /** Whether the press's own check stopped the request. */
  readonly hasStopped: () => boolean;
  readonly release: () => void;
}

interface PressedParent {
  readonly answered: Promise<void>;
  readonly stands: () => boolean;
  readonly release: () => void;
}

/**
 * By the copy of the variables each press submits, never by the caller's own
 * object: a second press with that object must not touch the first one's check.
 */
const pagedCreatePresses = new WeakMap<object, PagedCreatePress>();

function confirmedIdentity(
  session: ArtifactIndexSession,
  artifactId: string,
): LaneArtifactIdentity | null {
  const view = readArtifactPin(session, artifactId, "row");
  return view.state === "live" && session.pinAnswerConfirmed(artifactId)
    ? identityOf(view.row.artifact)
    : null;
}

/**
 * The artifact a press on `artifactId` saw: its confirmed pin, or the row a
 * level draws. A row stays drawn while its range is read again, so a range
 * behind its level still says what was pressed.
 */
function pressedIdentity(
  session: ArtifactIndexSession,
  artifactId: string,
): LaneArtifactIdentity | null {
  const confirmed = confirmedIdentity(session, artifactId);
  if (confirmed !== null) return confirmed;
  const state = session.store.getState();
  const current = listedArtifactsOf(state, artifactId).at(0);
  if (current !== undefined) return identityOf(current);
  for (const level of Object.values(state.levels)) {
    for (const { rows } of level.ranges) {
      for (const row of rows) {
        if (row.row === "artifact" && row.artifact.id === artifactId)
          return identityOf(row.artifact);
      }
    }
  }
  return null;
}

/**
 * Binds a child to the parent the press saw, and pins that parent for as long
 * as the create lasts: a tree row holds no pin, and a drawn row does not prove
 * its artifact is still there. A press that saw no parent never stands.
 */
function pressParent(
  session: ArtifactIndexSession,
  confirmation: string,
  parentId: string,
): PressedParent {
  const pressed = pressedIdentity(session, parentId);
  if (pressed === null) {
    return {
      answered: Promise.resolve(),
      stands: () => false,
      release: () => undefined,
    };
  }
  const releasePin = session.acquirePin(parentId, "row");
  const ended = new AbortController();
  const stopWatching = subscribeToEpicIndexConfirmationLoss(
    session,
    confirmation,
    () => ended.abort(),
  );
  return {
    answered: session
      .awaitPinAnswer(parentId, "row", ended.signal)
      .then(() => undefined),
    stands: () => {
      const current = confirmedIdentity(session, parentId);
      return current !== null && sameLaneIdentity(current, pressed);
    },
    release: () => {
      stopWatching();
      ended.abort();
      releasePin();
    },
  };
}

function mayCreateIn(
  state: OpenEpicState,
  authorityEpoch: string | null,
): boolean {
  const mode = state.artifactRecordMode;
  return (
    !state.accessLost &&
    state.epicDeleted === null &&
    isEditableRole(state.permissionRole) &&
    mode?.pair === "state2Index1" &&
    mode.authorityEpoch === authorityEpoch
  );
}

/** `null` where the task's records come as a whole list, which no index answers for. */
function pressPagedCreate(
  handle: OpenEpicStoreHandle | null,
  session: ArtifactIndexSession | null,
  client: HostClient<HostRpcRegistry> | null,
  variables: CreateArtifactVariables,
): PagedCreatePress | null {
  if (handle === null) return null;
  const opened = handle.store.getState();
  const mode = opened.artifactRecordMode ?? opened.artifactRecordDisplayMode;
  if (mode?.pair !== "state2Index1") return null;
  const { parentId } = variables;
  const confirmation =
    session === null ? null : epicIndexConfirmationOf(session);
  const hostId = client?.getActiveHostId() ?? null;
  const parent =
    session === null || confirmation === null || parentId === null
      ? null
      : pressParent(session, confirmation, parentId);
  const stands = (): boolean =>
    session !== null &&
    confirmation !== null &&
    epicIndexConfirmationOf(session) === confirmation &&
    client?.getActiveHostId() === hostId &&
    (!handleHostClients.has(handle) ||
      handleHostClients.get(handle) === client) &&
    mayCreateIn(
      handle.store.getState(),
      session.store.getState().authorityEpoch,
    ) &&
    (parent === null || parent.stands());
  let stopped = false;
  return {
    writeKey: writeKeyForVariables(variables),
    parentAnswered: parent?.answered ?? Promise.resolve(),
    signal: guardHostDispatch(new AbortController().signal, () => {
      const current = stands();
      if (!current) stopped = true;
      return current;
    }),
    hasStopped: () => stopped,
    release: () => parent?.release(),
  };
}

/**
 * Mutation hook for epic.createArtifact.
 * Pending state is on the affordance; success is silent (the Y.Doc
 * stream delivers the new row); failure shows a toast.
 */
export function useEpicCreateArtifact() {
  const client = useEpicSessionHostClient();
  const handle = useMaybeOpenEpicHandle();
  const session = useArtifactIndexSession();
  const mutation = useHostMutation({
    client,
    method: "epic.createArtifact",
    // The host mints the artifact's id, so a create sent twice without a key
    // makes two artifacts.
    idempotencyKey: (variables) =>
      pagedCreatePresses.get(variables)?.writeKey ??
      writeKeyForVariables(variables),
    // 1.0 knows the markdown kinds only; a canvas sent to a host still on 1.0
    // would fail the projected schema, so refuse it here instead of on the wire.
    requiredHostMethodVersion: (variables) =>
      isMarkdownArtifactKind(variables.artifactType)
        ? null
        : { method: "epic.createArtifact", version: { major: 1, minor: 1 } },
    // The submitted object itself: `prepareRequest` finds its press by it.
    mapVariables: (variables: CreateArtifactVariables) => variables,
    // Before the dispatch checks the press's sign-in, never between that check
    // and the send.
    prepareRequest: async (request) => {
      await pagedCreatePresses.get(request)?.parentAnswered;
      return request;
    },
    dispatchSignalFor: (variables) => pagedCreatePresses.get(variables)?.signal,
    // An abort is otherwise silent, as a person's own navigation. A create
    // stopped by its press's check reads as one with no client to send it.
    mapDispatchError: (cause, variables) =>
      cause instanceof HostRequestAbortedError &&
      pagedCreatePresses.get(variables)?.hasStopped() === true &&
      hostWriteFailureOutcome(cause, null) === "not-sent"
        ? hostClientUnavailableError(cause.method)
        : cause,
    options: {
      onMutate: () => client?.getActiveHostId() ?? null,
      onSuccess: (_data, variables) => {
        Analytics.getInstance().track(AnalyticsEvent.ArtifactCreated, {
          kind: variables.artifactType,
        });
      },
      onError: (error, variables, hostId) => {
        const stoppedInDoubt =
          error instanceof HostRequestAbortedError &&
          pagedCreatePresses.get(variables)?.hasStopped() === true;
        if (
          (hostId === POOL_HOST_ID || stoppedInDoubt) &&
          hostWriteFailureOutcome(error, hostId ?? null) === "unknown"
        ) {
          // The artifact tree comes from the addressed session's stream.
          toastIndeterminateHostWrite();
          return;
        }
        toastFromHostError(error, "Couldn't create artifact.");
      },
      onSettled: (_data, _error, variables) => {
        pagedCreatePresses.get(variables)?.release();
      },
    },
  });
  // Taken here, before TanStack yields: what the person pressed on.
  const submissionOf = (
    variables: CreateArtifactVariables,
  ): CreateArtifactVariables => {
    const press = pressPagedCreate(handle, session, client, variables);
    if (press === null) return variables;
    const submission = { ...variables };
    pagedCreatePresses.set(submission, press);
    return submission;
  };
  const mutate: typeof mutation.mutate = (variables, perCall) => {
    mutation.mutate(submissionOf(variables), perCall);
  };
  const mutateAsync: typeof mutation.mutateAsync = (variables, perCall) =>
    mutation.mutateAsync(submissionOf(variables), perCall);
  return { ...mutation, mutate, mutateAsync };
}

/**
 * Mutation hook for epic.deleteArtifact.
 * Caller opens a confirm dialog first; on Delete the button enters
 * pending state; success is silent.
 */
export function useEpicDeleteArtifact(artifactId: string | null) {
  return useEpicDeleteArtifactCommand(artifactId, "individual");
}

/**
 * `useEpicDeleteArtifact` for one delete among several in a batch: the caller
 * reports the batch's failures once (`toastFromOwnerHostBatchWriteFailures`),
 * so a failure here raises no notice of its own.
 */
export function useEpicDeleteArtifactInBatch() {
  return useEpicDeleteArtifactCommand(null, "aggregate");
}

function useEpicDeleteArtifactCommand(
  artifactId: string | null,
  failurePresentation: "individual" | "aggregate",
) {
  const handle = useOpenEpicHandle();
  // The delete itself rides the write-command queue, but the tombstone list is
  // a host QUERY (`epic.deletedArtifacts.list`) rather than a projected slice,
  // so a committed command does not refresh it. This is what the scoped-mutation
  // `invalidateMethods` did before the queue took the write over.
  const client = useEpicSessionHostClient();
  const queryClient = useQueryClient();
  const isPending = useStore(handle.store, (state) =>
    state.writeCommands.some(
      (command) =>
        command.state === "pending" &&
        command.intent.kind === "delete-artifact" &&
        command.intent.artifactId === artifactId,
    ),
  );
  interface Variables {
    readonly epicId: string;
    readonly artifactId: string;
    readonly confirmedWitness?: DeleteAdoptionWitness | null;
  }
  interface Response {
    readonly deleted: boolean;
  }
  const mutateAsync = async (variables: Variables): Promise<Response> => {
    try {
      await enqueueAndWait(
        handle,
        {
          kind: "delete-artifact",
          artifactId: variables.artifactId,
          ...(variables.confirmedWitness === undefined
            ? {}
            : { confirmedWitness: variables.confirmedWitness }),
        },
        "epic.deleteArtifact",
      );
      pruneRecoveryTiles(
        (tile, epicId) =>
          epicId === variables.epicId && tile.id === variables.artifactId,
      );
      Analytics.getInstance().track(AnalyticsEvent.ArtifactDeleted, null);
      const hostId = client?.getActiveHostId() ?? null;
      if (hostId !== null) {
        void queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(
            hostId,
            "epic.deletedArtifacts.list",
          ),
        });
      }
      return { deleted: true };
    } catch (error: unknown) {
      if (error instanceof ExpiredEpicWriteOutcomeError) throw error;
      const normalized =
        error instanceof Error ? error : new Error(String(error));
      if (failurePresentation === "individual") {
        toast.error("Couldn't delete artifact.", {
          description: writeFailureDescription(normalized),
        });
      }
      throw normalized;
    }
  };
  function mutate(variables: Variables): void;
  function mutate(
    variables: Variables,
    callbacks: CommandMutationCallbacks<Response, Variables>,
  ): void;
  function mutate(
    variables: Variables,
    ...callbackList: CommandMutationCallbacks<Response, Variables>[]
  ): void {
    const callbacks = callbackList.length > 0 ? callbackList[0] : undefined;
    // The trailing `.catch` covers the CALLBACKS, not the mutation. Both arms
    // call into caller-supplied `onSuccess` / `onError`, and a throw from
    // either rejects the promise `.then` returns - which `void` then discards.
    // The two-arm form handles the mutation's own rejection and nothing else.
    void mutateAsync(variables)
      .then(
        (response) => callbacks?.onSuccess?.(response, variables),
        (error: Error) => callbacks?.onError?.(error, variables),
      )
      .catch((error: unknown) => {
        appLogger.warn("epic node mutation callback threw", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }
  return { mutate, mutateAsync, isPending };
}

/**
 * Mutation hook for epic.updateArtifactStatus.
 * Only valid for ticket and story artifacts.
 * Pill enters pending state; success is silent.
 */
export function useEpicUpdateArtifactStatus(artifactId: string | null) {
  const handle = useOpenEpicHandle();
  const isPending = useWriteFieldBusy(handle, "status", artifactId);
  interface Variables {
    readonly epicId: string;
    readonly artifactId: string;
    readonly artifactType: "ticket" | "story";
    readonly status: 0 | 1 | 2;
  }
  interface Response {
    readonly updated: boolean;
  }
  const mutateAsync = async (variables: Variables): Promise<Response> => {
    try {
      const result = await enqueueAndWait(
        handle,
        {
          kind: "update-artifact-status",
          artifactId: variables.artifactId,
          artifactType: variables.artifactType,
          status: variables.status,
        },
        "epic.updateArtifactStatus",
      );
      if (result === null) return { updated: false };
      Analytics.getInstance().track(AnalyticsEvent.ArtifactStatusChanged, {
        kind: variables.artifactType,
        status: analyticsTicketStatus(variables.status),
      });
      return { updated: true };
    } catch (error: unknown) {
      if (error instanceof ExpiredEpicWriteOutcomeError) throw error;
      const normalized =
        error instanceof Error ? error : new Error(String(error));
      toast.error("Couldn't update status.", {
        description: writeFailureDescription(normalized),
      });
      throw normalized;
    }
  };
  const mutate = (variables: Variables): void => {
    // CONSUMED, exactly as the delete wrapper above consumes it. `mutateAsync`
    // toasts and then RETHROWS, and a refusal here is ordinary rather than
    // exceptional - `enqueueAndWait` throws on a refused write, a host
    // rejection and a supersede alike - so a bare `void` leaves a rejection
    // nobody handles on every one of them. This is the imitation gap against
    // TanStack's `mutate`, which swallows by design; the toast the AGENTS.md
    // rule mandates already fired inside `mutateAsync`.
    void mutateAsync(variables).then(undefined, () => {});
  };
  return { mutate, mutateAsync, isPending };
}

function analyticsTicketStatus(status: number): 0 | 1 | 2 {
  if (status === 1) return 1;
  if (status === 2) return 2;
  return 0;
}

/**
 * Mutation hook for epic.renameArtifact.
 * Input/title enters pending (read-only) state; success is silent.
 */
export function useEpicRenameArtifact(
  artifactId: string | null,
  trackUserIntent: boolean,
) {
  const handle = useMaybeOpenEpicHandle();
  const isPending = useWriteFieldBusy(handle, "rename", artifactId);
  interface Variables {
    readonly epicId: string;
    readonly artifactId: string;
    readonly title: string;
  }
  interface Response {
    readonly updated: boolean;
  }
  const mutateAsync = useCallback(
    async (variables: Variables): Promise<Response> => {
      try {
        if (handle === null) return { updated: false };
        const result = await enqueueAndWait(
          handle,
          {
            kind: "rename-artifact",
            artifactId: variables.artifactId,
            title: variables.title,
          },
          "epic.renameArtifact",
        );
        if (result === null) return { updated: false };
        if (trackUserIntent) {
          Analytics.getInstance().track(AnalyticsEvent.ArtifactRenamed, null);
        }
        return { updated: true };
      } catch (error: unknown) {
        if (error instanceof ExpiredEpicWriteOutcomeError) throw error;
        const normalized =
          error instanceof Error ? error : new Error(String(error));
        toast.error("Couldn't rename artifact.", {
          description: writeFailureDescription(normalized),
        });
        throw normalized;
      }
    },
    [handle, trackUserIntent],
  );
  const mutate = (variables: Variables): void => {
    // Consumed for the same reason the status wrapper above consumes it: the
    // rename's refusal path is the same `enqueueAndWait` throw, and this
    // surface's callers (the mobile switcher rename) are fire-and-forget.
    void mutateAsync(variables).then(undefined, () => {});
  };
  return { mutate, mutateAsync, isPending };
}
