import {
  useMutation,
  type Mutation,
  type UseMutationResult,
} from "@tanstack/react-query";
import { toast } from "sonner";
import {
  HostRpcError,
  withHostRpcErrorBoundary,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { IHostDirectoryService } from "@traycer-clients/shared/host-client/host-runtime";
import {
  managedCommandControlResponseSchema,
  type ManagedCommand,
  type ManagedCommandHeldReleaseFailure,
  type ManagedCommandHeldReleaseUnattributed,
} from "@traycer/protocol/host/managed-command/unary-schemas";
import {
  useIsMutatingOf,
  useMutationStateOf,
} from "@/hooks/use-mutation-state-of";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  failedOnPress,
  onWritePress,
  sendOnPress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import {
  useHostClient,
  useHostDirectory,
  type HostRpcRegistry,
} from "@/lib/host";
import { buildDialableHostClient } from "@/hooks/host/use-host-client-for";
import {
  hostClientUnavailableError,
  withHostMutationLifecycleBoundary,
} from "@/hooks/host/use-host-query";
import { managedCommandMutationKeys } from "@/lib/query-keys";
import { toastFromHostError } from "@/lib/host-error-toast";
import { isOwnerHostUnreachableFailure } from "@/lib/owner-host-write-error-toast";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatNoun } from "@/lib/display-title";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";

/**
 * The three human capabilities over a managed command: start,
 * stop, delete. There is deliberately no create or edit - authoring is the
 * agent's job.
 *
 * Each pins a transient client to the command's OWN host rather than the app
 * default, the way `resources.kill` does: these act on a specific process on a
 * specific machine, and a host switch mid-flight must not redirect them. The
 * list stream pushes the resulting state to every subscriber, so there is
 * nothing to invalidate on success.
 */
export interface ManagedCommandLifecycleVariables {
  readonly dispatchSignal?: AbortSignal;
  readonly hostId: string;
  readonly epicId: string;
  readonly commandId: string;
}

type LifecycleMethod = "managedCommand.start" | "managedCommand.delete";

// A delayed lifecycle press is valid only while the same pane can act.
// Keep the local signal off the wire and leave unbound calls untouched.
function sendShellAction<
  Method extends
    | LifecycleMethod
    | "managedCommand.stop"
    | "managedCommand.configure"
    | "managedCommand.stopRemote",
>(
  client: HostClient<HostRpcRegistry>,
  dispatchSignal: AbortSignal | undefined,
  method: Method,
  params: RequestOfMethod<HostRpcRegistry, Method>,
) {
  if (!dispatchSignal) return client.request(method, params);
  return client.requestWithOptions(method, params, {
    idempotencyKey: null,
    responseTimeoutMs: null,
    requiredHostMethodVersion: null,
    signal: undefined,
    dispatchSignal,
  });
}

/**
 * Resolve the per-command host client from an already-looked-up directory
 * entry. Both "no such host in the directory" and "that host is not reachable"
 * collapse to `null` here, because every caller answers them the same way: the
 * `hostClientUnavailableError` rejection, named for its own method.
 *
 * Takes the ENTRY rather than the directory so this stays a plain function.
 * `useHostClientFor` is the render-time equivalent and is a hook, so it cannot
 * be called from inside a `mutationFn`.
 */
function transientClientForEntry(
  defaultClient: HostClient<HostRpcRegistry>,
  entry: HostDirectoryEntry | null,
): HostClient<HostRpcRegistry> | null {
  return entry === null ? null : buildDialableHostClient(defaultClient, entry);
}

function useManagedCommandLifecycleMutation<Method extends LifecycleMethod>(
  method: Method,
  mutationKey: readonly string[],
  errorMessage: string,
  // The methods share a request shape but not a type: `client.request`
  // resolves its argument from the literal method, so each caller passes the
  // concrete call rather than widening it here.
  send: (
    client: HostClient<HostRpcRegistry>,
    variables: ManagedCommandLifecycleVariables,
  ) => Promise<ResponseOfMethod<HostRpcRegistry, Method>>,
): UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, Method>,
  HostRpcError,
  ManagedCommandLifecycleVariables
