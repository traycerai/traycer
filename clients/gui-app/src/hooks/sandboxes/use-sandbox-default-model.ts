import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { CancelledError } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import { pickDefaultModel } from "@traycer/protocol/host/agent/gui/model-slug-resolution";
import type { ModelOption } from "@/components/home/data/landing-options";
import { useChatOpencodeLine } from "@/hooks/harnesses/chat-opencode-line-context";
import { useGuiHarnessModelsQueryForClient } from "@/hooks/harnesses/use-gui-harness-catalog";
import type { HostRpcRegistry } from "@/lib/host";

export interface SandboxDefaultModel {
  readonly model: string | null;
  readonly unavailable: boolean;
  readonly refetch: () => Promise<void> | null;
  readonly readIdentity: string;
}

interface ModelCatalogQuery {
  readonly entryHash: string;
  readonly data: { readonly models: ReadonlyArray<ModelOption> } | undefined;
  readonly isError: boolean;
  readonly isFetching: boolean;
  readonly refetch: (options: {
    readonly cancelRefetch: boolean;
    readonly throwOnError: boolean;
  }) => Promise<Pick<ModelCatalogQuery, "data">>;
}

function catalogAnswered(query: ModelCatalogQuery): boolean {
  return !query.isFetching && (query.data !== undefined || query.isError);
}

function catalogDefaultModel(query: ModelCatalogQuery): string | null {
  return pickDefaultModel(query.data?.models ?? [])?.slug ?? null;
}

function useSandboxModelCatalogs(
  client: HostClient<HostRpcRegistry> | null,
  harnessId: GuiHarnessId,
  profileId: string | null,
  automatic: boolean,
): {
  readonly preferred: ModelCatalogQuery;
  readonly preferredModel: string | null;
  readonly fallback: ModelCatalogQuery | null;
  readonly automaticFallback: boolean;
} {
  const active = client !== null;
  const preferred = useGuiHarnessModelsQueryForClient(client, harnessId, null, {
    profileId,
    enabled: active && automatic,
    subscribed: active,
  });
  const preferredModel = catalogDefaultModel(preferred);
  const fallbackClient = profileId === null ? null : client;
  const automaticFallback =
    automatic &&
    fallbackClient !== null &&
    preferredModel === null &&
    catalogAnswered(preferred);
  const fallback = useGuiHarnessModelsQueryForClient(
    fallbackClient,
    harnessId,
    null,
    {
      profileId: null,
      enabled: automaticFallback,
      subscribed: fallbackClient !== null,
    },
  );
  return {
    preferred,
    preferredModel,
    fallback: fallbackClient === null ? null : fallback,
    automaticFallback,
  };
}

function useSandboxModelRefetch(
  identity: string,
  active: boolean,
  refetchAccount: ModelCatalogQuery["refetch"],
  refetchHarness: ModelCatalogQuery["refetch"] | null,
): Pick<SandboxDefaultModel, "refetch"> & { readonly completed: boolean } {
  const [completed, setCompleted] = useState<string | null>(null);
  const reading = useRef<{
    readonly identity: string;
    readonly promise: Promise<void>;
  } | null>(null);
  useLayoutEffect(
    () => () => {
      if (reading.current?.identity === identity) reading.current = null;
    },
    [identity],
  );
  const refetch = useCallback((): Promise<void> | null => {
    if (!active) return null;
    if (reading.current?.identity === identity) return reading.current.promise;
    setCompleted(null);
    const finish = (): void => {
      if (reading.current !== request) return;
      reading.current = null;
      setCompleted(identity);
    };
    const read = async (): Promise<void> => {
      // A provider change cancels a first catalog read this joined and
      // replaces it with a read sent after the change: that read, not the
      // harness-wide catalog, answers for the account. Only a cancel made from
      // outside the read is asked again: the silent ones a read raises itself
      // (a host below the minimum, the request coordinator) recur on every
      // read.
      const readAccount = (): Promise<Pick<ModelCatalogQuery, "data"> | null> =>
        refetchAccount({ cancelRefetch: false, throwOnError: true }).catch(
          (error: unknown) =>
            error instanceof CancelledError &&
            error.silent !== true &&
            reading.current === request
              ? readAccount()
              : null,
        );
      const answer = await readAccount();
      if (reading.current !== request) return;
      if (refetchHarness !== null && !answer?.data?.models.length) {
        await refetchHarness({ cancelRefetch: false, throwOnError: false });
      }
    };
    const request = { identity, promise: read().then(finish, finish) };
    reading.current = request;
    return request.promise;
  }, [active, identity, refetchAccount, refetchHarness]);
  return { refetch, completed: completed === identity };
}

/** Read a default model without changing the account carried by the send. */
export function useSandboxDefaultModel(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly requestId: string | null;
  readonly harnessId: GuiHarnessId;
  readonly profileId: string | null;
  /** The pending delivery reducer starts its own reads. */
  readonly automatic: boolean;
}): SandboxDefaultModel {
  const { client, hostId, requestId, harnessId, profileId } = input;
  const opencodeLine = useChatOpencodeLine();
  const active = client !== null;
  const { preferred, preferredModel, fallback, automaticFallback } =
    useSandboxModelCatalogs(client, harnessId, profileId, input.automatic);
  const identity = JSON.stringify([
    requestId,
    hostId,
    harnessId,
    profileId,
    opencodeLine,
    active,
    active ? preferred.entryHash : null,
    fallback?.entryHash ?? null,
  ]);
  const { refetch, completed } = useSandboxModelRefetch(
    identity,
    active,
    preferred.refetch,
    fallback?.refetch ?? null,
  );
  const useFallback = fallback !== null && (automaticFallback || completed);
  const resolved = useFallback ? fallback : preferred;
  const model = active
    ? (preferredModel ?? catalogDefaultModel(resolved))
    : null;
  return {
    model,
    refetch,
    readIdentity: identity,
    unavailable:
      active &&
      (input.automatic || completed) &&
      model === null &&
      catalogAnswered(resolved),
  };
}
