import { QueryClientContext } from "@tanstack/react-query";
import {
  use,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION } from "@traycer/protocol/host";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS } from "@traycer/protocol/host/epic/chat-records";
import type {
  CourierWorker,
  CourierWorkerLists,
  WorkerModels,
} from "@/components/courier/courier-worker-lists";
import {
  findSelectedModel,
  modelDisplayLabel,
} from "@/components/home/data/landing-options";
import { modelPickerLabel } from "@/components/home/pickers/harness-model-picker-presentation";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import {
  useHostQueries,
  type HostRequestSpec,
} from "@/hooks/host/use-host-queries";
import type { HostQueryResult } from "@/hooks/host/use-host-query";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import type { HostRpcRegistry } from "@/lib/host";
import { CATALOG_LIST_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/catalog-list-response-timeout";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";

type SettingsBatch = ResponseOfMethod<
  HostRpcRegistry,
  "epic.getChatRunSettingsBatch"
>;
type ModelList = ResponseOfMethod<HostRpcRegistry, "agent.gui.listModels">;
type SettingsRequest = HostRequestSpec<
  HostRpcRegistry,
  "epic.getChatRunSettingsBatch"
>;
type ModelsRequest = HostRequestSpec<HostRpcRegistry, "agent.gui.listModels">;

type WorkerLabels = ReadonlyMap<string, string | null>;

const NO_LABELS: WorkerLabels = new Map();

interface HostWorkerChunks {
  readonly hostId: string;
  readonly chunks: ReadonlyArray<ReadonlyArray<string>>;
  readonly chunkIndexByChatId: ReadonlyMap<string, number>;
}

/**
 * Reads the model each listed worker runs, once per opening of the list:
 * mounted with the open list (and remounted for the other list), it snapshots
 * the workers listed when it mounts into fixed 50-worker chunks per host and
 * activates each chunk once a worker in it is mounted during this opening,
 * fetched fresh even where an earlier opening's answer is cached. Nothing else
 * asks again while the list stays open: an already-read chunk is not re-read on
 * scroll, and a model chosen meanwhile shows the next time the list opens. A
 * worker that joins later is named by `WorkerModelsPreload`.
 *
 * Only a host that advertises the batched read is asked; a worker on any other
 * host shows no model. A model's name comes only from the model list of the
 * worker's harness and account on its host, the list the composer's model
 * picker names models from, asked for only for workers that have settings,
 * once per opening at most. Neither read retries. A worker whose settings or
 * model cannot be read has no name, never its raw id. Draws nothing.
 */
export function WorkerModelsReader(props: {
  readonly epicId: string;
  readonly workers: ReadonlyArray<CourierWorker>;
  /**
   * Mounted worker ids when the list windows its rows, or `null` when every
   * listed worker is mounted.
   */
  readonly activeWorkerIds: ReadonlyArray<string> | null;
  readonly onModels: Dispatch<SetStateAction<WorkerModels>>;
}): ReactNode {
  const { epicId, workers, activeWorkerIds, onModels } = props;
  // The workers listed when the list opened, partitioned into stable chunks.
  const [hosts] = useState(() => hostWorkerChunks(workers));
  const openingId = useId();
  return hosts.map((host) => (
    <HostWorkerModelsReader
      key={host.hostId}
      epicId={epicId}
      openingId={openingId}
      host={host}
      workers={workers}
      activeWorkerIds={activeWorkerIds}
      onModels={onModels}
    />
  ));
}

interface PreloadBatch {
  readonly key: string;
  readonly workers: ReadonlyArray<CourierWorker>;
}

/**
 * Reads the listed workers' models before the list opens: the first batch's
 * worth of the lists, then only the workers that join, each once while it
 * stays listed. The open list reads its own fresh names over these. Draws
 * nothing.
 */
export function WorkerModelsPreload(props: {
  readonly epicId: string;
  readonly lists: CourierWorkerLists;
  readonly onModels: Dispatch<SetStateAction<WorkerModels>>;
}): ReactNode {
  const { epicId, lists, onModels } = props;
  const queryClient = use(QueryClientContext);
  const [batches, setBatches] = useState<ReadonlyArray<PreloadBatch>>([]);
  const next = nextPreloadBatches(batches, lists);
  if (next !== batches) setBatches(next);
  if (queryClient === undefined) return null;
  return next.map((batch) => (
    <WorkerModelsReader
      key={batch.key}
      epicId={epicId}
      workers={batch.workers}
      activeWorkerIds={null}
      onModels={onModels}
    />
  ));
}

/** `batches` itself while no listed worker joined and no batch emptied. */
function nextPreloadBatches(
  batches: ReadonlyArray<PreloadBatch>,
  lists: CourierWorkerLists,
): ReadonlyArray<PreloadBatch> {
  const listed = new Map(
    [...lists.working, ...lists.failed].map((worker) => [worker.id, worker]),
  );
  const kept = batches.filter((batch) =>
    batch.workers.some((worker) => listed.has(worker.id)),
  );
  const read = new Set(
    kept.flatMap((batch) => batch.workers.map((worker) => worker.id)),
  );
  const joined = [...listed.values()]
    .slice(0, GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS)
    .filter((worker) => !read.has(worker.id));
  if (joined.length === 0) {
    return kept.length === batches.length ? batches : kept;
  }
  // A worker is in one batch at a time, so its first worker names a batch.
  return [...kept, { key: joined[0].id, workers: joined }];
}

function hostWorkerChunks(
  workers: ReadonlyArray<CourierWorker>,
): ReadonlyArray<HostWorkerChunks> {
  const byHost = new Map<string, Array<string>>();
  for (const worker of workers) {
    if (worker.hostId === null) continue;
    const chatIds = byHost.get(worker.hostId) ?? [];
    chatIds.push(worker.id);
    byHost.set(worker.hostId, chatIds);
  }
  return [...byHost].map(([hostId, chatIds]) => {
    const split = chunks(chatIds, GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS);
    const chunkIndexByChatId = new Map<string, number>();
    split.forEach((chunk, chunkIndex) => {
      for (const chatId of chunk) {
        chunkIndexByChatId.set(chatId, chunkIndex);
      }
    });
    return { hostId, chunks: split, chunkIndexByChatId };
  });
}

function activeChunkIndexes(
  host: HostWorkerChunks,
  workers: ReadonlyArray<CourierWorker>,
  activeWorkerIds: ReadonlyArray<string> | null,
): ReadonlyArray<number> {
  const indexes = new Set<number>();
  if (activeWorkerIds === null) {
    for (const worker of workers) {
      const chunkIndex = host.chunkIndexByChatId.get(worker.id);
      if (chunkIndex !== undefined) indexes.add(chunkIndex);
    }
  } else {
    for (const chatId of activeWorkerIds) {
      const chunkIndex = host.chunkIndexByChatId.get(chatId);
      if (chunkIndex !== undefined) indexes.add(chunkIndex);
    }
  }
  return [...indexes].sort((left, right) => left - right);
}

function containsAllSorted(
  superset: ReadonlyArray<number>,
  subset: ReadonlyArray<number>,
): boolean {
  if (subset.length === 0) return true;
  if (subset.length > superset.length) return false;
  let supIndex = 0;
  let subIndex = 0;
  while (supIndex < superset.length && subIndex < subset.length) {
    if (superset[supIndex] === subset[subIndex]) {
      supIndex += 1;
      subIndex += 1;
    } else if (superset[supIndex] < subset[subIndex]) {
      supIndex += 1;
    } else {
      return false;
    }
  }
  return subIndex === subset.length;
}

function useLatchedChunkIndexes(
  host: HostWorkerChunks,
  workers: ReadonlyArray<CourierWorker>,
  activeWorkerIds: ReadonlyArray<string> | null,
): ReadonlyArray<number> {
  const needed = activeChunkIndexes(host, workers, activeWorkerIds);
  const [latched, setLatched] = useState(needed);
  if (containsAllSorted(latched, needed)) return latched;
  const merged = [...new Set<number>([...latched, ...needed])].sort(
    (left, right) => left - right,
  );
  setLatched(merged);
  return merged;
}

function HostWorkerModelsReader(props: {
  readonly epicId: string;
  readonly openingId: string;
  readonly host: HostWorkerChunks;
  readonly workers: ReadonlyArray<CourierWorker>;
  readonly activeWorkerIds: ReadonlyArray<string> | null;
  readonly onModels: Dispatch<SetStateAction<WorkerModels>>;
}): ReactNode {
  const { epicId, openingId, host, workers, activeWorkerIds, onModels } = props;
  const { hostId } = host;
  // The worker's own host, never the tab's: only it holds the chat's settings.
  const client = useHostClientForHostId(hostId);
  const viewerUserId = useCloudChatViewerId();
  const batchAdvertised =
    useHostMethodSupport(
      useRequesterHostId(client),
      "epic.getChatRunSettingsBatch",
    ) === true;
  const latchedChunks = useLatchedChunkIndexes(host, workers, activeWorkerIds);
  const settingsRequests = useMemo(
    () =>
      latchedChunks.flatMap((chunkIndex): ReadonlyArray<SettingsRequest> => {
        const chatIds = host.chunks.at(chunkIndex);
        return chatIds === undefined
          ? []
          : [
              {
                method: "epic.getChatRunSettingsBatch",
                params: { epicId, chatIds: [...chatIds] },
                cacheKeyIdentity: [viewerUserId, openingId],
              },
            ];
      }),
    [epicId, host.chunks, latchedChunks, openingId, viewerUserId],
  );
  // Scoped to viewer and this list opening so chunks read lazily on scroll
  // during a reopen always fetch fresh without retaining closed-list caches.
  const settingsReads = useHostQueries<
    HostRpcRegistry,
    "epic.getChatRunSettingsBatch"
  >({
    client,
    cacheKeyIdentity: viewerUserId,
    requests: settingsRequests,
    options: {
      enabled: batchAdvertised && viewerUserId.length > 0,
      staleTime: Infinity,
      gcTime: 0,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });
  const settings = settledSettings(settingsReads);
  const modelsRequests = useModelsRequests(settings);
  const modelsReads = useHostQueries<HostRpcRegistry, "agent.gui.listModels">({
    client,
    cacheKeyIdentity: undefined,
    requests: modelsRequests,
    requiredHostMethodVersion: (request) =>
      request.params.profileId === undefined
        ? null
        : AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION,
    responseTimeoutMs: CATALOG_LIST_RESPONSE_TIMEOUT_MS,
    options: {
      // A list once read is kept as the composer's are; a failed one is asked
      // again only at the next opening.
      staleTime: Infinity,
      gcTime: Infinity,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });
  const labels = useStableValue(
    modelLabels(settings, modelsRequests, modelsReads),
    sameLabels,
  );
  useLayoutEffect(() => {
    onModels((previous) => withHostModels(previous, host, labels));
  }, [host, labels, onModels]);
  useLayoutEffect(
    () => () => {
      onModels((previous) => withHostModels(previous, host, NO_LABELS));
    },
    [host, onModels],
  );
  return null;
}

/**
 * Each read worker's settings, from the chunks whose read succeeded: a failed
 * chunk leaves its own workers without a model and the others as they are.
 */
function settledSettings(
  reads: ReadonlyArray<HostQueryResult<SettingsBatch>>,
): ReadonlyMap<string, ChatRunSettings | null> {
  const settings = new Map<string, ChatRunSettings | null>();
  for (const read of reads) {
    if (read.status !== "success") continue;
    for (const entry of read.data.entries) {
      settings.set(entry.chatId, entry.settings);
    }
  }
  return settings;
}

/**
 * One model list per harness and account the read workers run on, kept by
 * identity while that set of lists is the same.
 */
function useModelsRequests(
  settings: ReadonlyMap<string, ChatRunSettings | null>,
): ReadonlyArray<ModelsRequest> {
  const requests = new Map<string, ModelsRequest>();
  for (const tuple of settings.values()) {
    if (tuple === null) continue;
    requests.set(modelsSlot(tuple), {
      method: "agent.gui.listModels",
      params: {
        harnessId: tuple.harnessId,
        workingDirectory: null,
        ...(tuple.profileId === null ? {} : { profileId: tuple.profileId }),
      },
    });
  }
  const sorted = [...requests].sort(([left], [right]) =>
    left.localeCompare(right),
  );
  return useStableValue(
    sorted.map(([, request]) => request),
    (held, next) =>
      held.length === next.length &&
      held.every((request, index) => {
        const other = next.at(index);
        return (
          other !== undefined &&
          request.params.harnessId === other.params.harnessId &&
          request.params.profileId === other.params.profileId
        );
      }),
  );
}

function modelsSlot(settings: ChatRunSettings): string {
  return `${settings.harnessId} ${settings.profileId ?? ""}`;
}

/**
 * Each worker's model name as the composer's model picker shows it, once its
 * settings and its harness and account's model list were both read; `null`
 * where they name no model.
 */
function modelLabels(
  settings: ReadonlyMap<string, ChatRunSettings | null>,
  requests: ReadonlyArray<ModelsRequest>,
  reads: ReadonlyArray<HostQueryResult<ModelList>>,
): WorkerLabels {
  const lists = new Map<string, ModelList["models"]>();
  requests.forEach((request, index) => {
    const read = reads.at(index);
    if (read?.status !== "success") return;
    const { harnessId, profileId } = request.params;
    lists.set(`${harnessId} ${profileId ?? ""}`, read.data.models);
  });
  const labels = new Map<string, string | null>();
  for (const [chatId, tuple] of settings) {
    if (tuple === null) {
      labels.set(chatId, null);
      continue;
    }
    const models = lists.get(modelsSlot(tuple));
    if (models === undefined) continue;
    const selection = {
      harnessId: tuple.harnessId,
      modelSlug: tuple.model,
      profileId: tuple.profileId,
    };
    const model = findSelectedModel(models, selection);
    labels.set(
      chatId,
      model === null
        ? null
        : // The task does not say which folder a worker runs in.
          modelPickerLabel(selection, modelDisplayLabel(model), null),
    );
  }
  return labels;
}

function chunks(
  ids: ReadonlyArray<string>,
  size: number,
): ReadonlyArray<ReadonlyArray<string>> {
  return Array.from(
    { length: Math.ceil(ids.length / size) },
    (_unused, index) => ids.slice(index * size, (index + 1) * size),
  );
}

/**
 * `models` with `labels` as all that is known of `host`'s own workers; names
 * another reader gave the same computer's other workers stay.
 */
function withHostModels(
  models: WorkerModels,
  host: HostWorkerChunks,
  labels: WorkerLabels,
): WorkerModels {
  const { hostId, chunkIndexByChatId } = host;
  const current = models.get(hostId) ?? NO_LABELS;
  const merged = new Map([
    ...[...current].filter(([chatId]) => !chunkIndexByChatId.has(chatId)),
    ...labels,
  ]);
  if (sameLabels(current, merged)) return models;
  const next = new Map(models);
  if (merged.size === 0) next.delete(hostId);
  else next.set(hostId, merged);
  return next;
}

function sameLabels(left: WorkerLabels, right: WorkerLabels): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [chatId, label] of left) {
    if (right.get(chatId) !== label) return false;
  }
  return true;
}