> {
  const defaultClient = useHostClient();
  const directory = useHostDirectory();

  return useMutation(
    withHostMutationLifecycleBoundary(method, {
      mutationKey,
      mutationFn: (variables: ManagedCommandLifecycleVariables) =>
        withHostRpcErrorBoundary(method, () => {
          const client = transientClientForEntry(
            defaultClient,
            directory.findById(variables.hostId),
          );
          if (client === null) {
            return Promise.reject(hostClientUnavailableError(method));
          }
          return send(client, variables);
        }),
      onError: (error: HostRpcError) => toastFromHostError(error, errorMessage),
    }),
  );
}

export function useManagedCommandStart(): UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "managedCommand.start">,
  HostRpcError,
  ManagedCommandLifecycleVariables
> {
  return useManagedCommandLifecycleMutation(
    "managedCommand.start",
    managedCommandMutationKeys.start(),
    "Couldn't start it.",
    (client, variables) =>
      sendShellAction(
        client,
        variables.dispatchSignal,
        "managedCommand.start",
        {
          epicId: variables.epicId,
          commandId: variables.commandId,
        },
      ),
  );
}

/**
 * The chat a shell on ANOTHER host belongs to. That chat's host keeps the
 * shell's reference, so it can hold a stop the shell's own host cannot be
 * reached to take. `null` for a shell on its chat's own host, and for a
 * surface that lists one host's shells with no chat in hand.
 */
export interface ManagedCommandOwningChat {
  readonly hostId: string;
  readonly chatId: string;
}

export interface ManagedCommandStopVariables extends ManagedCommandLifecycleVariables {
  readonly chat: ManagedCommandOwningChat | null;
}

/**
 * Stops one shell on the host it runs on. When that host provably was not
 * reached and the shell belongs to a chat on another host, the stop is left
 * with the chat's host instead, which sends it once the shell's host is back;
 * the chat stream then marks the row as pending. A chat host that cannot take
 * it, or holds no reference to the shell, leaves the original failure standing.
 * Both legs go out only while the press's sign-in is current.
 */
async function stopManagedCommandOnItsHost(args: {
  readonly dispatchSignal?: AbortSignal | undefined;
  readonly defaultClient: HostClient<HostRpcRegistry>;
  readonly directory: IHostDirectoryService;
  readonly press: WritePress;
  readonly epicId: string;
  readonly hostId: string;
  readonly commandId: string;
  readonly chat: ManagedCommandOwningChat | null;
}): Promise<void> {
  const failure = await stopOnShellHost(args);
  if (failure === null) return;
  const chat = args.chat;
  if (!failure.notReached || chat === null || chat.hostId === args.hostId) {
    throw failure.error;
  }
  const chatClient = transientClientForEntry(
    args.defaultClient,
    args.directory.findById(chat.hostId),
  );
  if (chatClient === null) throw failure.error;
  const held = await sendOnPress(
    args.press,
    "managedCommand.stopRemote",
    null,
    () =>
      sendShellAction(
        chatClient,
        args.dispatchSignal,
        "managedCommand.stopRemote",
        {
          epicId: args.epicId,
          chatId: chat.chatId,
          commandId: args.commandId,
        },
      ),
  ).catch(() => null);
  if (held === null || held.status === "not-found") throw failure.error;
}

/** `null` when the shell's host took the stop. */
async function stopOnShellHost(args: {
  readonly dispatchSignal?: AbortSignal | undefined;
  readonly defaultClient: HostClient<HostRpcRegistry>;
  readonly directory: IHostDirectoryService;
  readonly press: WritePress;
  readonly epicId: string;
  readonly hostId: string;
  readonly commandId: string;
}): Promise<{
  readonly error: HostRpcError;
  readonly notReached: boolean;
} | null> {
  const client = transientClientForEntry(
    args.defaultClient,
    args.directory.findById(args.hostId),
  );
  if (client === null) {
    return {
      error: hostClientUnavailableError("managedCommand.stop"),
      notReached: true,
    };
  }
  try {
    await withHostRpcErrorBoundary("managedCommand.stop", () =>
      sendOnPress(args.press, "managedCommand.stop", null, () =>
        sendShellAction(client, args.dispatchSignal, "managedCommand.stop", {
          epicId: args.epicId,
          commandId: args.commandId,
        }),
      ),
    );
    return null;
  } catch (error) {
    if (!(error instanceof HostRpcError)) throw error;
    return { error, notReached: isOwnerHostUnreachableFailure(error) };
  }
}

export function useManagedCommandStop(): UseMutationResult<
  void,
  HostRpcError,
  ManagedCommandStopVariables
