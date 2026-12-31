import { useEffect, useRef, useState } from "react";
import { observeProviderInvalidations } from "@/lib/query/provider-invalidation";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  matchQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { negotiatedVersionMeetsRequirement } from "@traycer-clients/shared/host-transport/host-messenger";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { providersListV1020 } from "@traycer/protocol/host/registry";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import {
  useHostMethodSchemaVersion,
  readHostMethodSchemaVersion,
} from "@/hooks/host/use-host-supports-method";
import type { GuiHarnessOption } from "@traycer/protocol/host/index";
import type { OpencodeLine } from "@traycer/protocol/common/opencode-line";
import { stagedChatAgentReadiness } from "@/lib/sandboxes/pending-sandbox-send";
import {
  useConfirmedSetupAccount,
  type PendingOpeningScope,
} from "@/hooks/providers/use-first-message-default-profile-id";
import { useProviderObservation } from "@/hooks/providers/use-providers-changed-host";
import {
  useSetupAfter,
  subscribeHostRegistration,
} from "@/hooks/sandboxes/use-sandbox-setup-held";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import {
  readStagedSandbox,
  stagedSurfaceVersion,
  useStagedSandboxStore,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import {
  pendingSendSurfaceKey,
  readPendingSandboxSend,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";

// A remount may resume the same Send. Never issue its read twice.
const asked = new WeakSet<PendingSandboxSend>();

const requirement = {
  method: providersListV1020.method,
  version: providersListV1020.schemaVersion,
};

interface SetupRead {
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox;
  readonly client: HostClient<HostRpcRegistry>;
  readonly hostId: string;
  readonly opening: PendingOpeningScope;
  readonly observation: AbortSignal;
}

interface Answer {
  readonly data: ProvidersListResponse;
  readonly updatedAt: number;
  readonly current: () => boolean;
  readonly read: SetupRead;
}

function accountChoice(send: PendingSandboxSend, hostId: string) {
  const memory = useComposerHarnessMemoryStore.getState();
  const { harnessId } = send.settings;
  return JSON.stringify({
    explicit: memory.lastExplicitProfileByHarness[harnessId],
    remembered: memory.resolveLastProfile(hostId, harnessId),
  });
}

function captureAttempt({ stage, send, hostId }: SetupRead) {
  const key = pendingSendSurfaceKey(send.id);
  const version = stagedSurfaceVersion(key);
  const choice = accountChoice(send, hostId);
  return () => {
    const live = readStagedSandbox(key);
    return (
      live?.sendTaken &&
      !live.failure &&
      (live.phase === "handoff" ||
        (live.phase === "creating" && live.step === "applying")) &&
      stagedSurfaceVersion(key) === version &&
      live.target === stage.target &&
      live.ownerId === stage.ownerId &&
      live.clientRequestId === stage.clientRequestId &&
      live.startedAt === stage.startedAt &&
      live.createdSandboxId === stage.createdSandboxId &&
      live.createdHostId === hostId &&
      live.wakeOperationId === stage.wakeOperationId &&
      readPendingSandboxSend(send.id) === send &&
      accountChoice(send, hostId) === choice
    );
  };
}

// Some mutations carry no host in their key. In that case a window-wide
// fallback is safer than guessing which computer a pending write targets.
function providerWrite(key: readonly unknown[] | undefined) {
  const method = key?.[0];
  return typeof method === "string" && method.startsWith("providers.");
}

function readDuringSetup(
  read: SetupRead,
  cache: QueryClient,
  publish: (answer: Answer | null) => void,
) {
  const { opening, hostId, client, send, observation } = read;
  const controller = new AbortController();
  const { signal } = controller;
  const attempt = captureAttempt(read);
  const current = () =>
    !signal.aborted &&
    !observation.aborted &&
    opening.current() &&
    !!attempt() &&
    client.getActiveHostId() === hostId &&
    client.getRequestContextUserId() === send.userId &&
    negotiatedVersionMeetsRequirement(
      readHostMethodSchemaVersion(hostId, requirement.method) ?? undefined,
      requirement,
    );
  const applying = () =>
    current() &&
    readStagedSandbox(pendingSendSurfaceKey(send.id))?.phase === "creating";
  let answered = false;
  function retire() {
    if (signal.aborted) return;
    controller.abort();
    for (const release of releases) release();
    if (answered) publish(null);
  }
  // Observe intermediate changes too. A retry can restore the same key, and
  // the host or account can change twice before React renders again.
  const check = () => {
    if (!(answered ? current() : applying())) retire();
  };
  const listScope = {
    queryKey: hostQueryKeys.methodScope(hostId, "providers.list"),
  };
  const harnessScope = {
    queryKey: hostQueryKeys.methodScope(hostId, "agent.gui.listHarnesses"),
  };
  // A second read requested after ours can settle first. Its success
  // supersedes ours even while the private request is still in flight.
  const laterReads = new WeakSet<object>();
  let dispatched = false;
  const releases = [
    useStagedSandboxStore.subscribe(check),
    usePendingSandboxSendStore.subscribe(check),
    useComposerHarnessMemoryStore.subscribe(check),
    useSetupAfter.subscribe(check),
    subscribeHostRegistration(hostId, retire),
    cache.getMutationCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        providerWrite(event.mutation.options.mutationKey)
      )
        retire();
    }),
    observeProviderInvalidations(cache, hostId, () => {
      if (dispatched) retire();
    }),
    cache.getQueryCache().subscribe((event) => {
      if (!dispatched || event.type !== "updated") return;
      const providers = matchQuery(listScope, event.query);
      if (!providers && !matchQuery(harnessScope, event.query)) return;
      if (providers && event.action.type === "fetch")
        laterReads.add(event.query);
      if (
        event.action.type === "invalidate" ||
        (event.action.type === "success" &&
          (event.action.manual ||
            (providers && (answered || laterReads.has(event.query)))))
      )
        retire();
    }),
    () => observation.removeEventListener("abort", retire),
  ];
  observation.addEventListener("abort", retire);
  async function run() {
    if (
      !applying() ||
      asked.has(send) ||
      cache.isMutating({
        predicate: (mutation) => providerWrite(mutation.options.mutationKey),
      }) > 0
    )
      return retire();
    asked.add(send);
    dispatched = true;
    const data = await client.requestWithOptions(
      "providers.list",
      { native: null, expectedEnvironmentId: opening.environmentId },
      {
        signal,
        dispatchSignal: guardHostDispatch(signal, applying),
        requiredHostMethodVersion: requirement,
        idempotencyKey: null,
        responseTimeoutMs: null,
      },
    );
    if (
      !applying() ||
      data.profileRecordsEnvironmentId !== opening.environmentId
    )
      return retire();
    const provider = providerCliIdForHarness(send.settings.harnessId);
    const row = data.providers.find((entry) => entry.providerId === provider);
    if (!row?.enabled || row.authPending || row.availabilityPending)
      return retire();
    answered = true;
    publish({ data, updatedAt: Date.now(), current, read });
  }
  // Let the stream's initial catch-up invalidate mounted queries first.
  const timer = window.setTimeout(() => {
    void run().catch(retire);
  }, 0);
  releases.push(() => window.clearTimeout(timer));
  return retire;
}

