import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useStore } from "zustand";
import { epicIndexCanExportSelectionRequestSchema } from "@traycer/protocol/host/epic/index-questions";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import { useHostQueryEntryHash } from "@/hooks/host/use-host-query";
import {
  inspectIndexExportEligibility,
  type IndexExportEligibility,
} from "@/lib/artifacts/index-export-eligibility";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import type { ArtifactIndexSelectionState } from "@/stores/epics/artifact-index/artifact-index-selection";
import type { ArtifactIndexTreeLayout } from "@/stores/epics/artifact-index/artifact-index-tree";
import type { EpicIndexSort } from "@traycer/protocol/host/epic/index-subscribe";
import {
  epicIndexConfirmationOf,
  useEpicIndexConfirmation,
  useEpicIndexQuestion,
} from "./use-epic-index-question";
import { useEpicSessionHostClient } from "./use-epic-session-host-client";

interface EligibilityInput {
  readonly session: ArtifactIndexSession;
  readonly selection: ArtifactIndexSelectionState;
  readonly layout: ArtifactIndexTreeLayout;
  readonly sort: EpicIndexSort;
  readonly enabled: boolean;
}

interface EligibilityBinding {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly session: ArtifactIndexSession;
  readonly userId: string | null;
  readonly hostId: string | null;
  readonly generation: number;
  readonly confirmation: string | null;
  readonly selectionKey: string;
  readonly local: string;
  readonly available: boolean;
}

function localKey(local: IndexExportEligibility): string {
  return local.kind === "unknown" ? local.evidence : local.kind;
}

function isServing(binding: EligibilityBinding): boolean {
  const { client, userId, hostId, generation, confirmation, session } = binding;
  return (
    client !== null &&
    userId !== null &&
    hostId !== null &&
    confirmation !== null &&
    currentViewerGeneration() === generation &&
    client.getRequestContextUserId() === userId &&
    client.getActiveHostId() === hostId &&
    epicIndexConfirmationOf(session) === confirmation
  );
}

function useServingHostId(
  client: HostClient<HostRpcRegistry> | null,
): string | null {
  const subscribe = useCallback(
    (notify: () => void) => client?.onChange(notify) ?? (() => undefined),
    [client],
  );
  const activeHost = useCallback(
    () => client?.getActiveHostId() ?? null,
    [client],
  );
  return useSyncExternalStore(subscribe, activeHost);
}

function sameBinding(
  left: EligibilityBinding,
  right: EligibilityBinding,
): boolean {
  return (
    left.client === right.client &&
    left.session === right.session &&
    left.userId === right.userId &&
    left.hostId === right.hostId &&
    left.generation === right.generation &&
    left.confirmation === right.confirmation &&
    left.selectionKey === right.selectionKey &&
    left.local === right.local &&
    left.available === right.available
  );
}

function usePass(binding: EligibilityBinding) {
  const id = useId();
  const [pass, setPass] = useState({ binding, revision: 0 });
  let current = pass;
  if (!sameBinding(pass.binding, binding)) {
    current = { binding, revision: pass.revision + 1 };
    setPass(current);
  }
  const active = useRef<typeof current | null>(null);
  useLayoutEffect(() => {
    active.current = current;
    return () => {
      active.current = null;
    };
  }, [current]);
  return {
    id: `${id}:${current.revision}`,
    isCurrent: () => active.current === current,
    renew: () => setPass({ binding, revision: current.revision + 1 }),
  };
}

/** A local proof short-circuits the bounded question. Unknown needs an exact answer. */
export function useIndexExportEligibility(input: EligibilityInput) {
  const { session, layout, selection, sort, enabled } = input;
  const state = useStore(session.store);
  const client = useEpicSessionHostClient();
  const userId = useRequestContextUserId(client);
  const hostId = useServingHostId(client);
  const generation = useSyncExternalStore(
    subscribeViewerGeneration,
    currentViewerGeneration,
  );
  const confirmation = useEpicIndexConfirmation(session);
  const local = inspectIndexExportEligibility({
    state,
    layout,
    selection,
    sort,
  });
  const localEvidence = localKey(local);
  const wire = selection.selection;
  const selectionKey = useMemo(() => JSON.stringify(wire), [wire]);
  const params = useMemo(
    () => ({ epicId: session.epicId, selection: wire }),
    [session, wire],
  );
  const available = useMemo(
    () =>
      enabled &&
      epicIndexCanExportSelectionRequestSchema.safeParse(params).success,
    [enabled, params],
  );
  const binding: EligibilityBinding = {
    client,
    session,
    userId,
    hostId,
    generation,
    confirmation,
    selectionKey,
    local: localEvidence,
    available,
  };
  const pass = usePass(binding);
  const isCurrent = (): boolean =>
    pass.isCurrent() &&
    isServing(binding) &&
    localKey(
      inspectIndexExportEligibility({
        state: session.store.getState(),
        layout,
        selection,
        sort,
      }),
    ) === localEvidence;
  const method = "epic.index.canExportSelection";
  const queryClient = useQueryClient();
  const hash = useHostQueryEntryHash<HostRpcRegistry, typeof method>({
    client,
    method,
    params,
    cacheKeyIdentity: [pass.id, confirmation],
  });
  const question = useEpicIndexQuestion({
    client,
    session,
    method,
    params,
    enabled: available && local.kind === "unknown" && isServing(binding),
    keepPreviousAnswer: false,
    passId: pass.id,
    passIsCurrent: isCurrent,
  });

  const positive =
    question.isEnabled &&
    question.isSuccess &&
    question.data.kind === "answer" &&
    question.data.eligible;
  const eligible =
    available &&
    isServing(binding) &&
    (local.kind === "eligible" || (local.kind === "unknown" && positive));

  return {
    passId: pass.id,
    eligible,
    renew: () => {
      if (
        available &&
        local.kind === "unknown" &&
        isCurrent() &&
        !positive &&
        !question.isFetching
      ) {
        pass.renew();
      }
    },
    confirm: async (): Promise<boolean> => {
      if (!eligible || !isCurrent()) return false;
      if (local.kind === "eligible") return true;
      const entry = queryClient.getQueryCache().get(hash);
      if (entry === undefined || !entry.isActive()) return false;
      const updates = entry.state.dataUpdateCount;
      const fresh = await question.refetch();
      return (
        isCurrent() &&
        queryClient.getQueryCache().get(hash) === entry &&
        entry.state.dataUpdateCount > updates &&
        fresh.isSuccess &&
        fresh.data.kind === "answer" &&
        fresh.data.eligible
      );
    },
  };
}