> {
  const defaultClient = useHostClient();
  const directory = useHostDirectory();
  const press = useWritePress();

  return usePressCapturedMutation<
    void,
    HostRpcError,
    ManagedCommandStopVariables,
    WritePress
  >(press, {
    ...withHostMutationLifecycleBoundary("managedCommand.stop", {
      mutationKey: managedCommandMutationKeys.stop(),
      onError: (error: HostRpcError) =>
        toastFromHostError(error, "Couldn't stop it."),
    }),
    mutationFn: (variables, write) =>
      withHostRpcErrorBoundary("managedCommand.stop", () =>
        failedOnPress(write, "managedCommand.stop", null, () =>
          stopManagedCommandOnItsHost({
            dispatchSignal: variables.dispatchSignal,
            defaultClient,
            directory,
            press: write,
            epicId: variables.epicId,
            hostId: variables.hostId,
            commandId: variables.commandId,
            chat: variables.chat,
          }),
        ),
      ),
  });
}

export interface ManagedCommandStopTarget {
  readonly hostId: string;
  readonly commandId: string;
}

export interface ManagedCommandStopAllVariables {
  readonly epicId: string;
  /** The host of the chat the batch belongs to. */
  readonly chatHostId: string;
  readonly targets: readonly ManagedCommandStopTarget[];
}

/**
 * Whether ANY Stop all batch is in flight, across every mounted panel. A
 * mutation result's own `isPending` is per-observer, and the same chat can be
 * open in two canvas tiles - a second tile's button must go dead the moment
 * the first tile's batch starts, or it re-submits the same command ids.
 */
export function useManagedCommandStopAllIsPending(chatId: string): boolean {
  return (
    useIsMutatingOf({
      mutationKey: managedCommandMutationKeys.stopAll(chatId),
    }) > 0
  );
}

/**
 * Several commands stopped as ONE action, for a "Stop all" that has to reach
 * host-supervised commands alongside the harness's own background work.
 *
 * Fanning {@link useManagedCommandStop} out instead judged each stop on its
 * own, so the usual cause of a failure here - a host that went away - put one
 * identical toast on screen per row. This sends every stop to the host its
 * shell runs on, waits for all of them, and says the outcome once. Its pending flag covers the whole span, so
 * the button a caller disables on it cannot re-send the set mid-flight.
 */
export function useManagedCommandStopAll(
  chatId: string,
): UseMutationResult<void, Error, ManagedCommandStopAllVariables> {
  const defaultClient = useHostClient();
  const directory = useHostDirectory();
  const press = useWritePress();

  return usePressCapturedMutation<
    void,
    Error,
    ManagedCommandStopAllVariables,
    WritePress
  >(press, {
    mutationKey: managedCommandMutationKeys.stopAll(chatId),
    mutationFn: (variables, write) =>
      failedOnPress(write, "managedCommand.stop", null, async () => {
        const outcomes = await Promise.allSettled(
          variables.targets.map((target) =>
            stopManagedCommandOnItsHost({
              defaultClient,
              directory,
              press: write,
              epicId: variables.epicId,
              hostId: target.hostId,
              commandId: target.commandId,
              chat: { hostId: variables.chatHostId, chatId },
            }),
          ),
        );
        const rejections = outcomes.filter(
          (outcome): outcome is PromiseRejectedResult =>
            outcome.status === "rejected",
        );
        if (rejections.length === 0) return;
        // A batch that failed WHOLESALE almost always failed for one systemic
        // reason (revoked access, host gone, method unsupported). Throw the
        // typed error so the standard host-error policy - recoverable-
        // unauthorized suppression, upgrade/reconnect guidance, dedup - applies
        // exactly as it does on the per-row path. A partial failure has mixed
        // causes, so the honest summary there is the count.
        const representative: unknown = rejections[0].reason;
        if (
          rejections.length === outcomes.length &&
          representative instanceof HostRpcError
        ) {
          throw representative;
        }
        throw new Error(
          `Couldn't stop ${rejections.length} of ${outcomes.length} shells.`,
        );
      }),
    onError: (error) => {
      if (error instanceof HostRpcError) {
        toastFromHostError(error, "Couldn't stop them.");
        return;
      }
      toast.error(error.message);
    },
  });
}

export interface ManagedCommandConfigureVariables extends ManagedCommandLifecycleVariables {
  readonly relaunchOnHostRestart: boolean;
}

