import {
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import {
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  RequestOfMethod,
  RequiredHostMethodVersion,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { RetryEpisodeOutcomeUnknownError } from "@traycer-clients/shared/host-transport/retrying-messenger";
import type {
  HostClient,
  HostRequester,
  HostRequestDispatchOptions,
} from "@traycer-clients/shared/host-client/host-client";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type {
  ListTasksFacets,
  ListTasksResponse,
  ListTaskLight,
  ListTasksSort,
  EpicCreateOwner,
  TaskLight,
  TaskRepoIdentifier,
  TaskWorkspaceIdentifier,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  formatRepoIdentifier,
  listTasksRequestSchema,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { blobClientOnPress } from "@/hooks/use-write-press";
import {
  EPIC_CREATE_TEAM_OWNER_MINOR,
  epicCreateFloor,
  teamCreateRejectionMessage,
} from "@/lib/epic-create-admission";
import {
  composerHostLabel,
  createWithoutCloudVerdictMessage,
} from "@/lib/composer/landing-placement";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { cloudEpicTasksQueryKeyMatchesScope } from "@/lib/cloud-epic-tasks-query/cache";
import type { ListCloudTasksRequest } from "@/lib/cloud-epic-tasks-query";
import { toast } from "sonner";
import {
  toastFromHostError,
  toastHostRefusalWithGuidance,
  toastUnknownOutcomeAfterRefusedRetry,
  toastUnknownOutcomeWithRetryGuidance,
} from "@/lib/host-error-toast";
import {
  createLeftNoAnswer,
  createOutcomeIsDecidable,
  pollEpicExistence,
} from "@/lib/epics/epic-existence-poll";
import { reportEpicCreateRefusal } from "@/lib/epics/report-epic-create-refusal";
import { hashOnlyImageHashes } from "@/lib/composer/image-atoms";
import {
  currentDraftBlobOwnerId,
  invalidateDraftBlobConfirmations,
  putDraftBlobs,
} from "@/lib/drafts/draft-blob-transport";
import {
  armEpicCreateSeedHoldTimer,
  invalidateBindingListingsExceptHeld,
} from "@/lib/worktree/pending-epic-create-seeds";
import {
  Analytics,
  AnalyticsEvent,
  analyticsBlockerFromError,
} from "@/lib/analytics";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";

interface CreateEpicMutationContext {
  readonly hostId: string | null;
  readonly userId: string | null;
  /**
   * The slug of the team a team create was sent for, captured at dispatch: a
   * refusal can arrive after the team left the person's list, and its line
   * still names the team.
   */
  readonly teamSlug: string | null;
}

export interface EpicCreateDeadline {
  readonly signal: AbortSignal | undefined;
  readonly pastDeadline: () => boolean;
}

interface EpicCreateVariables {
  readonly request: RequestOfMethod<HostRpcRegistry, "epic.create">;
  readonly deadline: EpicCreateDeadline | null;
}

function clientForCreate(
  client: HostClient<HostRpcRegistry>,
  deadline: EpicCreateDeadline | null,
): HostRequester<HostRpcRegistry> {
  if (deadline === null) return client;
  const dispatchSignal = guardHostDispatch(
    new AbortController().signal,
    () => !deadline.pastDeadline(),
  );
  return new Proxy(client, {
    get(target, property) {
      if (property === "requestWithOptions") {
        return <Method extends keyof HostRpcRegistry & string>(
          method: Method,
          params: RequestOfMethod<HostRpcRegistry, Method>,
          options: HostRequestDispatchOptions,
        ) =>
          target.requestWithOptions(method, params, {
            ...options,
            dispatchSignal,
          });
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * `epic.create` on an explicit client.
 *
 * There is no app-wide variant on purpose. Epic creation is PLACEMENT - the
 * epic and its folded chat live on the created-on host for life - so the
 * caller must name the machine rather than inherit whichever one the window
 * happens to be bound to. The landing composer resolves it from its surface
 * pin (`pin ?? effective`), re-validated at submit.
 *
 * The folded chat seed carries its own `hostId`, and a mismatch between it and
 * the client this hook would send on is refused here, in the same shape (and
 * for the same reason) as `useEpicCreateChatForHostClient`'s pre-flight: a
 * create that lands anyway puts the chat on a machine the caller never named.
 * A `null` client is refused by `useHostMutation`'s own guard.
 */
export function useEpicCreateForClient(
  client: HostClient<HostRpcRegistry> | null,
): UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "epic.create">,
  HostRpcError,
  EpicCreateVariables,
  CreateEpicMutationContext
> {
  const queryClient = useQueryClient();
  // The label the composer's own inline refusal names the device by, so the
  // toast says the sentence the composer shows for that device.
  const hostEntries = useHostDirectoryList().data ?? null;
  return useHostMutation<
    HostRpcRegistry,
    "epic.create",
    CreateEpicMutationContext,
    EpicCreateVariables
  >({
    client: ({ deadline }) =>
      client === null ? null : clientForCreate(client, deadline),
    method: "epic.create",
    mapVariables: ({ request: variables }) => {
      const clientHostId = client?.getActiveHostId() ?? null;
      const chat = variables.chat ?? null;
      if (chat !== null && chat.hostId !== clientHostId) {
        throw new HostRpcError({
          code: "RPC_ERROR",
          message:
            clientHostId === null
              ? "No device is available - cannot create an epic on it."
              : "This host client no longer addresses the requested host - the epic would be created on a different device.",
          requestId: "client-pre-flight",
          method: "epic.create",
          fatalDetails: null,
        });
      }
      return variables;
    },
    requiredHostMethodVersion: ({ request: variables }) =>
      createFloorFor(variables.owner ?? null),
    // The epic this request is MINTING, which makes a replay of the frame the
    // same create rather than a second one. Only stable because hash-only
    // content keeps the params byte-identical across that replay - an inlined
    // create re-encodes megabytes of base64 and would fingerprint differently -
    // so the key and the by-hash submit are one change, not two.
    //
    // GUI ONLY, by construction: host-agent sessions advertise
    // `capabilities: []` and the transport strips the key there, so the
    // create-ambiguity fix does not reach the host-to-host path.
    idempotencyKey: ({ request: variables }) => variables.epic.id,
    // The `missing-attachment-bytes` retry, and it lives HERE - inside the
    // mutation function, below every refusal arm - for a reason the arms
    // themselves make plain. Three of them fire on the first refusal they see:
    // `onSuccess` below, `createLandingEpic`'s own `.then` (which tears down
    // the binding seed) and `finalizeSubmission`'s `.then` (which settles the
    // attempt). A retry one layer up would have destroyed the seed before
    // succeeding, so only the FINAL outcome may reach them.
    //
    // One re-upload and one re-dispatch, and exactly one: `resolveResponse` is
    // not re-entered for the response `redispatch` returns, so a second refusal
    // is what the arms see. The re-dispatch is under the SAME key on purpose -
    // the host discards this refusal from its idempotency cache, and without
    // that discard the cached refusal would replay for the whole 10-minute TTL
    // because the retry's params are byte-identical.
    //
    // NOT the `local-store-unavailable` path. That refusal's remedy is a
    // person's (rebind the store) and its Repair button starts a NEW submit
    // with a fresh `epicId`; this one's remedy is the client's own and reuses
    // the id it already minted.
    resolveResponse: async (
      response,
      { request: variables, deadline },
      redispatch,
      press,
    ) => {
      if (response.refusal?.kind !== "missing-attachment-bytes") {
        return response;
      }
<<<<<<< Updated upstream
||||||| Stash base
      const finish = (result: typeof response): typeof response => {
        if (
          result.refusal?.kind === "missing-attachment-bytes" &&
          writePressTold(press)
        ) {
          const shown = reportEpicCreateRefusal(
            result.refusal,
            client?.getActiveHostId() ?? null,
          );
          press.notice.hold(() => toast.dismiss(shown));
        }
        return result;
      };
=======
      if (deadline?.pastDeadline() === true) return response;
      const finish = (result: typeof response): typeof response => {
        if (
          result.refusal?.kind === "missing-attachment-bytes" &&
          deadline?.pastDeadline() !== true &&
          writePressTold(press)
        ) {
          const shown = reportEpicCreateRefusal(
            result.refusal,
            client?.getActiveHostId() ?? null,
          );
          press.notice.hold(() => toast.dismiss(shown));
        }
        return result;
      };
>>>>>>> Stashed changes
      const hostId = client?.getActiveHostId() ?? null;
      if (client === null || hostId === null) return response;
      const content = variables.chat?.initialMessage?.content ?? null;
      if (content === null) return response;
      // The hash-only nodes, which are exactly the ones the host was asked to
      // resolve. `putDraftBlobs` directly rather than the submit path's
      // confirm helper: the whole point is to re-upload bytes this renderer
      // already believes are on the host, so the confirmed-blob memo must be
      // bypassed, not consulted.
      const hashes = hashOnlyImageHashes(content);
      if (hashes.length === 0) return response;
      // RETRACTED FIRST, which bypassing alone does not do. This refusal is the
      // client's only evidence that the memo is wrong; leaving the entries
      // standing means any hash whose re-upload fails here (no local bytes, a
      // digest mismatch) still reads as confirmed to the NEXT message that
      // carries it, which then skips the upload on a disproved ack.
      invalidateDraftBlobConfirmations(hostId, hashes);
<<<<<<< Updated upstream
      await putDraftBlobs(
        hostId,
        blobClientOnPress(press, client),
        hashes,
        currentDraftBlobOwnerId(),
      );
      return redispatch();
||||||| Stash base
      try {
        await putDraftBlobs(
          hostId,
          blobClientOnPress(press, client),
          hashes,
          currentDraftBlobOwnerId(),
        );
      } catch (error: unknown) {
        if (writePressEnded(press)) return finish(response);
        throw error;
      }
      if (writePressEnded(press)) return finish(response);
      return finish(await redispatch());
=======
      try {
        await putDraftBlobs(
          hostId,
          blobClientOnPress(press, client),
          hashes,
          currentDraftBlobOwnerId(),
        );
      } catch (error: unknown) {
        if (writePressEnded(press)) return finish(response);
        throw error;
      }
      if (writePressEnded(press) || deadline?.pastDeadline() === true)
        return finish(response);
      return finish(await redispatch());
>>>>>>> Stashed changes
    },
    mapDispatchError: asCreateWithoutCloudVerdictError,
    // The deadline detaches the waiter; the dispatch guard stops later sends.
    signalFor: ({ deadline }) => deadline?.signal,
    options: {
      onMutate: ({ request: variables }) => {
        Analytics.getInstance().track(AnalyticsEvent.TaskCreationStarted, {
          source: "direct_ui",
          mode: "chat",
          workspace_count: variables.workspaces.length,
        });
        return {
          hostId: client?.getActiveHostId() ?? null,
          userId: client?.getRequestContextUserId() ?? null,
          teamSlug: teamSlugFor(variables.owner ?? null),
        };
      },
      onSuccess: (response, { request: variables, deadline }, ctx) => {
        // A REFUSAL arrives here, not in `onError`: `epic.create@1.1` carries
        // it as an optional key on the ordinary response, because the method
        // is on `RELEASED_FLOOR_METHOD_NAMES` and a discriminated union would
        // have cost a new major. So this success path has to ask whether a
        // success actually happened.
        //
        // Refusal is AUTHORITATIVE. The type permits `refusal` beside a
        // non-null `roomInfo` - the cost of staying additive - and the host
        // never emits that pair, so reading the refusal first is what keeps a
        // shape the host cannot produce from being read as a create.
        if (response.refusal !== undefined) {
          if (deadline?.pastDeadline() === true) return;
          Analytics.getInstance().track(AnalyticsEvent.TaskCreationFailed, {
            source: "direct_ui",
            mode: "chat",
            blocker: `refused:${response.refusal.kind}`,
          });
          reportEpicCreateRefusal(response.refusal, ctx.hostId);
          return;
        }
        Analytics.getInstance().track(AnalyticsEvent.TaskCreated, {
          mode: "chat",
        });
        // ARM THE BACKSTOP BEFORE THE `ctx.hostId === null` RETURN BELOW, and
        // per PAIR rather than per epic. A no-op unless this exact create
        // registered a marker entry, and it reads that entry's own captured
        // host - so a create whose `onMutate` captured no host (a pinned client
        // whose directory row resolved between `onMutate` and the pre-flight)
        // cannot leave a HELD entry with no timer to ever release it.
        armEpicCreateSeedHoldTimer(
          variables.epic.id,
          variables.chat?.chatId ?? null,
        );
        if (ctx.hostId === null) return;
        // The new epic's workspace folders are seeded into the host's
        // warm-slot create context by `epic.create`, but the just-mounted
        // chat tile's `worktree.listBindingsForEpic` may have fetched before that
        // seed landed (and the chat flow has no follow-up worktree RPC to
        // refresh it). Refetch now that the epic exists so the workspace chip
        // reflects the attached folders.
        //
        // Through the shared helper, which skips an epic a DEFERRED create is
        // still holding on this host: on that path the host has no binding row
        // to answer with until the queued drain's `git worktree add` lands, so
        // this refetch would return `{ rows: [] }` and clobber the seed for the
        // whole provisioning window. Every other epic's listing refetches here
        // exactly as before.
        invalidateBindingListingsExceptHeld(queryClient, ctx.hostId);
        // Ingest the freshly-created TaskLight (returned by the cloud-side
        // create step) into the cached cloud-tasks history so the new epic
        // shows up in the history list immediately. The cloud query is
        // otherwise manual-refresh-only (`staleTime: Infinity`).
        if (ctx.userId === null) return;
        const task = response.task;
        if (task === null || task === undefined) return;
        patchCreatedTaskIntoCloudTaskCaches(queryClient, ctx, task);
      },
      onError: (error, { request: variables, deadline }, ctx) => {
        if (deadline?.pastDeadline() === true) return;
        Analytics.getInstance().track(AnalyticsEvent.TaskCreationFailed, {
          source: "direct_ui",
          mode: "chat",
          blocker: analyticsBlockerFromError(error),
        });
        // A team create's own refusals say what they are: the host below
        // `@1.3`, and the cloud's `FORBIDDEN`. Nothing was created for either.
        const teamRejection = teamCreateRejectionMessage(
          error,
          ctx?.teamSlug ?? null,
        );
        if (teamRejection !== null) {
          toast.error(teamRejection);
          return;
        }
        if (error instanceof CreateWithoutCloudVerdictError) {
          toastHostRefusalWithGuidance(
            error,
            "Couldn't create epic.",
            createWithoutCloudVerdictMessage(
              composerHostLabel(hostEntries, ctx?.hostId ?? null),
            ),
          );
          return;
        }
        // A stamped landing Send with no answer is not failed here: its
        // draft shows as sending until its deadline, when one look at the
        // host settles it and says so (`held-landing-sends.ts`).
        if (deadline !== null && createLeftNoAnswer(error)) {
          return;
        }
        // NO LONGER UNCONDITIONAL. "May or may not have gone through" is the
        // right sentence only where the outcome is genuinely unknowable, and
        // now that this create carries `idempotencyKey = epicId` a dropped
        // RESPONSE leaves an epic the host can be asked about BY NAME. So the
        // two decidable conditions look before they speak, and only those two:
        // the ambiguous post-send drop, and the `keyReuseConflict` that says
        // the host has already run something under this key. Every other error
        // keeps today's immediate toast, because for it the ambiguity is real.
        //
        // FIRE AND FORGET, not awaited. TanStack awaits a mutation's lifecycle
        // callbacks, so awaiting a 60s poll here would hold `isPending` - and
        // with it the composer's `canSubmit` - for the whole budget.
        //
        // AND ONLY FOR A CHAT CREATE. For `chat: null` a found epic does not
        // mean the gesture succeeded: that flow starts its agent in calls it
        // makes after this one, and none of them ran, so the notice is still
        // the honest thing to say.
        if (
          (variables.chat ?? null) === null ||
          !createOutcomeIsDecidable(error)
        ) {
          toastFromHostError(error, "Couldn't create epic.");
          return;
        }
        void pollEpicExistence({
          client,
          // The host the create was DISPATCHED on, captured in `onMutate`. A
          // pinned composer's client and the window's effective host diverge,
          // and polling the wrong one answers about the wrong machine.
          hostId: ctx?.hostId ?? null,
          epicId: variables.epic.id,
        }).then(
          (verdict) => {
            // Silence ONLY on a positive find. `absent` and `unknown` are
            // different facts warranting the same words: the first says the
            // create did not land, the second says the poll could not tell -
            // and a poll that could not tell leaves the outcome exactly as
            // ambiguous as it was, which is what this notice describes.
            //
            // A retry episode a refusal ended keeps those words too: `absent`
            // is the poll's last look, not proof the earlier send never ran.
            if (verdict === "exists") return;
            toastCreateOutcomeUnknown(error);
          },
          // A poll that rejected could not tell either.
          () => {
            toastCreateOutcomeUnknown(error);
          },
        );
      },
    },
  });
}

/**
 * The notice for a create whose existence poll did not find it - `absent`,
 * `unknown`, or a poll that rejected. Each leaves the outcome unknown. A retry
 * episode a refusal ended adds that refusal's guidance, labelled as the
 * retry's: the refusal stays true about the retry whatever the poll saw.
 */
function toastCreateOutcomeUnknown(error: HostRpcError): void {
  if (
    error instanceof RetryEpisodeOutcomeUnknownError &&
    isCreateWithoutCloudVerdictRefusal(error.finalRefusal)
  ) {
    toastUnknownOutcomeWithRetryGuidance(CREATE_FLOOR_RETRY_REFUSED_GUIDANCE);
    return;
  }
  if (error instanceof RetryEpisodeOutcomeUnknownError) {
    toastUnknownOutcomeAfterRefusedRetry(
      error.finalRefusal,
      "Couldn't create epic.",
    );
    return;
  }
  toastFromHostError(error, "Couldn't create epic.");
}

function patchCreatedTaskIntoCloudTaskCaches(
  queryClient: QueryClient,
  ctx: CreateEpicMutationContext,
  task: TaskLight,
): void {
  if (ctx.hostId === null || ctx.userId === null) return;
  const { hostId, userId } = ctx;
  for (const [
    queryKey,
    response,
  ] of queryClient.getQueriesData<ListTasksResponse>({
    predicate: (query) =>
      cloudEpicTasksQueryKeyMatchesScope(query.queryKey, { hostId, userId }),
  })) {
    const request = cloudEpicTasksRequestFromQueryKey(queryKey);
    if (response === undefined || request === null) continue;
    const next = mergeTaskIntoCloudTasksResponse(
      response,
      task,
      request,
      userId,
    );
    if (next === response) continue;
    queryClient.setQueryData<ListTasksResponse>(queryKey, next);
  }
}

function cloudEpicTasksRequestFromQueryKey(
  queryKey: readonly unknown[],
): ListCloudTasksRequest | null {
  const parsed = listTasksRequestSchema.safeParse(queryKey[3]);
  if (!parsed.success || parsed.data.cursor !== undefined) return null;
  const { cursor: _cursor, ...request } = parsed.data;
  return request;
}

function mergeTaskIntoCloudTasksResponse(
  response: ListTasksResponse,
  task: TaskLight,
  request: ListCloudTasksRequest,
  userId: string,
): ListTasksResponse {
  const incomingProjection = taskProjection(task);
  if (incomingProjection === null) return response;
  const existingTask = response.tasks.find(
    (existing) => taskProjection(existing)?.id === incomingProjection.id,
  );
  const taskToMerge = taskWithPreferredEpicTitle(task, existingTask);
  const listTaskToMerge: ListTaskLight = {
    ...taskToMerge,
    pinned: existingTask?.pinned ?? false,
  };
  const projection = taskProjection(listTaskToMerge);
  if (projection === null) return response;
  if (!taskProjectionMatchesRequest(projection, request, userId)) {
    return response;
  }
  const tasks = response.tasks
    .filter((existing) => taskProjection(existing)?.id !== projection.id)
    .concat(listTaskToMerge)
    .sort((left, right) =>
      compareTaskLights(
        left,
        right,
        request.sort ?? "recent",
        normalizedQuery(request),
      ),
    );
  const facets =
    response.facets === undefined || existingTask !== undefined
      ? response.facets
      : mergeProjectionIntoFacets(response.facets, projection, userId);
  return { ...response, tasks, facets };
}

function taskProjectionMatchesRequest(
  projection: TaskProjection,
  request: ListCloudTasksRequest,
  userId: string,
): boolean {
  const filters = request.filters;
  if (filters === null) return true;
  if (
    filters.taskType !== undefined &&
    filters.taskType !== projection.taskType
  ) {
    return false;
  }
  const query = normalizedQuery(request);
  if (
    query !== null &&
    !projection.title.toLowerCase().includes(query) &&
    !projection.repoLabels.some((label) => label.toLowerCase().includes(query))
  ) {
    return false;
  }
  if (!matchesOwnershipFilter(projection.createdBy, userId, filters)) {
    return false;
  }
  if (!matchesRepoFilter(projection.repoLabels, filters)) {
    return false;
  }
  // A host filter cannot be evaluated from a create projection: the response
  // carries no `chatHostIds`, and the epic has no chats to own a host yet.
  // Refuse the optimistic insert rather than guess - inserting would place an
  // UNVERIFIED row into a host-filtered list, which is the one thing this
  // filter's fail-closed design exists to prevent. The row appears on the next
  // fetch, once the server can answer for it.
  if (filters.chatHostIds !== undefined && filters.chatHostIds.length > 0) {
    return false;
  }
  return matchesWorkspaceFilter(projection.workspaces, filters);
}

function mergeProjectionIntoFacets(
  facets: ListTasksFacets,
  projection: TaskProjection,
  userId: string,
): ListTasksFacets {
  const repos = incrementRepoFacets(facets.repos, projection.repoIdentifiers);
  const workspaces = incrementWorkspaceFacets(
    facets.workspaces,
    projection.workspaces,
  );
  const ownershipScopes = incrementOwnershipFacets(
    facets.ownershipScopes,
    projection.createdBy === userId ? "mine" : "shared",
  );
  if (
    repos === facets.repos &&
    workspaces === facets.workspaces &&
    ownershipScopes === facets.ownershipScopes
  ) {
    return facets;
  }
  // `chatHosts` is CARRIED, never rebuilt. Dropping it makes the history gate
  // read the response as one from a server that cannot filter by host, which
  // withholds every row behind "Can't filter by host here" - and these entries
  // never refetch on their own (`staleTime`/`gcTime` at Infinity), so a single
  // create would strand the list there. It is carried UNCHANGED because a
  // brand-new epic has no published chats yet, so it contributes to no host's
  // count; the next real fetch is what introduces one.
  return { repos, workspaces, ownershipScopes, chatHosts: facets.chatHosts };
}

function incrementRepoFacets(
  current: ListTasksFacets["repos"],
  repoIdentifiers: readonly TaskRepoIdentifier[],
): ListTasksFacets["repos"] {
  if (repoIdentifiers.length === 0) return current;
  const counts = new Map(
    current.map((facet) => [
      formatRepoIdentifier(facet.repoIdentifier),
      facet.count,
    ]),
  );
  const identifiersByKey = new Map(
    current.map((facet) => [
      formatRepoIdentifier(facet.repoIdentifier),
      facet.repoIdentifier,
    ]),
  );
  for (const identifier of uniqueRepoIdentifiers(repoIdentifiers)) {
    const key = formatRepoIdentifier(identifier);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    identifiersByKey.set(key, identifier);
  }
  return Array.from(counts.entries())
    .flatMap(([key, count]) => {
      const repoIdentifier = identifiersByKey.get(key);
      return repoIdentifier === undefined ? [] : [{ repoIdentifier, count }];
    })
    .sort((left, right) =>
      formatRepoIdentifier(left.repoIdentifier).localeCompare(
        formatRepoIdentifier(right.repoIdentifier),
      ),
    );
}

function uniqueRepoIdentifiers(
  repoIdentifiers: readonly TaskRepoIdentifier[],
): readonly TaskRepoIdentifier[] {
  return Array.from(
    new Map(
      repoIdentifiers.map((identifier) => [
        formatRepoIdentifier(identifier),
        identifier,
      ]),
    ).values(),
  );
}

function incrementWorkspaceFacets(
  current: ListTasksFacets["workspaces"],
  workspaces: readonly TaskWorkspaceIdentifier[],
): ListTasksFacets["workspaces"] {
  if (workspaces.length === 0) return current;
  const counts = new Map(
    current.map((facet) => [
      workspaceIdentifierKey(facet.workspaceIdentifier),
      facet.count,
    ]),
  );
  const workspacesByKey = new Map(
    current.map((facet) => [
      workspaceIdentifierKey(facet.workspaceIdentifier),
      facet.workspaceIdentifier,
    ]),
  );
  for (const workspace of uniqueWorkspaces(workspaces)) {
    const key = workspaceIdentifierKey(workspace);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    workspacesByKey.set(key, workspace);
  }
  return Array.from(counts.entries())
    .flatMap(([key, count]) => {
      const workspaceIdentifier = workspacesByKey.get(key);
      return workspaceIdentifier === undefined
        ? []
        : [{ workspaceIdentifier, count }];
    })
    .sort((left, right) =>
      workspaceIdentifierKey(left.workspaceIdentifier).localeCompare(
        workspaceIdentifierKey(right.workspaceIdentifier),
      ),
    );
}

function uniqueWorkspaces(
  workspaces: readonly TaskWorkspaceIdentifier[],
): readonly TaskWorkspaceIdentifier[] {
  return Array.from(
    new Map(
      workspaces.map((workspace) => [
        workspaceIdentifierKey(workspace),
        workspace,
      ]),
    ).values(),
  );
}

type OwnershipFacetValue = ListTasksFacets["ownershipScopes"][number]["value"];

function incrementOwnershipFacets(
  current: ListTasksFacets["ownershipScopes"],
  value: OwnershipFacetValue,
): ListTasksFacets["ownershipScopes"] {
  if (!current.some((facet) => facet.value === value)) {
    return [...current, { value, count: 1 }].sort(
      (left, right) =>
        ownershipFacetRank(left.value) - ownershipFacetRank(right.value),
    );
  }
  return current.map((facet) =>
    facet.value === value ? { ...facet, count: facet.count + 1 } : facet,
  );
}

function ownershipFacetRank(value: OwnershipFacetValue): number {
  return value === "mine" ? 0 : 1;
}

function matchesOwnershipFilter(
  createdBy: string,
  userId: string,
  filters: NonNullable<ListCloudTasksRequest["filters"]>,
): boolean {
  const ownershipScopes = filters.ownershipScopes ?? [];
  if (ownershipScopes.length === 0) return true;
  const scope = createdBy === userId ? "mine" : "shared";
  return ownershipScopes.includes(scope);
}

function matchesRepoFilter(
  repoLabels: readonly string[],
  filters: NonNullable<ListCloudTasksRequest["filters"]>,
): boolean {
  const selectedLabels = repoFilterLabels(filters);
  if (selectedLabels.length === 0) return true;
  if (filters.repoMatchMode === "all") {
    return selectedLabels.every((label) => repoLabels.includes(label));
  }
  return selectedLabels.some((label) => repoLabels.includes(label));
}

function repoFilterLabels(
  filters: NonNullable<ListCloudTasksRequest["filters"]>,
): readonly string[] {
  const labels = new Set<string>();
  if (
    filters.repoIdentifier !== undefined &&
    filters.repoIdentifier.length > 0
  ) {
    labels.add(filters.repoIdentifier);
  }
  for (const identifier of filters.repoIdentifiers ?? []) {
    labels.add(formatRepoIdentifier(identifier));
  }
  return Array.from(labels);
}

function matchesWorkspaceFilter(
  workspaces: readonly TaskWorkspaceIdentifier[],
  filters: NonNullable<ListCloudTasksRequest["filters"]>,
): boolean {
  const selectedWorkspaces = workspaceFilters(filters);
  if (selectedWorkspaces.length === 0) return true;
  if (filters.workspaceMatchMode === "all") {
    return selectedWorkspaces.every((filter) =>
      workspaces.some((workspace) => workspaceMatchesFilter(workspace, filter)),
    );
  }
  return selectedWorkspaces.some((filter) =>
    workspaces.some((workspace) => workspaceMatchesFilter(workspace, filter)),
  );
}

interface WorkspaceFilter {
  readonly hostId: string | null;
  readonly workspacePath: string | null;
}

function workspaceFilters(
  filters: NonNullable<ListCloudTasksRequest["filters"]>,
): readonly WorkspaceFilter[] {
  const workspaces = new Map<string, WorkspaceFilter>();
  if (filters.hostId !== undefined || filters.workspacePath !== undefined) {
    const filter = {
      hostId: filters.hostId ?? null,
      workspacePath: filters.workspacePath ?? null,
    };
    workspaces.set(workspaceFilterKey(filter), filter);
  }
  for (const workspace of filters.workspaceIdentifiers ?? []) {
    const filter = {
      hostId: workspace.hostId,
      workspacePath: workspace.workspacePath,
    };
    workspaces.set(workspaceFilterKey(filter), filter);
  }
  return Array.from(workspaces.values());
}

function workspaceMatchesFilter(
  workspace: TaskWorkspaceIdentifier,
  filter: WorkspaceFilter,
): boolean {
  if (filter.hostId !== null && workspace.hostId !== filter.hostId) {
    return false;
  }
  if (
    filter.workspacePath !== null &&
    workspace.workspacePath !== filter.workspacePath
  ) {
    return false;
  }
  return true;
}

function workspaceFilterKey(filter: WorkspaceFilter): string {
  return `${filter.hostId ?? ""}\0${filter.workspacePath ?? ""}`;
}

function workspaceIdentifierKey(workspace: TaskWorkspaceIdentifier): string {
  return `${workspace.hostId}\0${workspace.workspacePath}`;
}

interface TaskProjection {
  readonly id: string;
  readonly taskType: "epic" | "phase";
  readonly title: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly createdBy: string;
  readonly repoIdentifiers: readonly TaskRepoIdentifier[];
  readonly repoLabels: readonly string[];
  readonly workspaces: readonly TaskWorkspaceIdentifier[];
}

function taskProjection(task: TaskLight): TaskProjection | null {
  const epic = task.epic?.light;
  if (epic !== null && epic !== undefined) {
    return {
      id: epic.id,
      taskType: "epic",
      title: epic.title,
      createdAt: epic.createdAt,
      updatedAt: epic.updatedAt,
      createdBy: epic.createdBy,
      repoIdentifiers: taskRepoIdentifiers(task),
      repoLabels: taskRepoLabels(task),
      workspaces: taskWorkspaces(task),
    };
  }
  const phase = task.phase?.light;
  if (phase === null || phase === undefined) return null;
  return {
    id: phase.id,
    taskType: "phase",
    title: phase.title,
    createdAt: phase.createdAt,
    updatedAt: phase.updatedAt,
    createdBy: phase.createdBy,
    repoIdentifiers: taskRepoIdentifiers(task),
    repoLabels: taskRepoLabels(task),
    workspaces: taskWorkspaces(task),
  };
}

function taskRepoIdentifiers(task: TaskLight): readonly TaskRepoIdentifier[] {
  const repos = task.epic?.repos ?? task.phase?.repos ?? [];
  return repos.flatMap((repo) =>
    repo.repoIdentifier === null ? [] : [repo.repoIdentifier],
  );
}

function taskRepoLabels(task: TaskLight): readonly string[] {
  return taskRepoIdentifiers(task).map(formatRepoIdentifier);
}

function taskWorkspaces(task: TaskLight): readonly TaskWorkspaceIdentifier[] {
  const workspaces = task.epic?.workspaces ?? task.phase?.workspaces ?? [];
  return workspaces.map((workspace) => ({
    hostId: workspace.hostId,
    workspacePath: workspace.workspacePath,
  }));
}

function compareTaskLights(
  left: ListTaskLight,
  right: ListTaskLight,
  sort: ListTasksSort,
  query: string | null,
): number {
  const leftPinned = left.pinned ?? false;
  const rightPinned = right.pinned ?? false;
  if (leftPinned !== rightPinned) return leftPinned ? -1 : 1;
  const leftProjection = taskProjection(left);
  const rightProjection = taskProjection(right);
  if (leftProjection === null || rightProjection === null) return 0;
  if (sort === "title-asc") {
    return (
      leftProjection.title.localeCompare(rightProjection.title) ||
      compareByRecent(leftProjection, rightProjection)
    );
  }
  if (sort === "title-desc") {
    return (
      rightProjection.title.localeCompare(leftProjection.title) ||
      compareByRecent(leftProjection, rightProjection)
    );
  }
  if (sort === "oldest") {
    return compareByOldest(leftProjection, rightProjection);
  }
  if (sort === "created-desc") {
    return compareByCreated(leftProjection, rightProjection);
  }
  if (sort === "relevance" && query !== null) {
    return (
      relevanceScore(leftProjection, query) -
        relevanceScore(rightProjection, query) ||
      compareByRecent(leftProjection, rightProjection)
    );
  }
  return compareByRecent(leftProjection, rightProjection);
}

function compareByRecent(left: TaskProjection, right: TaskProjection): number {
  if (left.updatedAt > right.updatedAt) return -1;
  if (left.updatedAt < right.updatedAt) return 1;
  if (left.id > right.id) return -1;
  if (left.id < right.id) return 1;
  return 0;
}

function compareByCreated(left: TaskProjection, right: TaskProjection): number {
  if (left.createdAt > right.createdAt) return -1;
  if (left.createdAt < right.createdAt) return 1;
  if (left.id > right.id) return -1;
  if (left.id < right.id) return 1;
  return 0;
}

function compareByOldest(left: TaskProjection, right: TaskProjection): number {
  if (left.updatedAt < right.updatedAt) return -1;
  if (left.updatedAt > right.updatedAt) return 1;
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
}

function relevanceScore(task: TaskProjection, query: string): number {
  const title = task.title.toLowerCase();
  if (title.startsWith(query)) return 0;
  if (title.includes(query)) return 1;
  for (const label of task.repoLabels) {
    if (label.toLowerCase().startsWith(query)) return 2;
  }
  for (const label of task.repoLabels) {
    if (label.toLowerCase().includes(query)) return 3;
  }
  return 4;
}

function normalizedQuery(request: ListCloudTasksRequest): string | null {
  const query = request.filters?.query?.trim().toLowerCase();
  return query === undefined || query.length === 0 ? null : query;
}

function taskWithPreferredEpicTitle(
  task: TaskLight,
  existingTask: TaskLight | undefined,
): TaskLight {
  const epic = task.epic;
  const light = epic?.light;
  if (epic === null || epic === undefined) return task;
  if (light === null || light === undefined) return task;
  const title = liveOpenEpicTitle(light.id) ?? cachedEpicTitle(existingTask);
  if (title === null || title === light.title) return task;
  return {
    ...task,
    epic: {
      ...epic,
      light: {
        ...light,
        title,
      },
    },
  };
}

function cachedEpicTitle(task: TaskLight | undefined): string | null {
  const title = task?.epic?.light?.title;
  return title === undefined || title.trim().length === 0 ? null : title;
}

function liveOpenEpicTitle(epicId: string): string | null {
  const handle = getOpenEpicRegistry().peek(epicId);
  if (handle === null) return null;
  const title = handle.store.getState().epic.title.trim();
  return title.length > 0 ? title : null;
}

/**
 * The submit-time gate (`refuseCreateWithoutCloudVerdict`), re-asked at the
 * dispatch itself rather than before it.
 *
 * The composer's gate reads the negotiated-manifest registry, which remembers
 * a host's last handshake until traffic replaces it. A host that advertised
 * the local-first line and then restarted or rolled back under the same id
 * therefore still admits an unverified create from the moment it went away
 * until this very request's handshake lands - and `epic.create@1.0` on the
 * older process is the cloud-backed create, on the retained credential.
 *
 * This used to force its own handshake with a probe RPC and decide on what
 * that wrote, which narrowed the window without closing it: the probe and the
 * create are two connections, and the host can be replaced between them. So
 * the floor now rides on the create's own request and the transport answers it
 * from the connection carrying the frame ({@link HostRequestOptions}).
 *
 * The subject is now `epic.create`'s own line, `@1.1`. It used to be
 * `epic.listTasks@1.6` - a proxy adopted because `epic.create` advertised no
 * version of its own, resting on "a host on the local-first list line is the
 * host on the local-first create line". That held, but it tied two methods'
 * release histories together with a claim nothing enforced, and it asked the
 * floor about a method this request does not call. Both halves are fixed by
 * asking the method being dispatched.
 *
 * `null` for a `signed-in` session: it may spend the capability whatever the
 * peer's minor is, and pays no floor.
 *
 * A team owner requires `@1.3` whatever the session:
 * an older host's frozen request strips `owner` and would create the person's
 * own epic. `@1.3` is above the local-first floor, so it covers that one too.
 */
function createFloorFor(
  owner: EpicCreateOwner | null,
): RequiredHostMethodVersion | null {
  return epicCreateFloor({
    owner,
    cloudAuthorized: authorizesCloudCapability(useAuthStore.getState().status),
  });
}

/**
 * The guidance for a retry that reached an older host below the create floor,
 * said in the outcome-unknown notice's "The retry was refused" line.
 */
const CREATE_FLOOR_RETRY_REFUSED_GUIDANCE =
  "Traycer couldn't confirm your sign-in on the device that answered. Sign in again, or update that device, then check your epics before trying again.";

/**
 * The transport's pre-send refusal of a create below the cloud-verdict floor.
 * The team-owner floor is not this one: its line is the one which
 * `teamCreateRejectionMessage` reads off the same error type.
 */
function isCreateWithoutCloudVerdictRefusal(
  cause: unknown,
): cause is HostMethodVersionUnsatisfiedError {
  return (
    cause instanceof HostMethodVersionUnsatisfiedError &&
    cause.requirement.version.minor < EPIC_CREATE_TEAM_OWNER_MINOR
  );
}

/**
 * A create refused at the `epic.create@1.1` floor, typed so the toast
 * recognises it from the refusal itself and says the composer's remedy
 * ({@link createWithoutCloudVerdictMessage}) rather than the host's message.
 */
class CreateWithoutCloudVerdictError extends HostRpcError {
  constructor(cause: HostMethodVersionUnsatisfiedError) {
    super({
      code: "RPC_ERROR",
      message: cause.message,
      requestId: cause.requestId,
      method: "epic.create",
      fatalDetails: null,
    });
    this.name = "CreateWithoutCloudVerdictError";
  }
}

/**
 * Re-shapes the transport's pre-send refusal into the copy the composer
 * already shows inline for this condition, so where the refusal is DECIDED
 * moved but what the user reads did not.
 */
function asCreateWithoutCloudVerdictError(cause: unknown): unknown {
  if (!isCreateWithoutCloudVerdictRefusal(cause)) return cause;
  return new CreateWithoutCloudVerdictError(cause);
}

/** The slug of a team owner among the person's teams, or `null`. */
function teamSlugFor(owner: EpicCreateOwner | null): string | null {
  if (owner?.kind !== "team") return null;
  return (
    useAuthStore
      .getState()
      .shareableTeams.find((team) => team.teamId === owner.teamId)?.slug ?? null
  );
}
