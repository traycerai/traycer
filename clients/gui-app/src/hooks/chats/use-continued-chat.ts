import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { QueryClientContext, useQueries } from "@tanstack/react-query";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { queryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  useChatLookupVerdict,
  useHoldChat,
} from "@/hooks/chats/use-chat-lookups";
import {
  wholeChatListDemand,
  type ChatPublicationCandidate,
} from "@/hooks/chats/use-whole-chat-list-demand";
import { useNamedChat } from "@/hooks/chats/use-hold-task-chats";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { makeChatOpenTileRef } from "@/lib/chats/chat-open-tile-ref";
import { publicIdOfHeldChat } from "@/lib/chats/held-chat-public-id";
import type { ChatLookupVerdict } from "@/lib/chats/ensure-chats-held";
import { nextRecordObservation } from "@/lib/chats/record-stream-coverage";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const PUBLICATION_TARGETS_METHOD = "epic.listChatPublicationTargets" as const;

type ContinuedLookup = { readonly viewer: number } & (
  | { readonly kind: "inventory"; readonly after: number }
  | {
      readonly kind: "candidates";
      readonly requestedAt: number;
      readonly candidates: readonly ChatPublicationCandidate[];
    }
  | {
      readonly kind: "settled";
      readonly firstId: string | null;
      readonly firstHostId: string | null;
    }
);

type ContinuedLookups = ReadonlyMap<string, ContinuedLookup>;
const lookupsOf = new WeakMap<
  OpenEpicStoreHandle["store"],
  StoreApi<ContinuedLookups>
>();
const noLookups = createStore<ContinuedLookups>(() => new Map());

function continuedLookups(
  handle: OpenEpicStoreHandle | null,
): StoreApi<ContinuedLookups> {
  if (handle === null) return noLookups;
  const held = lookupsOf.get(handle.store);
  if (held !== undefined) return held;
  const state = createStore<ContinuedLookups>(() => new Map());
  lookupsOf.set(handle.store, state);
  return state;
}

/** The open task's chats, as much of its handle as this asks. */
export interface ListedChats {
  readonly epicId: string;
  readonly store: {
    readonly getState: () => {
      readonly chats: { readonly byId: Readonly<Record<string, unknown>> };
    };
    readonly subscribe: (onChange: () => void) => () => void;
  };
}

const NO_CANDIDATES: readonly string[] = [];

interface ContinuedResult {
  readonly firstId: string | null;
  readonly waiting: boolean;
}

interface ContinuationQueryResult extends ContinuedResult {
  readonly definitive: boolean;
  readonly firstHostId: string | null;
}

/** Read a live list for opens that do not need a frozen whole snapshot. */
function useContinuationCandidates(
  handle: ListedChats | null,
  chatId: string | null,
): readonly string[] {
  const subscribe = useCallback(
    (onChange: () => void) =>
      handle === null ? () => undefined : handle.store.subscribe(onChange),
    [handle],
  );
  const read = useCallback((): string => {
    if (handle === null || chatId === null) return "";
    const chats = handle.store.getState().chats.byId;
    return Object.hasOwn(chats, chatId)
      ? ""
      : Object.keys(chats).sort().join("\n");
  }, [handle, chatId]);
  const listed = useSyncExternalStore(subscribe, read, read);
  return useMemo(
    () => (listed.length === 0 ? NO_CANDIDATES : listed.split("\n")),
    [listed],
  );
}

interface ContinuationOccasion {
  readonly occasion: number | string | null;
  readonly answerSequence: number;
}

function useContinuationTarget(
  client: HostClient<HostRpcRegistry> | null,
  input: ContinuationOccasion & {
    readonly epicId: string;
    readonly chatId: string | null;
    readonly chatIds: readonly string[];
    readonly requestedAt: number | null;
  },
): ContinuationQueryResult {
  const { epicId, chatId, chatIds, requestedAt } = input;
  const viewerUserId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? "",
  );
  const query = useHostQuery<
    HostRpcRegistry,
    typeof PUBLICATION_TARGETS_METHOD
  >({
    cacheKeyIdentity:
      requestedAt === null ? [viewerUserId] : [viewerUserId, requestedAt],
    client,
    method: PUBLICATION_TARGETS_METHOD,
    params: { epicId, chatIds: [...chatIds] },
    options: {
      enabled: chatId !== null && chatIds.length > 0 && viewerUserId.length > 0,
    },
  });
  useRetryPublicationTargets(input, query.isError ? query.refetch : null);
  return {
    firstId:
      query.data?.redirected.find((entry) => entry.publicationChatId === chatId)
        ?.chatId ?? null,
    waiting: query.isEnabled && query.isPending,
    firstHostId: null,
    definitive: query.isSuccess || chatIds.length === 0,
  };
}