/** The command a configure hook serializes its writes for. */
export interface ManagedCommandConfigureTarget {
  readonly hostId: string;
  readonly commandId: string;
}

/**
 * The mutation scope that serializes configure writes to ONE command. Every
 * hook instance for the same command - the list row, the output window header,
 * a second canvas tile - shares it, so their writes run one at a time in the
 * order they were pressed.
 */
export function managedCommandConfigureScopeId(
  target: ManagedCommandConfigureTarget,
): string {
  return JSON.stringify([
    "managedCommand.configure",
    target.hostId,
    target.commandId,
  ]);
}

/**
 * Whether a configure write for this command is in flight from ANY surface.
 * A mutation result's `isPending` is per-observer, and the same command is
 * rendered in the list row and the output window header at once: with only
 * the pressing surface disabled, the other still shows the OLD streamed value
 * and a press there computes the same inverse again - two identical writes,
 * not the on-then-off the person meant. Every surface reads this and stays
 * disabled until the first write has answered and the stream has caught up.
 */
export function useManagedCommandConfigureIsPending(
  target: ManagedCommandConfigureTarget,
): boolean {
  return (
    useIsMutatingOf({
      mutationKey: managedCommandMutationKeys.configure(
        target.hostId,
        target.commandId,
      ),
    }) > 0
  );
}

function selectManagedCommandWrite(mutation: Mutation): {
  data: unknown;
  order: number;
} {
  return {
    data: mutation.state.data,
    // Monotonic per mutation cache, assigned at `mutate()`: press order.
    // `submittedAt` can collide for two writes in the same millisecond.
    order: mutation.mutationId,
  };
}

/**
 * The relaunch value a surface should SHOW and INVERT for this command: the
 * streamed record's, unless a configure write for the command has already
 * answered with a newer record. Between a write resolving and the chat stream
 * carrying the resulting `managedCommandsChanged`, the streamed value is
 * stale; a surface deriving its next press from it would send the same
 * inverse again. The mutation cache holds every surface's settled writes, so
 * this reads the newest one there and lets `updatedAtMs` decide - a later
 * stream record (any change bumps it) wins again the moment it lands.
 */
export function useManagedCommandRelaunchOnHostRestart(
  target: ManagedCommandConfigureTarget,
  streamed: ManagedCommand,
): boolean {
  const settled = useMutationStateOf(
    {
      mutationKey: managedCommandMutationKeys.configure(
        target.hostId,
        target.commandId,
      ),
      status: "success",
    },
    selectManagedCommandWrite,
  );
  // Newest by the host's `updatedAtMs`, and among writes that landed in the
  // same millisecond - two quick presses can - by press order, which is the
  // order the scope delivered them to the host in. Without the tie-break the
  // first of an on-then-off pair would keep winning.
  let newest: { command: ManagedCommand; order: number } | null = null;
  for (const entry of settled) {
    const parsed = managedCommandControlResponseSchema.safeParse(entry.data);
    if (!parsed.success) continue;
    const candidate = { command: parsed.data.command, order: entry.order };
    if (
      newest === null ||
      candidate.command.updatedAtMs > newest.command.updatedAtMs ||
      (candidate.command.updatedAtMs === newest.command.updatedAtMs &&
        candidate.order > newest.order)
    ) {
      newest = candidate;
    }
  }
  // The stream wins on EQUAL stamps too. The gap this hook closes is a stream
  // record strictly OLDER than the answered write (the host bumps
  // `updatedAtMs` on every live change, so the stale record always is). An
  // equal stamp means the stream has caught up with this write, or with a
  // write by another client in the same millisecond - which is causally newer
  // and not in this cache, so no local order could rank it. Settled-state
  // precedence on equality would show that obsolete value indefinitely.
  if (newest === null || newest.command.updatedAtMs <= streamed.updatedAtMs) {
    return streamed.relaunchOnHostRestart;
  }
  return newest.command.relaunchOnHostRestart;
}

