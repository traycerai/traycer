import {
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

const NO_LABELS: ReadonlyMap<string, string> = new Map();

interface HostWorkers {
  readonly hostId: string;
  readonly chatIds: ReadonlyArray<string>;
}

/**
 * Reads the model each listed worker runs, once per opening of the list:
 * mounted with the open list (and remounted for the other list), it takes the
 * workers listed when it mounts and asks each of their hosts one batched read
 * of their saved run settings (up to 50 workers a call), fetched fresh even
 * where an earlier opening's answer is cached. Nothing else asks again while
 * the list stays open: a worker that joins it, or a model chosen meanwhile,
 * shows the next time the list opens. A closed list asks nothing.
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
  readonly onModels: Dispatch<SetStateAction<WorkerModels>>;
}): ReactNode {
  const { epicId, onModels } = props;
  // The workers listed when the list opened.
  const [hosts] = useState(() => hostWorkers(props.workers));
  return hosts.map((host) => (
    <HostWorkerModelsReader
      key={host.hostId}
      epicId={epicId}
      host={host}
      onModels={onModels}
    />
  ));
}

function hostWorkers(
  workers: ReadonlyArray<CourierWorker>,
): ReadonlyArray<HostWorkers> {
  const byHost = new Map<string, Array<string>>();
  for (const worker of workers) {
    if (worker.hostId === null) continue;
    const chatIds = byHost.get(worker.hostId) ?? [];
    chatIds.push(worker.id);
    byHost.set(worker.hostId, chatIds);
  }
  return [...byHost].map(([hostId, chatIds]) => ({ hostId, chatIds }));
}

function HostWorkerModelsReader(props: {
  readonly epicId: string;
  readonly host: HostWorkers;
  readonly onModels: Dispatch<SetStateAction<WorkerModels>>;
}): ReactNode {
  const { epicId, host, onModels } = props;
  const { hostId } = host;
  // The worker's own host, never the tab's: only it holds the chat's settings.
  const client = useHostClientForHostId(hostId);
  const viewerUserId = useCloudChatViewerId();
  const batchAdvertised =
    useHostMethodSupport(
      useRequesterHostId(client),
      "epic.getChatRunSettingsBatch",
    ) === true;
  const settingsRequests = useMemo(
    () =>
      chunks(host.chatIds, GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS).map(
        (chatIds): SettingsRequest => ({
          method: "epic.getChatRunSettingsBatch",
          params: { epicId, chatIds: [...chatIds] },
        }),
      ),
    [epicId, host.chatIds],
  );
  // Keyed by viewer, since the host answers for the caller's own chats only.
  const settingsReads = useHostQueries<
    HostRpcRegistry,
    "epic.getChatRunSettingsBatch"
  >({
    client,
    cacheKeyIdentity: viewerUserId,
    requests: settingsRequests,
    options: {
      enabled: batchAdvertised && viewerUserId.length > 0,
      refetchOnMount: "always",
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
    onModels((previous) => withHostModels(previous, hostId, labels));
  }, [hostId, labels, onModels]);
  useLayoutEffect(
    () => () => {
      onModels((previous) => withHostModels(previous, hostId, NO_LABELS));
    },
    [hostId, onModels],
  );
  return null;
}

/**
 * Each read worker's settings, from the chunks whose read succeeded: a failed
 * chunk leaves its own workers without a model and the others as they are.
 */
function settledSettings(
  reads: ReadonlyArray<HostQueryResult<SettingsBatch>>,
): ReadonlyMap<string, ChatRunSettings> {
  const settings = new Map<string, ChatRunSettings>();
  for (const read of reads) {
    if (read.status !== "success") continue;
    for (const entry of read.data.entries) {
      if (entry.settings !== null) settings.set(entry.chatId, entry.settings);
    }
  }
  return settings;
}

/**
 * One model list per harness and account the read workers run on, kept by
 * identity while that set of lists is the same.
 */
function useModelsRequests(
  settings: ReadonlyMap<string, ChatRunSettings>,
): ReadonlyArray<ModelsRequest> {
  const requests = new Map<string, ModelsRequest>();
  for (const tuple of settings.values()) {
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
 * Each worker's model name as the composer's model picker shows it, where its
 * settings and its harness and account's model list were both read and the
 * list has the model.
 */
function modelLabels(
  settings: ReadonlyMap<string, ChatRunSettings>,
  requests: ReadonlyArray<ModelsRequest>,
  reads: ReadonlyArray<HostQueryResult<ModelList>>,
): ReadonlyMap<string, string> {
  const lists = new Map<string, ModelList["models"]>();
  requests.forEach((request, index) => {
    const read = reads.at(index);
    if (read?.status !== "success") return;
    const { harnessId, profileId } = request.params;
    lists.set(`${harnessId} ${profileId ?? ""}`, read.data.models);
  });
  const labels = new Map<string, string>();
  for (const [chatId, tuple] of settings) {
    const models = lists.get(modelsSlot(tuple));
    if (models === undefined) continue;
    const selection = {
      harnessId: tuple.harnessId,
      modelSlug: tuple.model,
      profileId: tuple.profileId,
    };
    const model = findSelectedModel(models, selection);
    if (model !== null)
      labels.set(chatId, modelPickerLabel(selection, modelDisplayLabel(model)));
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

function withHostModels(
  models: WorkerModels,
  hostId: string,
  labels: ReadonlyMap<string, string>,
): WorkerModels {
  const current = models.get(hostId) ?? NO_LABELS;
  if (sameLabels(current, labels)) return models;
  const next = new Map(models);
  if (labels.size === 0) next.delete(hostId);
  else next.set(hostId, labels);
  return next;
}

function sameLabels(
  left: ReadonlyMap<string, string>,
  right: ReadonlyMap<string, string>,
): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [chatId, label] of left) {
    if (right.get(chatId) !== label) return false;
  }
  return true;
}