function useRetryPublicationTargets(
  { occasion, answerSequence }: ContinuationOccasion,
  retry: (() => unknown) | null,
): void {
  const last = useRef({ occasion, answerSequence });
  useEffect(() => {
    const previous = last.current;
    last.current = { occasion, answerSequence };
    if (retry === null || occasion === null) return;
    if (
      previous.occasion !== occasion ||
      previous.answerSequence !== answerSequence
    ) {
      void retry();
    }
  }, [answerSequence, occasion, retry]);
}

function publicationCandidatesByHost(
  candidates: readonly ChatPublicationCandidate[],
): ReadonlyMap<string, readonly string[]> {
  const byHost = new Map<string, Set<string>>();
  for (const { chatId, hostId } of candidates) {
    const ids = byHost.get(hostId) ?? new Set<string>();
    byHost.set(hostId, ids);
    ids.add(chatId);
  }
  return new Map([...byHost].map(([hostId, ids]) => [hostId, [...ids].sort()]));
}

/** The pool lists the candidates. Only their computers know the publication target. */
function usePoolContinuationTarget(
  client: HostClient<HostRpcRegistry> | null,
  candidates: ReadonlyMap<string, readonly string[]>,
  input: ContinuationOccasion & {
    readonly chatId: string | null;
    readonly epicId: string;
    readonly requestedAt: number | null;
  },
): ContinuationQueryResult {
  const { chatId, epicId, requestedAt } = input;
  const viewer = useAuthStore((state) => state.contextMetadata?.userId ?? "");
  const cache = useContext(QueryClientContext) ?? queryClient;
  const perHost = [...candidates];
  const answers = useQueries(
    {
      queries:
        client === null || viewer.length === 0
          ? []
          : perHost.map(([hostId, chatIds]) => ({
              queryKey: [
                ...queryKeys.hostScope(hostId),
                "continuation",
                viewer,
                epicId,
                requestedAt,
              ],
              queryFn: ({ signal }: { readonly signal: AbortSignal }) =>
                client
                  .createRequesterForHostId(hostId)
                  .requestWithSignal(
                    PUBLICATION_TARGETS_METHOD,
                    { epicId, chatIds: [...chatIds] },
                    signal,
                  ),
            })),
    },
    cache,
  );
  useRetryPublicationTargets(input, () => {
    for (const answer of answers) {
      if (answer.isError) void answer.refetch();
    }
  });
  const matches = answers.flatMap(({ data }, index) => {
    const coords = perHost.at(index);
    if (coords === undefined) return [];
    const narrowed = new Set(
      data?.redirected
        .filter(({ publicationChatId }) => publicationChatId === chatId)
        .map(({ chatId }) => chatId),
    );
    return [...narrowed].map((chatId) => ({ chatId, hostId: coords[0] }));
  });
  const match = matches.length === 1 ? matches[0] : undefined;
  const definitive =
    answers.length === candidates.size &&
    answers.every((answer) => answer.isSuccess);
  return {
    firstId: match?.chatId ?? null,
    firstHostId: match?.hostId ?? null,
    definitive: definitive || match !== undefined,
    waiting: answers.some((answer) => answer.isPending),
  };
}

const NO_CANDIDATES_BY_HOST = new Map<string, readonly string[]>();