/**
 * The one setting a person edits on a command: whether a host restart brings
 * it back. Pinned to the command's own host like the lifecycle three, and for
 * the same reason - the row lives on one machine. Not routed through
 * {@link useManagedCommandLifecycleMutation} only because its variables carry
 * the value being set, which that helper's shared shape does not.
 *
 * Writes to one command are SERIALIZED here, through the mutation scope, and
 * not left to the request coordinator's `fifo` lane: that coordinator keys its
 * queues by the full params, and the value being set is part of them, so an
 * "on" and an "off" for the same command are two independent queues that can
 * reach the host in either order. A toggle pressed twice would then settle on
 * whichever request the host happened to serve last. The scope is keyed by
 * `(hostId, commandId)`, so the second press waits for the first to answer.
 * The scope orders writes; {@link useManagedCommandConfigureIsPending} is what
 * keeps a second surface from issuing a duplicate one in the meantime. A write
 * whose press's sign-in ended while it waited its turn is not sent.
 */
export function useManagedCommandConfigure(
  target: ManagedCommandConfigureTarget,
): UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "managedCommand.configure">,
  HostRpcError,
  ManagedCommandConfigureVariables
> {
  const defaultClient = useHostClient();
  const directory = useHostDirectory();
  const press = useWritePress();

  return usePressCapturedMutation<
    ResponseOfMethod<HostRpcRegistry, "managedCommand.configure">,
    HostRpcError,
    ManagedCommandConfigureVariables,
    WritePress
  >(press, {
    ...withHostMutationLifecycleBoundary("managedCommand.configure", {
      mutationKey: managedCommandMutationKeys.configure(
        target.hostId,
        target.commandId,
      ),
      scope: { id: managedCommandConfigureScopeId(target) },
      onError: (error: HostRpcError) =>
        toastFromHostError(error, "Couldn't change it."),
    }),
    mutationFn: (variables, write) =>
      withHostRpcErrorBoundary("managedCommand.configure", () =>
        onWritePress(write, "managedCommand.configure", null, () => {
          const client = transientClientForEntry(
            defaultClient,
            directory.findById(variables.hostId),
          );
          if (client === null) {
            return Promise.reject(
              hostClientUnavailableError("managedCommand.configure"),
            );
          }
          return sendShellAction(
            client,
            variables.dispatchSignal,
            "managedCommand.configure",
            {
              epicId: variables.epicId,
              commandId: variables.commandId,
              relaunchOnHostRestart: variables.relaunchOnHostRestart,
            },
          );
        }),
      ),
  });
}

export function useManagedCommandDelete(): UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "managedCommand.delete">,
  HostRpcError,
  ManagedCommandLifecycleVariables
> {
  return useManagedCommandLifecycleMutation(
    "managedCommand.delete",
    managedCommandMutationKeys.delete(),
    "Couldn't delete it.",
    (client, variables) =>
      sendShellAction(
        client,
        variables.dispatchSignal,
        "managedCommand.delete",
        {
          epicId: variables.epicId,
          commandId: variables.commandId,
        },
      ),
  );
}

/**
 * The Deliver outcome, as copy.
 *
 * Read in the order the response schema mandates, and `unattributed` FIRST for
 * a reason that is not stylistic: a non-empty one means the host proved NOTHING
 * about this chat, so `released` and `held` are empty because nothing was
 * determined rather than because nothing was there. Reporting it as a shell
 * count - or letting the empty `held` beside it read as "nothing is held" -
 * tells a person their holds are gone when every one of them still stands.
 *
 * The host's `message` is rendered verbatim as the toast's description wherever
 * a single failure is the whole story, because it is the ONLY field that
 * distinguishes the two remedies `retryable: false` covers: a delivery row a
 * newer build wrote (upgrade this host) and a boot record that failed to load
 * (restart it). Copy composed from the boolean alone can only name both and
 * settle neither, which is what "Restarting or updating it may help" was.
 */
function reportDeliverHeldOutcome(
  response: ResponseOfMethod<HostRpcRegistry, "managedCommand.deliverHeld">,
  chatKind: ChatTitleKind,
): void {
  if (response.unattributed.length > 0) {
    reportUnattributedDeliverFailure(response.unattributed, chatKind);
    return;
  }
  if (response.unresolved.length === 0) return;
  reportUnresolvedDeliverHolds(response.unresolved);
}

/**
 * A failure that belongs to the CALL. Never phrased as a count of shells: one
 * of these is produced whether the chat holds one shell or four, so any number
 * here would be a number of internal proof arms rather than of anything a
 * person can see.
 */
function reportUnattributedDeliverFailure(
  failures: readonly ManagedCommandHeldReleaseUnattributed[],
  chatKind: ChatTitleKind,
): void {
  const detail =
    failures.length === 1 ? { description: failures[0].message } : undefined;
  if (failures.every((failure) => !failure.retryable)) {
    toast.error(
      `Nothing was delivered — this host can't tell what it's holding for this ${chatNoun(chatKind)}.`,
      detail,
    );
    return;
  }
  toast.warning("Nothing was delivered. Try again in a moment.", detail);
}