interface Input {
  readonly harnesses: readonly GuiHarnessOption[] | undefined;
  readonly catalogUpdatedAt: number;
  readonly opencodeLine: OpencodeLine | null;
  readonly active: boolean;
  readonly settingsReady: boolean;
  readonly hasAnswer: boolean;
  readonly failed: boolean;
  readonly stage: StagedSandbox | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly early: boolean;
  readonly opening: PendingOpeningScope | null;
  readonly send: PendingSandboxSend;
}

function liveChat(send: PendingSandboxSend) {
  return (
    send.request.kind === "chat" &&
    send.accountFollowsDefault === true &&
    send.epicConfirmed &&
    !send.ended &&
    !send.delivery &&
    !send.dispatch &&
    !send.stopRequested &&
    !send.returnRequested
  );
}

function usePrivateRead(input: Input): Answer | null {
  const { client, hostId, early, opening, send, stage } = input;
  const cache = useQueryClient();
  const version = useHostMethodSchemaVersion(hostId, requirement.method);
  const observation = useProviderObservation(hostId);
  const stop = useRef<(() => void) | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  useEffect(
    () => () => {
      stop.current?.();
      stop.current = null;
    },
    [],
  );
  useEffect(() => {
    if (
      stop.current ||
      !early ||
      !stage?.clientRequestId ||
      !client ||
      !hostId ||
      !opening ||
      !observation
    )
      return;
    if (!liveChat(send)) return;
    if (!negotiatedVersionMeetsRequirement(version ?? undefined, requirement))
      return;
    stop.current = readDuringSetup(
      { send, stage, client, hostId, opening, observation },
      cache,
      setAnswer,
    );
  }, [
    cache,
    client,
    hostId,
    early,
    opening,
    send,
    stage,
    version,
    observation,
  ]);
  return answer &&
    answer.read.send === send &&
    answer.read.client === client &&
    answer.read.opening.identity === opening?.identity &&
    answer.current()
    ? answer
    : null;
}

function readyAtHandoff(input: Input, answer: Answer | null) {
  if (
    !input.active ||
    !input.settingsReady ||
    input.hasAnswer ||
    input.failed ||
    !answer
  )
    return null;
  return stagedChatAgentReadiness(
    input.send.settings.harnessId,
    input.harnesses,
    answer.data.providers,
    input.opencodeLine,
  ).kind === "ready"
    ? answer
    : null;
}

export function useSetupProviders(input: Input) {
  const { send, opening } = input;
  const candidate = readyAtHandoff(input, usePrivateRead(input));
  const account = useConfirmedSetupAccount({
    requestId: send.id,
    active: candidate !== null,
    hostId: input.hostId,
    harnessId: send.settings.harnessId,
    profileId: send.settings.profileId,
    accountFollowsDefault: send.accountFollowsDefault === true,
    harnesses: input.harnesses,
    catalogUpdatedAt: input.catalogUpdatedAt,
    providers: candidate?.data,
    providerUpdatedAt: candidate?.updatedAt ?? 0,
  });
  if (!account || !candidate || !opening) return { account: null, opening };
  // A superseded answer must also withdraw a preparation still reading files.
  // Its distinct identity lets the ordinary answer retry after those files settle.
  return {
    current: candidate.current,
    account,
    providerRows: candidate.data.providers,
    opening: {
      ...opening,
      identity: opening.identity + ":setup-providers",
      current: () => opening.current() && candidate.current(),
    },
  };
}