function useRememberContinuedLookup(input: {
  readonly lookups: StoreApi<ContinuedLookups>;
  readonly store: OpenEpicStoreHandle["store"] | null;
  readonly chatId: string | null;
  readonly viewer: number | undefined;
  readonly entry: ContinuedLookup | undefined;
  readonly needsInventory: boolean;
  readonly redirect: ContinuationQueryResult;
}): void {
  const { lookups, store, chatId, viewer, entry, needsInventory, redirect } =
    input;
  const { firstId, firstHostId, definitive } = redirect;
  useEffect(() => {
    if (!needsInventory || chatId === null || viewer === undefined) return;
    lookups.setState((current) => {
      if (current.get(chatId)?.viewer === viewer) return current;
      return new Map(current).set(chatId, {
        kind: "inventory",
        viewer,
        after: nextRecordObservation(),
      });
    }, true);
  }, [chatId, lookups, needsInventory, viewer]);
  useLayoutEffect(() => {
    if (chatId === null || entry?.kind !== "inventory" || store === null)
      return;
    return wholeChatListDemand(store).captureSnapshot(
      entry.after,
      (requestedAt, candidates) => {
        if (store.getState().chatRecordRefs.viewerGeneration !== entry.viewer)
          return;
        lookups.setState((current) => {
          if (current.get(chatId) !== entry) return current;
          return new Map(current).set(chatId, {
            kind: "candidates",
            viewer: entry.viewer,
            requestedAt,
            candidates,
          });
        }, true);
      },
    );
  }, [chatId, entry, lookups, store]);
  useEffect(() => {
    if (chatId === null || entry?.kind !== "candidates" || !definitive) return;
    lookups.setState((current) => {
      if (current.get(chatId) !== entry) return current;
      return new Map(current).set(chatId, {
        kind: "settled",
        viewer: entry.viewer,
        firstId,
        firstHostId,
      });
    }, true);
  }, [chatId, definitive, entry, firstId, firstHostId, lookups]);
}

function continuationNeedsInventory(
  omitted: boolean,
  verdict: ChatLookupVerdict,
  redirect: ContinuedResult,
): boolean {
  return (
    omitted &&
    verdict !== "unknown" &&
    verdict !== "held" &&
    redirect.firstId === null &&
    !redirect.waiting
  );
}

/** Matches a published id against either the live list or an earlier whole answer. */
export function useContinuedChatFirstId(
  handle: ListedChats | null,
  chatId: string | null,
  input: {
    readonly entry: ContinuedLookup | undefined;
    readonly occasion: number | string | null;
    readonly answerSequence: number;
  },
): ContinuationQueryResult {
  const { entry, occasion, answerSequence } = input;
  const client = useEpicSessionHostClient();
  const pool = client?.getActiveHostId() === POOL_HOST_ID;
  const live = useContinuationCandidates(
    handle,
    entry === undefined && !pool ? chatId : null,
  );
  const frozen = entry?.kind === "candidates" ? entry : null;
  const candidates = useMemo(
    () =>
      frozen === null
        ? NO_CANDIDATES_BY_HOST
        : publicationCandidatesByHost(frozen.candidates),
    [frozen],
  );
  const chatIds = useMemo(
    () => [...new Set([...candidates.values()].flat())].sort(),
    [candidates],
  );
  const request = {
    epicId: handle?.epicId ?? "",
    chatId,
    requestedAt: frozen?.requestedAt ?? null,
    occasion,
    answerSequence,
  };
  const inventory = frozen === null ? live : chatIds;
  const single = useContinuationTarget(client, {
    ...request,
    chatIds: pool ? NO_CANDIDATES : inventory,
  });
  const byComputer = usePoolContinuationTarget(
    pool ? client : null,
    pool ? candidates : NO_CANDIDATES_BY_HOST,
    request,
  );
  return pool ? byComputer : single;
}