/**
 * The per-command split. `unresolved.length` is a true shell count, so it is
 * safe to render as one - but only within a group that shares a remedy. The
 * mixed case used to count the permanent failures into "N shells are still
 * held. Try again in a moment.", which told a person to retry the very shells
 * where retrying can never work; it reports the split instead.
 */
function reportUnresolvedDeliverHolds(
  failures: readonly ManagedCommandHeldReleaseFailure[],
): void {
  const permanent = failures.filter((failure) => !failure.retryable);
  const retryable = failures.filter((failure) => failure.retryable);
  if (retryable.length === 0) {
    toast.error(
      permanent.length === 1
        ? "That shell's output can't be delivered by this host."
        : `${permanent.length} shells' output can't be delivered by this host.`,
      permanent.length === 1
        ? { description: permanent[0].message }
        : undefined,
    );
    return;
  }
  if (permanent.length === 0) {
    toast.warning(
      retryable.length === 1
        ? "One shell is still held. Try again in a moment."
        : `${retryable.length} shells are still held. Try again in a moment.`,
      retryable.length === 1
        ? { description: retryable[0].message }
        : undefined,
    );
    return;
  }
  // Mixed: the two halves have different remedies and no single `message`
  // stands for both, so the count is the honest report and it is reported per
  // half rather than summed under the retryable half's advice.
  toast.warning(
    `${failures.length} shells are still held: ${retryable.length} can be delivered on a retry, ${permanent.length} can't be delivered by this host.`,
  );
}

export interface ManagedCommandDeliverHeldVariables {
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
  /** Null releases every hold this chat owns. */
  readonly commandIds: readonly string[] | null;
}

/**
 * Whether a Deliver is in flight for this chat, across every mounted panel -
 * the same shared-pending read `Stop all` needs, and for a stronger reason: a
 * null-ids Deliver names no commands, so a second tile re-sending it is not a
 * duplicate of a narrower request but the identical whole-chat action.
 */
export function useManagedCommandDeliverHeldIsPending(chatId: string): boolean {
  return (
    useIsMutatingOf({
      mutationKey: managedCommandMutationKeys.deliverHeld(chatId),
    }) > 0
  );
}

/**
 * Releases the holds a committed Stop fence left on this chat's shells.
 *
 * Unlike the lifecycle three this does NOT go through
 * {@link useManagedCommandLifecycleMutation}: those are keyed by a single
 * `commandId` and answer with a command, while Deliver is chat-scoped and
 * answers with a per-command split. It still pins a transient client to the
 * command's OWN host for the same reason they do - a hold belongs to a
 * specific host process, and a host switch mid-flight must not redirect it.
 *
 * A partial failure is a RESOLVED response carrying `unresolved`, not a
 * rejection, so the success path has to report it. Rejecting is reserved for
 * the call failing outright.
 */
export function useManagedCommandDeliverHeld(
  chatId: string,
): UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "managedCommand.deliverHeld">,
  HostRpcError,
  ManagedCommandDeliverHeldVariables
> {
  const defaultClient = useHostClient();
  const directory = useHostDirectory();
  const chatKind = useChatTitleKind(chatId);

  return useMutation(
    withHostMutationLifecycleBoundary("managedCommand.deliverHeld", {
      mutationKey: managedCommandMutationKeys.deliverHeld(chatId),
      mutationFn: (variables: ManagedCommandDeliverHeldVariables) =>
        withHostRpcErrorBoundary("managedCommand.deliverHeld", () => {
          const client = transientClientForEntry(
            defaultClient,
            directory.findById(variables.hostId),
          );
          if (client === null) {
            return Promise.reject(
              hostClientUnavailableError("managedCommand.deliverHeld"),
            );
          }
          return client.request("managedCommand.deliverHeld", {
            epicId: variables.epicId,
            chatId: variables.chatId,
            commandIds:
              variables.commandIds === null ? null : [...variables.commandIds],
          });
        }),
      onSuccess: (response) => reportDeliverHeldOutcome(response, chatKind),
      onError: (error: HostRpcError) =>
        toastFromHostError(error, "Couldn't deliver it."),
    }),
  );
}
