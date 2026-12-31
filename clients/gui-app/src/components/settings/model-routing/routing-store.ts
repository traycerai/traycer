import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import type {
  FallbackPolicy,
  ProvidersFallbackPolicyGetResponse,
} from "@traycer/protocol/host/fallback-policy";
import {
  HostRequestAbortedError,
  HostRpcError,
  HostTransportFailureError,
  mayHaveReachedHost,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { wasRequestNotSent } from "@traycer/protocol/host-transport/remote/rpc-types";
import { reportedSaveFailure } from "@/lib/environment/settings-save-follow";
import { useBoundedRead } from "@/hooks/environment/team/use-bounded-read";
import {
  configurationModelRoutingKey,
  useConfigurationModelRoutingQuery,
} from "@/hooks/environment/team/use-model-routing-query";
import { useConfigurationItemWrites } from "@/hooks/environment/team/use-configuration-item-mutations";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useFallbackPolicyQuery } from "@/hooks/providers/use-fallback-policy-query";
import {
  UnconfirmedRoutingSave,
  useFallbackPolicySetMutation,
} from "@/hooks/providers/use-fallback-policy-set-mutation";
import {
  useCanEditConfiguration,
  useConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { useConfigurationKey } from "@/components/settings/environment/use-configuration-key";
import { samePolicy, seededRoutingPolicy } from "./routing-draft";
import type {
  RoutingSaved,
  RoutingWrite,
  RoutingWriteResult,
} from "./routing-save-queue";

export type RoutingStoreRead =
  | { readonly kind: "loading" }
  | {
      readonly kind: "failed";
      readonly keepDraft: boolean;
      readonly retry: () => void;
    }
  | {
      readonly kind: "ready";
      readonly saved: RoutingSaved;
      /** When this read was answered. */
      readonly readAt: number;
    };

/**
 * Where the page's policy is saved: an environment's item, or a computer's own
 * policy. The page reads and writes through this alone.
 */
export interface RoutingStore {
  /** Names the person and the configuration written to. */
  readonly key: string;
  readonly read: RoutingStoreRead;
  readonly canEdit: boolean;
  /** One write of `policy`, made now so it keeps what the person was signed in as. */
  readonly prepareWrite: (policy: FallbackPolicy) => RoutingWrite;
  /**
   * Reads what is saved again, to settle a write whose answer was lost.
   * Answers `null` when that read fails too.
   */
  readonly reread: () => Promise<RoutingSaved | null>;
}

const SAVE_FAILED = "Couldn't save this change.";

function useStoreKey(): string {
  const configurationKey = useConfigurationKey();
  return `${useCloudChatViewerId()}:${configurationKey}`;
}

/** An environment's `fallback_policy` item; `revision: null` shows and first saves the default tiers. */
export function useEnvironmentRoutingPolicy(): RoutingStore {
  const source = useConfigurationSource();
  const environmentId = source.kind === "pool" ? source.environmentId : null;
  const canEdit = useCanEditConfiguration();
  const query = useConfigurationModelRoutingQuery();
  const bounded = useBoundedRead(query);
  const key = useStoreKey();
  const viewerId = useCloudChatViewerId();
  const queries = useQueryClient();
  const { put, armOrigin } = useConfigurationItemWrites();
  const cloudSource = useEnvironmentCloud();
  const data = query.data;
  const saved = useMemo<RoutingSaved | null>(
    () =>
      data === undefined
        ? null
        : {
            policy:
              data.revision === null ? seededRoutingPolicy() : data.policy,
            revision: data.revision,
          },
    [data],
  );
  const refetch = query.refetch;
  const reread = useCallback(async (): Promise<RoutingSaved | null> => {
    const result = await refetch();
    if (!result.isSuccess) return null;
    return {
      policy:
        result.data.revision === null
          ? seededRoutingPolicy()
          : result.data.policy,
      revision: result.data.revision,
    };
  }, [refetch]);
  const send = put.mutateAsync;
  const prepareWrite = useCallback(
    (policy: FallbackPolicy): RoutingWrite => {
      const typedOn = cloudSource === null ? null : cloudSource();
      return async (revision) => {
        if (environmentId === null) return { kind: "abandoned" };
        if (typedOn !== null && !typedOn.onOriginSignIn())
          return { kind: "abandoned" };
        armOrigin(typedOn);
        try {
          const result = await send({
            environmentId,
            kind: "fallback_policy",
            key: "fallback",
            os: null,
            value: { document: z.json().parse(policy) },
            revision,
            from: null,
          });
          switch (result.outcome) {
            case "saved":
              // With the page closed, saving does not start its read again, and
              // one begun before this save would answer with the old values.
              void queries.cancelQueries({
                queryKey: configurationModelRoutingKey(environmentId, viewerId),
                exact: true,
                type: "inactive",
              });
              return {
                kind: "saved",
                saved: { policy, revision: result.revision ?? revision },
              };
            case "conflict":
              return {
                kind: "conflict",
                changedBy: result.current?.changedBy ?? null,
              };
            case "forbidden":
              return {
                kind: "failed",
                message: "You no longer have access to change these settings.",
              };
          }
        } catch (error) {
          if (reportedSaveFailure(error, SAVE_FAILED) === null)
            return { kind: "abandoned" };
          if (!mayHaveBeenSaved(error))
            return { kind: "failed", message: SAVE_FAILED };
          // Read back here too: a write waiting behind this one needs the
          // revision this one left.
          const now = await reread();
          return now !== null && samePolicy(now.policy, policy)
            ? { kind: "saved", saved: now }
            : {
                kind: "unknown",
                message: "Couldn't confirm this change was saved.",
                sent: policy,
              };
        }
      };
    },
    [armOrigin, cloudSource, environmentId, queries, reread, send, viewerId],
  );
  return {
    key,
    read: storeRead(saved, query.dataUpdatedAt, bounded.failed, bounded.retry),
    canEdit,
    prepareWrite,
    reread,
  };
}

/** The scoped computer's own policy, which it seeds with the default tiers itself. */
export function useComputerRoutingPolicy(): RoutingStore {
  const key = useStoreKey();
  const queries = useQueryClient();
  const query = useFallbackPolicyQuery();
  const setPolicy = useFallbackPolicySetMutation(query.entryHash).mutateAsync;
  const data = query.data;
  const unreadable = data?.source === "own" && data.storedPolicyUnreadable;
  const saved = useMemo<RoutingSaved | null>(
    () =>
      data === undefined || unreadable
        ? null
        : { policy: data.policy, revision: null },
    [data, unreadable],
  );
  const prepareWrite = useCallback(
    (policy: FallbackPolicy): RoutingWrite =>
      async (): Promise<RoutingWriteResult> => {
        try {
          const response = await setPolicy({ policy });
          return {
            kind: "saved",
            saved: { policy: response.policy, revision: null },
          };
        } catch (error) {
          const reported = reportedSaveFailure(error, SAVE_FAILED);
          return reported === null
            ? { kind: "abandoned" }
            : computerSaveFailure(reported, policy);
        }
      },
    [setPolicy],
  );
  const { refetch, entryHash } = query;
  const reread = useCallback(async (): Promise<RoutingSaved | null> => {
    // A forwarded save may already have returned a warning before the
    // observer renders it. Wait for Retry instead of issuing another GET.
    const entry = queries
      .getQueryCache()
      .get<ProvidersFallbackPolicyGetResponse>(entryHash);
    if (
      entry === undefined ||
      entry.state.data?.source !== "own" ||
      entry.state.data.storedPolicyUnreadable
    )
      return null;
    const before = entry.state.dataUpdateCount;
    const result = await refetch({ throwOnError: true }).catch(() => null);
    // A cancelled refetch can resolve with the cached pre-write values.
    if (
      entry.state.dataUpdateCount === before ||
      queries.getQueryCache().get(entryHash) !== entry
    )
      return null;
    if (
      !result?.isSuccess ||
      result.data.source !== "own" ||
      result.data.storedPolicyUnreadable
    )
      return null;
    return { policy: result.data.policy, revision: null };
  }, [entryHash, queries, refetch]);
  return {
    key: data?.source === "team" ? `team:${key}` : key,
    read: unreadable
      ? {
          kind: "failed",
          keepDraft: true,
          retry: () => {
            void refetch({ cancelRefetch: false });
          },
        }
      : storeRead(saved, query.dataUpdatedAt, query.isError, () => {
          void refetch();
        }),
    canEdit: data?.source === "own" && !unreadable,
    prepareWrite,
    reread,
  };
}

function storeRead(
  saved: RoutingSaved | null,
  readAt: number,
  failed: boolean,
  retry: () => void,
): RoutingStoreRead {
  if (saved !== null) return { kind: "ready", saved, readAt };
  return failed
    ? { kind: "failed", keepDraft: false, retry }
    : { kind: "loading" };
}

/** A refusal the service gave is an answer; any other failure may have saved. */
function mayHaveBeenSaved(error: unknown): boolean {
  if (!(error instanceof HostRpcError)) return false;
  if (mayHaveReachedHost(error)) return true;
  return error.code === "RPC_ERROR" && !wasRequestNotSent(error);
}

function computerSaveFailure(
  error: unknown,
  sent: FallbackPolicy,
): RoutingWriteResult {
  if (!(error instanceof HostRpcError))
    return { kind: "failed", message: SAVE_FAILED };
  if (error instanceof UnconfirmedRoutingSave)
    return { kind: "unknown", message: error.message, sent };
  if (error instanceof HostRequestAbortedError || mayHaveReachedHost(error))
    return {
      kind: "unknown",
      message: "Lost contact with this computer before it answered.",
      sent,
    };
  if (
    error instanceof RetryableTransportError ||
    (error instanceof HostTransportFailureError && error.fatalDetails === null)
  )
    return {
      kind: "failed",
      message: "Couldn't reach this computer, so nothing was saved.",
    };
  return { kind: "failed", message: `Couldn't save: ${error.message}` };
}
