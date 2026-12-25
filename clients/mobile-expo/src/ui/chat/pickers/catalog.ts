import { queryOptions, type QueryKey } from "@tanstack/react-query";
import {
  AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION,
  type GuiHarnessId,
} from "@traycer/protocol/host";
import type { OpencodeLine } from "@traycer/protocol/common/opencode-line";
import type { ProviderId } from "@traycer/protocol/host/provider-ids";
import { providersChangedServerFrameSchema } from "@traycer/protocol/host/providers-changed-stream";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  RequestOfMethod,
  RequiredHostMethodVersion,
  ResponseOfMethod,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { fetchTraycerModelsViaHttp } from "@traycer-clients/shared/host-client/sandbox-control";
import { isReopenableHostStreamClose } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import type { IStreamSession } from "@traycer-clients/shared/host-transport/i-stream-session";
import { catalogOpencodeLineParam } from "@/hooks/harnesses/chat-opencode-line-context";
import {
  PROVIDER_CATALOG_INVALIDATIONS,
  PROVIDER_INVALIDATIONS,
} from "@/hooks/providers/invalidations";
import { CATALOG_LIST_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/catalog-list-response-timeout";
import { stampHostRpcMethod } from "@/lib/host-rpc-policy/host-method-policy-table";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { sandboxFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { getConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";
import type { ComputerClient } from "../../../client";
import type { AccountReads } from "../../settings/accountReads";
import { samples } from "./sample";

export type Remote = NonNullable<ComputerClient["remote"]>;
export type Method = keyof HostRpcRegistry & string;
export type Answer<M extends Method> = ResponseOfMethod<HostRpcRegistry, M>;

const REFRESH_AFTER = 15 * 60_000;
export const SAMPLE_HOST = "sample";
export function hostOf(remote: Remote | null): string {
  return remote?.hostId ?? SAMPLE_HOST;
}

export function call<M extends Method>(
  remote: Remote,
  method: M,
  params: RequestOfMethod<HostRpcRegistry, M>,
  options: {
    readonly signal: AbortSignal;
    readonly timeout: number | undefined;
    readonly needs: RequiredHostMethodVersion | null;
  },
): Promise<Answer<M>> {
  return remote.session.sendUnary(
    method,
    params,
    null,
    AbortSignal.any([remote.signal, options.signal]),
    null,
    options.timeout,
    false,
    options.needs,
  );
}

/**
 * One cached read of a computer. The key is the reference app's own, so a
 * change made in Settings reaches the pickers and the other way round.
 */
function read<M extends Method & keyof typeof samples>(
  remote: Remote | null,
  method: M,
  params: RequestOfMethod<HostRpcRegistry, M>,
  options: {
    readonly staleTime: number;
    readonly timeout: number | undefined;
    readonly needs: RequiredHostMethodVersion | null;
  },
) {
  const queryKey: QueryKey = hostQueryKeys.method<HostRpcRegistry, M>(
    hostOf(remote),
    method,
    params,
  );
  return queryOptions<Answer<M>>({
    queryKey,
    queryFn: ({ signal }) =>
      remote === null
        ? samples[method](params)
        : call(remote, method, params, { ...options, signal }),
    staleTime: options.staleTime,
    meta: stampHostRpcMethod(undefined, method),
    ...getConditionPollEpisodeCoordinator(queryClient).pollOptionsFor(
      method,
      remote !== null,
    ),
  });
}

export function harnessesQuery(remote: Remote | null) {
  return read(
    remote,
    "agent.gui.listHarnesses",
    {},
    { staleTime: REFRESH_AFTER, timeout: undefined, needs: null },
  );
}

export function providersQuery(remote: Remote | null) {
  return read(
    remote,
    "providers.list",
    { native: null },
    { staleTime: REFRESH_AFTER, timeout: undefined, needs: null },
  );
}

/** Which model lists speak for a run. */
export interface ModelSource {
  readonly remote: Remote | null;
  /** The OpenCode version the chat runs on. Null is the one a new chat gets. */
  readonly line: OpencodeLine | null;
  /** Lists Traycer's models while the run waits for a sandbox, else null. */
  readonly cloud: AccountReads | null;
}

/**
 * One provider's models on one account. A read can start that provider's own
 * server, so nothing reads it again on a timer: `refreshModels` does, when the
 * person shows interest.
 */
export function modelsOf(
  source: ModelSource,
  harnessId: GuiHarnessId,
  profileId: string | null,
) {
  if (source.cloud !== null && harnessId === "traycer")
    return cloudModelsQuery(source.cloud);
  return read(
    source.remote,
    "agent.gui.listModels",
    {
      harnessId,
      workingDirectory: null,
      ...(profileId !== null && { profileId }),
      ...catalogOpencodeLineParam(harnessId, source.line),
    },
    {
      staleTime: Infinity,
      timeout: CATALOG_LIST_RESPONSE_TIMEOUT_MS,
      needs:
        profileId === null
          ? null
          : AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION,
    },
  );
}

/** `modelsOf` for a new chat on this computer. */
export function modelsQuery(
  remote: Remote | null,
  harnessId: GuiHarnessId,
  profileId: string | null,
) {
  return modelsOf({ remote, line: null, cloud: null }, harnessId, profileId);
}

/** Traycer's models as every sandbox runs them, whatever this computer lists. */
function cloudModelsQuery(account: AccountReads) {
  return queryOptions<Answer<"agent.gui.listModels">>({
    queryKey: ["sandbox-traycer-models"],
    queryFn: async () => {
      const bearer = account.bearer();
      if (bearer === null) throw new Error("Sign in to choose a model.");
      const answer = await fetchTraycerModelsViaHttp(
        account.server.baseUrl,
        bearer,
        await account.server.proxyToken(),
      );
      if (answer.kind !== "ok") throw new Error(sandboxFailureMessage(answer));
      return { harnessId: "traycer", models: [...answer.models] };
    },
    staleTime: 10 * 60_000,
  });
}

export function judgeQuery(remote: Remote | null) {
  return read(
    remote,
    "autoJudge.get",
    {},
    { staleTime: REFRESH_AFTER, timeout: undefined, needs: null },
  );
}

/** Reads one model list again if it failed, came back empty or is old. */
export function refreshModels(
  source: ModelSource,
  harnessId: GuiHarnessId,
  profileId: string | null,
): void {
  const options = modelsOf(source, harnessId, profileId);
  const state = queryClient.getQueryState<Answer<"agent.gui.listModels">>(
    options.queryKey,
  );
  if (state === undefined || state.fetchStatus !== "idle") return;
  const due =
    state.status === "error" ||
    !state.data?.models.length ||
    Date.now() - state.dataUpdatedAt >= REFRESH_AFTER;
  if (due) void queryClient.refetchQueries({ queryKey: options.queryKey });
}

/** The Refresh button: asks the computer to check every sign-in again. */
export async function refreshAll(remote: Remote): Promise<void> {
  const list = await call(
    remote,
    "providers.list",
    { native: null, forceAuthRefresh: true },
    { signal: remote.signal, timeout: undefined, needs: null },
  );
  queryClient.setQueryData(providersQuery(remote).queryKey, list);
  await invalidate(
    remote.hostId,
    [...PROVIDER_INVALIDATIONS, ...PROVIDER_CATALOG_INVALIDATIONS].filter(
      (method) => method !== "providers.list",
    ),
    0,
  );
}

function invalidate(
  hostId: string,
  methods: readonly Method[],
  readBefore: number,
) {
  return Promise.all(
    methods.map((method) =>
      queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope(hostId, method),
        predicate: (query) =>
          readBefore === 0 || query.state.dataUpdatedAt < readBefore,
      }),
    ),
  );
}

const watched = new Map<
  Remote["streamClient"],
  { holders: number; stop: () => void }
>();
/**
 * Keeps a computer's lists in step with changes made anywhere else. Callers on
 * the same connection share one subscription.
 */
export function watchProviders(remote: Remote): () => void {
  const client = remote.streamClient;
  const held = watched.get(client) ?? { holders: 0, stop: follow(remote) };
  held.holders += 1;
  watched.set(client, held);
  return () => {
    held.holders -= 1;
    if (held.holders > 0) return;
    watched.delete(client);
    held.stop();
  };
}

function follow(remote: Remote): () => void {
  const { hostId } = remote;
  let stream: IStreamSession | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let wait = 1000;
  let stopped = false;
  // Lists read after this moment already hold whatever the gap hid.
  let missedSince = Date.now();
  const open = () => {
    retry = null;
    const opened = remote.streamClient.subscribe("providers.changed", {});
    stream = opened;
    opened.onServerFrame((envelope) => {
      const frame = providersChangedServerFrameSchema.safeParse(envelope);
      if (!frame.success || frame.data.kind !== "changed") return;
      const { providerId } = frame.data;
      void invalidate(hostId, PROVIDER_INVALIDATIONS, 0);
      for (const method of PROVIDER_CATALOG_INVALIDATIONS)
        void queryClient.invalidateQueries({
          queryKey: modelScope(hostId, method, providerId),
        });
    });
    opened.onStatusChange((status, reason) => {
      if (stopped || stream !== opened) return;
      if (status === "open") {
        wait = 1000;
        void invalidate(
          hostId,
          [...PROVIDER_INVALIDATIONS, ...PROVIDER_CATALOG_INVALIDATIONS],
          missedSince,
        );
        return;
      }
      if (status !== "closed") return;
      missedSince = Date.now();
      if (!isReopenableHostStreamClose(reason) || remote.signal.aborted) return;
      retry = setTimeout(open, wait);
      wait = Math.min(wait * 2, 30_000);
    });
  };
  open();
  return () => {
    stopped = true;
    if (retry !== null) clearTimeout(retry);
    stream?.close();
  };
}

function modelScope(
  hostId: string,
  method: (typeof PROVIDER_CATALOG_INVALIDATIONS)[number],
  changed: ProviderId,
): QueryKey {
  return [
    ...hostQueryKeys.methodScope(hostId, method),
    { harnessId: providerIdToGuiHarnessId(changed) },
  ];
}