/** A saved tab or link may capture one whole inventory to reverse a continuation. */
export function useExplicitContinuedChat(
  handle: OpenEpicStoreHandle | null,
  chatId: string | null,
  occasion: number | string | null,
): ContinuedResult & {
  readonly recovering: boolean;
  readonly row: ChatProjection | null;
} {
  const store = handle?.store ?? null;
  const lookups = continuedLookups(handle);
  const { viewer, short } = useStore(
    store ?? emptyTask,
    useShallow((state) => ({
      viewer: state?.chatRecordRefs.viewerGeneration,
      short: state?.chatRecordListWithoutAgents === true,
    })),
  );
  const entry = useStore(lookups, (state) => {
    const candidate = chatId === null ? undefined : state.get(chatId);
    if (candidate?.viewer !== viewer) return undefined;
    if (candidate?.kind === "settled" || occasion !== null) return candidate;
    return undefined;
  });
  const openId = occasion === null ? null : chatId;
  const verdict = useChatLookupVerdict(openId);
  useHoldChat(openId);
  const answerSequence = useContinuationAnswerSequence(store, entry);
  const redirect = useContinuedChatFirstId(handle, chatId, {
    entry,
    occasion,
    answerSequence,
  });
  const omitted = short && entry === undefined && openId !== null;
  const needsInventory = continuationNeedsInventory(omitted, verdict, redirect);
  useRememberContinuedLookup({
    lookups,
    store,
    chatId,
    viewer,
    entry,
    needsInventory,
    redirect,
  });

  const settled = entry?.kind === "settled" ? entry : redirect;
  const { firstId, firstHostId } = settled;
  const named = useNamedChat(firstId, false);
  const row =
    firstHostId === null || named?.hostId === firstHostId ? named : null;
  const firstVerdict = useChatLookupVerdict(firstId);
  const recovering = waitsForContinuation({
    omitted,
    verdict,
    entry,
    needsInventory,
    firstId,
    row,
    firstVerdict,
    redirect,
  });
  return {
    firstId: firstHostId !== null && row === null ? null : firstId,
    waiting: redirect.waiting || recovering,
    recovering,
    row,
  };
}

function useContinuationAnswerSequence(
  store: OpenEpicStoreHandle["store"] | null,
  entry: ContinuedLookup | undefined,
): number {
  const answers =
    entry?.kind === "candidates"
      ? store?.getState().chatRecordListAnswerSequence
      : undefined;
  return useSyncExternalStore(
    answers?.subscribe ?? noAnswers,
    answers?.getState ?? noAnswerSequence,
    noAnswerSequence,
  );
}

function waitsForContinuation(input: {
  readonly omitted: boolean;
  readonly verdict: ChatLookupVerdict;
  readonly entry: ContinuedLookup | undefined;
  readonly needsInventory: boolean;
  readonly firstId: string | null;
  readonly row: ChatProjection | null;
  readonly firstVerdict: ChatLookupVerdict;
  readonly redirect: ContinuationQueryResult;
}): boolean {
  const {
    omitted,
    verdict,
    entry,
    needsInventory,
    firstId,
    row,
    firstVerdict,
    redirect,
  } = input;
  return (
    entry?.kind === "inventory" ||
    needsInventory ||
    (omitted && verdict === "unknown") ||
    (entry?.kind === "candidates" && !redirect.definitive) ||
    (firstId !== null &&
      row === null &&
      (firstVerdict === "unknown" || firstVerdict === "held"))
  );
}

const emptyTask = createStore<OpenEpicState | null>(() => null);
const noAnswers = () => () => undefined;
const noAnswerSequence = () => 0;

/** Puts a chat tab opened under a chat's second id onto the chat itself. */
export function useReopenContinuedChatTab(tab: {
  readonly chatId: string | null;
  readonly viewTabId: string;
  readonly paneId: string;
  readonly instanceId: string;
}): boolean {
  const { chatId, viewTabId, paneId, instanceId } = tab;
  const handle = useMaybeOpenEpicHandle();
  const { row, recovering } = useExplicitContinuedChat(
    handle,
    chatId,
    instanceId,
  );
  useEffect(() => {
    if (handle === null || row === null) return;
    const { chatRecordRefs } = handle.store.getState();
    const address = {
      taskId: handle.epicId,
      chatId: row.id,
      ownerHostId: row.hostId,
      ownerUserId: row.userId,
    };
    useEpicCanvasStore.getState().replacePublishedChatTileInTab(
      viewTabId,
      paneId,
      instanceId,
      makeChatOpenTileRef({
        ...address,
        publicId: publicIdOfHeldChat(address, chatRecordRefs),
        name: row.title,
        ownerIsUnreachable: false,
        ownerRefusesStore: false,
        sessionHostId: handle.hostId,
      }),
    );
  }, [handle, row, viewTabId, paneId, instanceId]);
  return recovering;
}
