import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ConfigAgentMemoriesResponse } from "@traycer/protocol/host/config/schemas";
import type { EnvironmentStatusResponseV12 } from "@traycer/protocol/host/environment-schemas";
import { settingsSaveItemEdit } from "@traycer/protocol/host/environment/settings-save-mapping";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Switch } from "@/components/ui/switch";
import {
  agentMemoryWriteProgress,
  type AgentMemoryWriteProgress,
} from "@/components/settings/panels/agent-memories-write-progress";
import { AGENT_MEMORIES } from "@/components/settings/panels/agent-memories.definitions";
import { EnvironmentHostBinding } from "@/components/settings/environment/environment-host-binding";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { SettingsRow } from "@/components/settings/settings-row";
import { useEnvironmentHostReadQuery } from "@/hooks/bots/use-environment-host-read-query";
import { useEnvironmentStatusRead } from "@/hooks/environment/use-environment-reads";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import {
  hostClientUnavailableError,
  useHostQuery,
  useHostQueryEntryHash,
  useHostQueryWithResponseMap,
} from "@/hooks/host/use-host-query";
import {
  readHostReadiness,
  useReactiveHostReadiness,
} from "@/hooks/host/use-reactive-host-readiness";
import { useSettingsSave } from "@/hooks/environment/use-settings-save";
import {
  pressedSignInEnded,
  useCloudSavePress,
  useEnvironmentCloud,
} from "@/hooks/environment/use-environment-cloud";
import { useHostScopedMutationForClient } from "@/hooks/host/use-host-scoped-mutation";
import { trackSettingChanged } from "@/lib/analytics";
import { configMutationKeys } from "@/lib/query-keys";
import {
  HostRuntimeContext,
  useHostBinding,
  useHostClient,
  type HostRpcRegistry,
} from "@/lib/host";
import { ConfigurationWriteFeedback } from "@/components/settings/environment/configuration-write-feedback";
import {
  configurationWriteIssue,
  type ConfigurationWriteIssue,
} from "@/components/settings/environment/configuration-write-issue";
import {
  useCanEditConfiguration,
  useConfigurationEnvironmentId,
  useConfigurationIsPersonal,
  useConfigurationSource,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { useEnvironmentAgentMemoriesQuery } from "@/hooks/environment/team/use-agent-memories-query";
import { useConfigurationItemMutations } from "@/hooks/environment/team/use-configuration-item-mutations";
import { ConfigurationReadFailed } from "@/components/settings/environment/team-read-failed";
import {
  useBoundedRead,
  type BoundedRead,
} from "@/hooks/environment/team/use-bounded-read";
import { usePickedTeamLabel } from "@/components/settings/environment/team-pick-label";
import { HostReadFailure } from "@/components/settings/host-scope/host-scope-gate";
import { PersonalMemoriesComputerStatus } from "@/components/settings/personal/personal-page-frame";
import { useRereadOnStaleWrite } from "@/hooks/environment/use-reread-on-stale-write";
import { staleWriteMessage } from "@/lib/environment/stale-write";
import { useSaveNotice } from "@/hooks/environment/use-save-notice";

const AGENT_MEMORIES_GET = "config.agentMemories.get";
const AGENT_MEMORIES_SET = "config.agentMemories.set";
const SAVED_KINDS = ["agent_memory"] as const;

interface ConfirmationSnapshot<T> {
  readonly response: T;
  readonly attempt: symbol | null | undefined;
}

interface AgentMemoryObservation {
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string | null;
  readonly queryRead: ConfigAgentMemoriesResponse | undefined;
  readonly active: boolean;
  readonly read: ConfigAgentMemoriesResponse | undefined;
  readonly progress: AgentMemoryWriteProgress;
}

function shownMemoryObservation(input: {
  readonly observation: AgentMemoryObservation | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly source: ConfigurationSource;
  readonly queryRead: ConfigAgentMemoriesResponse | undefined;
}): AgentMemoryObservation | null {
  const { observation, client, hostId, source, queryRead } = input;
  if (
    observation === null ||
    observation.client !== client ||
    observation.hostId !== hostId
  )
    return null;
  if (
    source.kind === "pool" &&
    observation.read?.environmentId !== source.environmentId
  )
    return null;
  return observation.active || observation.queryRead === queryRead
    ? observation
    : null;
}

function memoryReadPlacement(input: {
  readonly source: ConfigurationSource;
  readonly read: ConfigAgentMemoriesResponse | undefined;
  readonly queryRead: ConfigAgentMemoriesResponse | undefined;
  readonly hostMode: boolean;
}): {
  readonly legacyEnvironment: boolean;
  readonly hostMismatch: boolean;
  readonly serviceMode: boolean;
} {
  if (input.source.kind === "host")
    return {
      legacyEnvironment: false,
      hostMismatch: false,
      serviceMode: false,
    };
  const legacyEnvironment = input.read?.itemRevision === "legacy";
  const hostMismatch =
    input.queryRead !== undefined &&
    input.queryRead.environmentId !== input.source.environmentId;
  return {
    legacyEnvironment,
    hostMismatch,
    serviceMode: !input.hostMode || legacyEnvironment || hostMismatch,
  };
}

/** Reverted cancellation can return old data; only this attempt can confirm. */
function confirmationData<T>(
  snapshot: ConfirmationSnapshot<T> | undefined,
  attempt: symbol,
  method: string,
): T {
  if (snapshot === undefined || snapshot.attempt !== attempt)
    throw hostClientUnavailableError(method);
  return snapshot.response;
}

/**
 * Settings ▸ Memories: whether the configuration's agents are shown its
 * shared memories and keep them current.
 *
 * The row shows the computer's applied value when it serves the selected
 * configuration, and the configuration's service value otherwise. Its save
 * uses the revision of the value that was shown.
 */
export function AgentMemoriesSettingsPanel(): ReactNode {
  const source = useConfigurationSource();
  return source.kind === "pool" ? (
    <AgentMemoriesTarget />
  ) : (
    <EnvironmentHostBinding>
      <AgentMemoriesTarget />
    </EnvironmentHostBinding>
  );
}

/** Environment pages use this physical computer; Local retains its picked host. */
function AgentMemoriesTarget(): ReactNode {
  const source = useConfigurationSource();
  const binding = useHostBinding();
  const localHostId = useReactiveLocalHostId();
  const localClient = useHostClientForHostId(localHostId);
  const physicalAvailable =
    localHostId !== null && localClient !== null && binding !== null;
  const target = useMemo(
    () =>
      source.kind === "pool" &&
      localHostId !== null &&
      localClient !== null &&
      binding !== null
        ? { ...binding, hostId: localHostId, hostClient: localClient }
        : binding,
    [source.kind, localHostId, localClient, binding],
  );
  return (
    <HostRuntimeContext.Provider value={target}>
      <AgentMemoriesPlacement
        physicalAvailable={source.kind === "host" || physicalAvailable}
      />
    </HostRuntimeContext.Provider>
  );
}

const SETTING_STATUS = `${AGENT_MEMORIES.definitions.traycerMemories.description} Running agents pick this up on their next turn.`;

/**
 * How long the row keeps re-reading for a write it has not been able to place.
 * Past it the row says the change was not confirmed here and stops asking: a
 * host whose delta never comes would otherwise be re-read for ever, and the
 * extra reads promise the person nothing the line does not already say.
 */
const AGENT_MEMORY_CONFIRM_BOUND_MS = 60_000;

/** The line under the host row, in the order the person needs it. */
function hostRowStatus(input: {
  readonly readFailed: boolean;
  readonly progress: AgentMemoryWriteProgress;
}): string {
  if (input.readFailed)
    return "Couldn't read this host's common memory setting. Check the host connection and reopen Settings.";
  switch (input.progress.kind) {
    case "queued":
      return "Waiting to reach your configuration. This computer will send the change when it is online.";
    case "waiting":
      return "Saved to your configuration. This host hasn't picked it up yet; it will when it does.";
    case "unconfirmed":
      return "Whether this change took effect can't be shown here. Reopen Settings to read it again.";
    case "refused":
      return "Your configuration refused this change. Reopen Settings to read what it holds.";
    case "stale":
      return "Someone else changed this setting first. Reopen Settings to read what your configuration holds.";
    case "settled":
      return SETTING_STATUS;
  }
}

/** Select the window computer only after its binding names this environment. */
function AgentMemoriesPlacement(props: {
  readonly physicalAvailable: boolean;
}): ReactNode {
  const client = useHostClient();
  const source = useConfigurationSource();
  const hostId = useRequesterHostId(client);
  const readiness = useReactiveHostReadiness(client);
  const { put } = useConfigurationItemMutations();
  const [hostWrites, setHostWrites] = useState(0);
  const hostWritesRef = useRef(0);
  const serviceWriteRef = useRef(false);
  const saveNotice = useSaveNotice();
  const capturePress = useCloudSavePress();
  const issue =
    put.data === undefined ? null : configurationWriteIssue(put.data);
  const getSupported = useHostMethodSupport(hostId, AGENT_MEMORIES_GET);
  const setSupported = useHostMethodSupport(hostId, AGENT_MEMORIES_SET);
  const supported =
    getSupported === null || setSupported === null
      ? null
      : getSupported && setSupported;
  const placement = useEnvironmentHostReadQuery(
    client,
    hostId,
    source.kind === "pool" && props.physicalAvailable && hostId !== null,
  );
  const selectedEnvironmentId =
    source.kind === "pool" ? source.environmentId : null;
  const computerRunsEnvironment =
    source.kind === "pool" &&
    placement.kind === "binding" &&
    !placement.query.isError &&
    placement.query.data?.environment.environmentId === source.environmentId;
  const hostMode =
    source.kind === "host" ||
    (props.physicalAvailable &&
      computerRunsEnvironment &&
      supported === true &&
      readiness.canExecute);
  function beginHostWrite(): boolean {
    if (hostWritesRef.current !== 0 || serviceWriteRef.current) return false;
    hostWritesRef.current += 1;
    setHostWrites(hostWritesRef.current);
    return true;
  }
  function endHostWrite(): void {
    hostWritesRef.current -= 1;
    setHostWrites(hostWritesRef.current);
  }
  function saveService(input: {
    readonly environmentId: string;
    readonly enabled: boolean;
    readonly revision: number | null;
  }): void {
    if (hostWritesRef.current !== 0 || serviceWriteRef.current) return;
    const mapped = settingsSaveItemEdit(
      { method: AGENT_MEMORIES_SET, request: { enabled: input.enabled } },
      { rows: [], hostOs: null },
    );
    if (mapped.kind !== "proposal" || mapped.edit.operation !== "put")
      throw new Error("Could not map the Memories setting");
    const notice = saveNotice();
    const pressed = capturePress(null);
    serviceWriteRef.current = true;
    put.mutate(
      {
        environmentId: input.environmentId,
        kind: mapped.edit.kind,
        key: mapped.edit.key,
        os: mapped.edit.os,
        value: mapped.edit.value,
        revision: input.revision,
        from: null,
      },
      {
        onSettled: () => {
          serviceWriteRef.current = false;
        },
        onSuccess: (answer) => {
          if (
            answer.outcome !== "conflict" ||
            pressedSignInEnded(pressed) ||
            !notice.shows()
          )
            return;
          const shown = toast.info(
            staleWriteMessage({
              changedBy: { kind: "dashboard" },
              currentRevision: answer.current?.revision ?? null,
            }),
          );
          notice.hold(() => toast.dismiss(shown));
        },
      },
    );
  }
  return (
    <AgentMemoriesRow
      key={JSON.stringify([hostId, selectedEnvironmentId, hostMode])}
      hostMode={hostMode}
      supported={supported}
      saveService={saveService}
      servicePending={put.isPending}
      hostPending={hostWrites !== 0}
      beginHostWrite={beginHostWrite}
      endHostWrite={endHostWrite}
      issue={issue}
    />
  );
}

interface AgentMemoriesRowProps {
  readonly hostMode: boolean;
  readonly supported: boolean | null;
  readonly saveService: (input: {
    readonly environmentId: string;
    readonly enabled: boolean;
    readonly revision: number | null;
  }) => void;
  readonly servicePending: boolean;
  readonly hostPending: boolean;
  readonly beginHostWrite: () => boolean;
  readonly endHostWrite: () => void;
  readonly issue: ConfigurationWriteIssue;
}

function AgentMemoriesRow(props: AgentMemoriesRowProps): ReactNode {
  const client = useHostClient();
  const source = useConfigurationSource();
  const selectedEnvironmentId = useConfigurationEnvironmentId();
  const hostId = useRequesterHostId(client);
  const {
    hostMode,
    supported,
    saveService,
    servicePending,
    hostPending: hostWritePending,
    beginHostWrite,
    endHostWrite,
    issue,
  } = props;
  const cloudQuery = useEnvironmentAgentMemoriesQuery(false);
  const prepareSave = useSettingsSave(hostMode ? client : null, SAVED_KINDS);
  const cloudSource = useEnvironmentCloud();
  const queryClient = useQueryClient();
  const readEpisode = useRef(0);
  const pressedEpisode = useRef(0);
  const entryHash = useHostQueryEntryHash({
    cacheKeyIdentity: undefined,
    client,
    method: AGENT_MEMORIES_GET,
    params: {},
  });
  const setEnabled = useHostScopedMutationForClient(client, {
    method: AGENT_MEMORIES_SET,
    followSettingsSave: {
      source: cloudSource,
      follow: (request, sentOn, pressedOn) =>
        prepareSave(
          read !== undefined &&
            read.environmentId !== null &&
            read.itemRevision !== "legacy"
            ? {
                method: AGENT_MEMORIES_SET,
                request,
                displayedItem: {
                  environmentId: read.environmentId,
                  revision:
                    read.itemRevision === undefined
                      ? "unavailable"
                      : read.itemRevision,
                },
              }
            : { method: AGENT_MEMORIES_SET, request },
          sentOn.getActiveHostId(),
          pressedOn,
        ),
      // The row confirms the save as it confirms one the host sent on.
      answerSaved: ({ request, saved }) =>
        Promise.resolve({
          state: "saved" as const,
          enabled: request.enabled,
          revision: saved.revision,
          environmentId: saved.environmentId,
          uploadId: null,
        }),
    },
    mutationKey: configMutationKeys.agentMemoriesSet(),
    errorMessage: "Couldn't change the common memory setting",
    // The observer owns sequential confirmation reads. Mark this exact entry
    // stale without launching a parallel fetch; reopening before confirmation
    // must re-read even inside the normal cache freshness window.
    invalidateMethods: [],
    captureContext: () => ({ entryHash, episode: pressedEpisode.current }),
    onSettled: (_hostId, captured) => {
      endHostWrite();
      if (captured.episode !== readEpisode.current) {
        const capturedEntry = {
          predicate: (entry: { queryHash: string }) =>
            entry.queryHash === captured.entryHash,
        };
        void queryClient
          .cancelQueries(capturedEntry)
          .then(() => queryClient.invalidateQueries(capturedEntry));
        return;
      }
      // Cancel first: an older GET could otherwise clear this invalidation
      // after an uncertain write, or restore its pre-fetch snapshot on unmount.
      void queryClient.cancelQueries({
        predicate: (entry) => entry.queryHash === captured.entryHash,
      });
      void queryClient.invalidateQueries({
        predicate: (entry) => entry.queryHash === captured.entryHash,
        refetchType: "none",
      });
    },
  });
  const query = useHostQuery<HostRpcRegistry, "config.agentMemories.get">({
    cacheKeyIdentity: undefined,
    client,
    method: AGENT_MEMORIES_GET,
    params: {},
    // Read on every open, however fresh the cache: since any earlier answer
    // the computer may have moved to another configuration, or the setting
    // may have changed elsewhere, and this row is where the person checks.
    // One `get` per open; the cached answer shows until it lands. A write's
    // read is published here only once the host has reached it, so this read
    // agrees with it or is newer.
    options: {
      enabled: hostMode && supported === true,
      refetchOnMount: "always",
    },
  });
  const [observation, setObservation] = useState<AgentMemoryObservation | null>(
    null,
  );
  const observer = useRef<{
    readonly client: HostClient<HostRpcRegistry>;
    readonly live: () => boolean;
    readonly stop: () => void;
  } | null>(null);
  // Confirmation snapshots are isolated from the canonical getter until the
  // receipt and revision floor establish that this write has been applied.
  const confirmationId = useId();
  const confirmationIdentity = ["agent-memory-confirmation", confirmationId];
  function preflightConfirmation(method: string): void {
    const current = observer.current;
    if (
      current?.client !== client ||
      !current.live() ||
      !readHostReadiness(client).canExecute
    )
      throw hostClientUnavailableError(method);
  }
  const readAttempt = useRef<symbol | null>(null);
  const statusAttempt = useRef<symbol | null>(null);
  const confirmationRead = useHostQueryWithResponseMap<
    HostRpcRegistry,
    "config.agentMemories.get",
    ConfirmationSnapshot<ConfigAgentMemoriesResponse>,
    symbol | null
  >({
    cacheKeyIdentity: confirmationIdentity,
    client,
    method: AGENT_MEMORIES_GET,
    params: {},
    options: { enabled: false, poll: false, gcTime: 0, retry: false },
    preflight: () => preflightConfirmation(AGENT_MEMORIES_GET),
    captureRequestContext: () => readAttempt.current,
    mapResponse: ({ response, requestContext }) => ({
      response,
      attempt: requestContext,
    }),
  });
  const confirmationStatus = useHostQueryWithResponseMap<
    HostRpcRegistry,
    "environment.status",
    ConfirmationSnapshot<EnvironmentStatusResponseV12>,
    symbol | null
  >({
    cacheKeyIdentity: confirmationIdentity,
    client,
    method: "environment.status",
    params: {},
    options: { enabled: false, poll: false, gcTime: 0 },
    preflight: () => preflightConfirmation("environment.status"),
    captureRequestContext: () => statusAttempt.current,
    mapResponse: ({ response, requestContext }) => ({
      response,
      attempt: requestContext,
    }),
  });
  const confirmationReadHash = useHostQueryEntryHash({
    cacheKeyIdentity: confirmationIdentity,
    client,
    method: AGENT_MEMORIES_GET,
    params: {},
  });
  const confirmationStatusHash = useHostQueryEntryHash({
    cacheKeyIdentity: confirmationIdentity,
    client,
    method: "environment.status",
    params: {},
  });
  // Replacing the requester retires its observation, even for the same host.
  // A terminal observation bridges the cached read from before submission.
  // Once the real query receives another snapshot it owns the row again.
  const shown = shownMemoryObservation({
    observation,
    client,
    hostId,
    source,
    queryRead: query.data,
  });
  const read = shown?.read ?? query.data;
  const { legacyEnvironment, hostMismatch, serviceMode } = memoryReadPlacement({
    source,
    read,
    queryRead: query.data,
    hostMode,
  });
  useEffect(() => {
    readEpisode.current += 1;
    return () => {
      readEpisode.current += 1;
      observer.current?.stop();
      observer.current = null;
      setObservation(null);
    };
  }, [client, hostMode, selectedEnvironmentId, serviceMode]);
  const cloudRead = useBoundedRead({
    isPending: serviceMode && cloudQuery.isPending,
    isError: serviceMode && cloudQuery.isError,
    refetch: cloudQuery.refetch,
  });
  const observeHost = source.kind === "pool" && hostMode && !legacyEnvironment;
  useEnvironmentStatusRead(
    observeHost ? client : null,
    observeHost ? hostId : null,
    observeHost,
  );

  function submit(asked: boolean): void {
    if (!beginHostWrite()) return;
    pressedEpisode.current = readEpisode.current;
    observer.current?.stop();
    const controller = new AbortController();
    const expiresAt = Date.now() + AGENT_MEMORY_CONFIRM_BOUND_MS;
    const environmentId =
      source.kind === "pool"
        ? source.environmentId
        : (read?.environmentId ?? null);
    let timer: number | null = null;
    let deadline: number | null = null;
    let latestRead = read;
    let queryRead = query.data;
    let publishedConfirmation = false;
    function cacheRead(): void {
      const capturedEntry = {
        predicate: (cached: { queryHash: string }) =>
          cached.queryHash === entryHash,
      };
      const canonicalRead = queryClient
        .getQueriesData<ConfigAgentMemoriesResponse>(capturedEntry)
        .at(0)?.[1];
      // A changed query owns its environment and equal/newer revision. A
      // confirmed newer revision of that same environment can still advance it.
      if (
        canonicalRead !== queryRead &&
        !(
          latestRead?.environmentId !== null &&
          latestRead?.environmentId !== undefined &&
          canonicalRead?.environmentId === latestRead.environmentId &&
          canonicalRead.revision !== null &&
          latestRead.revision !== null &&
          canonicalRead.revision < latestRead.revision
        )
      )
        return;
      // Fence a GET started before confirmation: cancellation happens
      // synchronously, so its eventual response cannot overwrite this snapshot.
      void queryClient.cancelQueries(capturedEntry);
      const entries = queryClient.setQueriesData<ConfigAgentMemoriesResponse>(
        capturedEntry,
        latestRead,
      );
      queryRead = entries.at(0)?.[1] ?? queryRead;
      publishedConfirmation = true;
    }
    function stop(): void {
      controller.abort();
      void queryClient.cancelQueries({
        predicate: (entry) =>
          entry.queryHash === confirmationReadHash ||
          entry.queryHash === confirmationStatusHash,
      });
      if (timer !== null) window.clearTimeout(timer);
      if (deadline !== null) window.clearTimeout(deadline);
      if (!publishedConfirmation) {
        const capturedEntry = {
          predicate: (cached: { queryHash: string }) =>
            cached.queryHash === entryHash,
        };
        // A focus read can freshen the old projection after settlement. Leave
        // unconfirmed observations stale on departure or expiry, fencing any
        // in-flight read before invalidation so it cannot restore freshness.
        void queryClient.cancelQueries(capturedEntry);
        void queryClient.invalidateQueries({
          ...capturedEntry,
          refetchType: "none",
        });
      }
    }
    const current = { client, live, stop };
    observer.current = current;
    function live(): boolean {
      return (
        observer.current === current &&
        !controller.signal.aborted &&
        client.getActiveHostId() === hostId &&
        Date.now() < expiresAt
      );
    }
    function show(progress: AgentMemoryWriteProgress, active: boolean): void {
      setObservation({
        client,
        hostId,
        queryRead,
        active,
        read: latestRead,
        progress,
      });
    }
    function finish(progress: AgentMemoryWriteProgress): void {
      show(progress, false);
      stop();
      if (observer.current === current) observer.current = null;
    }
    function finishAfterRead(progress: AgentMemoryWriteProgress): void {
      if (progress.kind === "settled") cacheRead();
      finish(progress);
    }
    show({ kind: "settled" }, true);
    // Armed at submission, independently of mutation and read completion.
    deadline = window.setTimeout(() => {
      if (observer.current !== current) return;
      finish({ kind: "unconfirmed" });
    }, AGENT_MEMORY_CONFIRM_BOUND_MS);
    setEnabled.mutate(
      { enabled: asked },
      {
        onError: () => {
          if (!live()) return;
          // The shared mutation reports setter failures, including after this
          // row unmounts. Retire the observation without repeating that notice.
          finish({ kind: "settled" });
        },
        onSuccess: (response) => {
          if (!live()) return;
          // Saved on a computer bound to no configuration: in force here like `applied`.
          if (response.state === "local_only") {
            if (environmentId !== null) {
              finish({ kind: "settled" });
              return;
            }
            latestRead = {
              enabled: response.enabled,
              revision: null,
              environmentId: null,
            };
            finishAfterRead({ kind: "settled" });
            return;
          }
          if (
            environmentId !== null &&
            response.environmentId !== environmentId
          ) {
            finish({ kind: "settled" });
            return;
          }
          let answer = response;
          if (answer.state === "applied") {
            latestRead = {
              enabled: answer.enabled,
              revision: answer.revision,
              environmentId: answer.environmentId,
              ...(read?.itemRevision === "legacy" &&
              read.environmentId !== null &&
              read.environmentId === answer.environmentId
                ? { itemRevision: "legacy" as const }
                : {}),
            };
            finishAfterRead({ kind: "settled" });
            return;
          }
          if (answer.state === "saved" && answer.revision === null) {
            finish({ kind: "unconfirmed" });
            return;
          }
          show(
            { kind: answer.state === "queued" ? "queued" : "waiting" },
            true,
          );
          async function tick(): Promise<void> {
            if (!live()) return;
            try {
              const initialAttempt = Symbol();
              readAttempt.current = initialAttempt;
              latestRead = confirmationData(
                (await confirmationRead.refetch({ throwOnError: true })).data,
                initialAttempt,
                AGENT_MEMORIES_GET,
              );
              if (!live()) return;
              if (
                latestRead.environmentId !== null &&
                latestRead.environmentId !== answer.environmentId
              ) {
                finishAfterRead({ kind: "settled" });
                return;
              }
              let queue;
              if (answer.state === "queued") {
                const receiptAttempt = Symbol();
                statusAttempt.current = receiptAttempt;
                queue = confirmationData(
                  (await confirmationStatus.refetch({ throwOnError: true }))
                    .data,
                  receiptAttempt,
                  "environment.status",
                );
                if (!live()) return;
                // The host can rebind during the status request. Read the binding
                // again before accepting its receipt against the previous snapshot.
                const bindingAttempt = Symbol();
                readAttempt.current = bindingAttempt;
                latestRead = confirmationData(
                  (await confirmationRead.refetch({ throwOnError: true })).data,
                  bindingAttempt,
                  AGENT_MEMORIES_GET,
                );
                if (!live()) return;
                if (
                  latestRead.environmentId !== null &&
                  latestRead.environmentId !== answer.environmentId
                ) {
                  finishAfterRead({ kind: "settled" });
                  return;
                }
                const receipt = queue.acceptedUploads.find(
                  (entry) =>
                    entry.uploadId === answer.uploadId &&
                    entry.environmentId === answer.environmentId &&
                    entry.kind === "agent_memory" &&
                    entry.key === "memory" &&
                    entry.os === "any",
                );
                // Keep the saved floor even if a later status omits this witness.
                if (receipt !== undefined)
                  answer = {
                    ...answer,
                    state: "saved",
                    revision: receipt.revision,
                  };
              }
              const progress = agentMemoryWriteProgress({
                answer,
                asked,
                read: latestRead,
                queue,
              });
              if (progress.kind !== "waiting" && progress.kind !== "queued") {
                finishAfterRead(progress);
                return;
              }
              show(progress, true);
            } catch {
              // A failed read is unavailable evidence, not a write refusal.
              if (!live()) return;
            }
            if (live())
              timer = window.setTimeout(() => {
                void tick();
              }, 5_000);
          }
          void tick();
        },
      },
    );
  }

  const activeHostMode = hostMode && !serviceMode;
  useRereadOnStaleWrite(
    source.kind === "pool" && activeHostMode ? hostId : null,
    null,
  );
  return (
    <AgentMemoriesPresentation
      hostId={hostId}
      activeHostMode={activeHostMode}
      hostMode={hostMode}
      serviceMode={serviceMode}
      hostMismatch={hostMismatch}
      selectedEnvironmentId={selectedEnvironmentId}
      supported={supported}
      read={read}
      query={query}
      cloudQuery={cloudQuery}
      cloudRead={cloudRead}
      progress={shown?.progress ?? { kind: "settled" }}
      hostMutationPending={setEnabled.isPending}
      servicePending={servicePending}
      hostWritePending={hostWritePending}
      issue={issue}
      submit={submit}
      saveService={saveService}
    />
  );
}

interface AgentMemoriesPresentationProps {
  readonly hostId: string | null;
  readonly activeHostMode: boolean;
  readonly hostMode: boolean;
  readonly serviceMode: boolean;
  readonly hostMismatch: boolean;
  readonly selectedEnvironmentId: string | null;
  readonly supported: boolean | null;
  readonly read: ConfigAgentMemoriesResponse | undefined;
  readonly query: {
    readonly isPending: boolean;
    readonly isError: boolean;
    readonly error: HostRpcError | null;
  };
  readonly cloudQuery: {
    readonly data:
      | { readonly enabled: boolean; readonly revision: number | null }
      | undefined;
  };
  readonly cloudRead: BoundedRead;
  readonly progress: AgentMemoryWriteProgress;
  readonly hostMutationPending: boolean;
  readonly servicePending: boolean;
  readonly hostWritePending: boolean;
  readonly issue: ConfigurationWriteIssue;
  readonly submit: (asked: boolean) => void;
  readonly saveService: AgentMemoriesRowProps["saveService"];
}

function AgentMemoriesPresentation(
  props: AgentMemoriesPresentationProps,
): ReactNode {
  const source = useConfigurationSource();
  const personal = useConfigurationIsPersonal();
  const teamName =
    usePickedTeamLabel(source.kind === "pool" ? source.environmentId : "") ??
    "this team";
  const canEdit = useCanEditConfiguration();
  const activeHostMode = props.activeHostMode;
  const serviceMode = props.serviceMode;
  const cloudQuery = props.cloudQuery;
  const hostMutationPending = props.hostMutationPending;
  const servicePending = props.servicePending;
  const hostWritePending = props.hostWritePending;
  const issue = props.issue;
  const submit = props.submit;
  const saveService = props.saveService;
  const { value, disabled } = memorySwitchState(props);
  const status = memoryStatus(props);
  const control = (
    <AgentMemoriesSwitch
      canEdit={canEdit}
      value={value}
      disabled={disabled}
      busy={hostMutationPending || hostWritePending || servicePending}
      onChange={(enabled) => {
        trackSettingChanged("agent-memories", "useTraycerMemories");
        if (activeHostMode) submit(enabled);
        else if (source.kind === "pool" && cloudQuery.data !== undefined)
          saveService({
            environmentId: source.environmentId,
            enabled,
            revision: cloudQuery.data.revision,
          });
      }}
    />
  );
  const page = (
    <SettingsPanelShell
      title={AGENT_MEMORIES.page.label}
      description={
        source.kind === "pool" && !personal
          ? `What ${teamName}'s agents carry from one task to the next, on every computer and sandbox running ${teamName}.`
          : "What your agents carry from one task to the next, on every computer and sandbox running this configuration."
      }
      bodyClassName="flex flex-col gap-3 overflow-visible rounded-none border-none bg-transparent"
    >
      <SettingsGroup
        group={AGENT_MEMORIES.definitions.memories}
        showTitle={false}
        tone="default"
        dataTestId="settings-agent-memories"
        fill={false}
      >
        <div className="flex flex-col gap-2">
          <SettingsRow
            row={AGENT_MEMORIES.definitions.traycerMemories}
            status={status}
            control={control}
          />
          {serviceMode && issue?.kind !== "conflict" ? (
            <ConfigurationWriteFeedback issue={issue} />
          ) : null}
        </div>
      </SettingsGroup>
    </SettingsPanelShell>
  );
  const personalComputer = isPersonalMemoryComputer(props, personal);
  return personalComputer && props.hostId !== null ? (
    <PersonalMemoriesComputerStatus hostId={props.hostId}>
      {page}
    </PersonalMemoriesComputerStatus>
  ) : (
    page
  );
}

function memorySwitchState(props: AgentMemoriesPresentationProps): {
  readonly value: boolean | undefined;
  readonly disabled: boolean;
} {
  const hostPending =
    props.activeHostMode &&
    (props.supported === null || (props.supported && props.query.isPending));
  const unavailable = props.activeHostMode && props.supported === false;
  let value = props.cloudQuery.data?.enabled;
  if (props.activeHostMode)
    value = unavailable ? undefined : props.read?.enabled;
  return {
    value,
    disabled:
      hostPending ||
      props.cloudRead.pending ||
      unavailable ||
      props.servicePending ||
      props.hostWritePending ||
      (props.activeHostMode &&
        (props.query.isError || props.hostMutationPending)),
  };
}

function memoryStatus(props: AgentMemoriesPresentationProps): ReactNode {
  if (props.serviceMode && props.cloudRead.failed)
    return (
      <ConfigurationReadFailed
        page="memories"
        onRetry={props.cloudRead.retry}
      />
    );
  if (props.activeHostMode && props.supported === false)
    return "Update this host to change this setting.";
  if (props.activeHostMode && props.supported === true)
    return (
      <HostReadFailure scope="picked" error={props.query.error} form="line">
        {hostRowStatus({
          readFailed: props.query.isError,
          progress: props.progress,
        })}
      </HostReadFailure>
    );
  return SETTING_STATUS;
}

function isPersonalMemoryComputer(
  props: AgentMemoriesPresentationProps,
  personal: boolean,
): boolean {
  return (
    personal &&
    props.hostMode &&
    !props.hostMismatch &&
    props.read !== undefined &&
    props.read.environmentId === props.selectedEnvironmentId
  );
}

interface AgentMemoriesSwitchProps {
  readonly canEdit: boolean;
  readonly value: boolean | undefined;
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly onChange: (enabled: boolean) => void;
}

function AgentMemoriesSwitch(props: AgentMemoriesSwitchProps): ReactNode {
  const { canEdit, value, disabled, busy, onChange } = props;
  if (!canEdit && value !== undefined)
    return (
      <span className="text-ui-sm text-muted-foreground">
        {value ? "On" : "Off"}
      </span>
    );
  return (
    <div className="flex items-center gap-2">
      <Switch
        checked={value === true}
        disabled={!canEdit || disabled || value === undefined}
        aria-label={AGENT_MEMORIES.definitions.traycerMemories.label}
        onCheckedChange={onChange}
      />
      {busy ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
    </div>
  );
}
