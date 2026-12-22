import { useCallback, useMemo } from "react";
import { z } from "zod";
import type { FallbackPolicy } from "@traycer/protocol/host/fallback-policy";
import {
  HostRequestAbortedError,
  HostRpcError,
  HostTransportFailureError,
  mayHaveReachedHost,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { reportedSaveFailure } from "@/lib/environment/settings-save-follow";
import { useBoundedRead } from "@/hooks/environment/team/use-bounded-read";
import { useConfigurationModelRoutingQuery } from "@/hooks/environment/team/use-model-routing-query";
import { useConfigurationItemMutations } from "@/hooks/environment/team/use-configuration-item-mutations";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { useFallbackPolicyQuery } from "@/hooks/providers/use-fallback-policy-query";
import { useFallbackPolicySetMutation } from "@/hooks/providers/use-fallback-policy-set-mutation";
import {
  useCanEditConfiguration,
  useConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { seededRoutingPolicy } from "./routing-draft";
import type {
  RoutingSaved,
  RoutingWrite,
  RoutingWriteResult,
} from "./routing-save-queue";

export type RoutingStoreRead =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly retry: () => void }
  | { readonly kind: "ready"; readonly saved: RoutingSaved };

/**
 * Where the page's policy is saved: an environment's item, or a computer's own
 * policy. The page reads and writes through this alone.
 */
export interface RoutingStore {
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

/** An environment's `fallback_policy` item; `revision: null` shows and first saves the default tiers. */
export function useEnvironmentRoutingPolicy(): RoutingStore {
  const source = useConfigurationSource();
  const environmentId = source.kind === "pool" ? source.environmentId : null;
  const canEdit = useCanEditConfiguration();
  const query = useConfigurationModelRoutingQuery();
  const bounded = useBoundedRead(query);
  const { put, armOrigin } = useConfigurationItemMutations();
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
          return reportedSaveFailure(error, SAVE_FAILED) === null
            ? { kind: "abandoned" }
            : { kind: "failed", message: SAVE_FAILED };
        }
      };
    },
    [armOrigin, cloudSource, environmentId, send],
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
  return {
    read: storeRead(saved, bounded.failed, bounded.retry),
    canEdit,
    prepareWrite,
    reread,
  };
}

/** The scoped computer's own policy, which it seeds with the default tiers itself. */
export function useComputerRoutingPolicy(): RoutingStore {
  const query = useFallbackPolicyQuery();
  const setPolicy = useFallbackPolicySetMutation().mutateAsync;
  const data = query.data;
  const saved = useMemo<RoutingSaved | null>(
    () => (data === undefined ? null : { policy: data.policy, revision: null }),
    [data],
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
  const refetch = query.refetch;
  const reread = useCallback(async (): Promise<RoutingSaved | null> => {
    const result = await refetch();
    return result.isSuccess
      ? { policy: result.data.policy, revision: null }
      : null;
  }, [refetch]);
  return {
    read: storeRead(saved, query.isError, () => {
      void refetch();
    }),
    canEdit: data?.source !== "team",
    prepareWrite,
    reread,
  };
}

function storeRead(
  saved: RoutingSaved | null,
  failed: boolean,
  retry: () => void,
): RoutingStoreRead {
  if (saved !== null) return { kind: "ready", saved };
  return failed ? { kind: "failed", retry } : { kind: "loading" };
}

function computerSaveFailure(
  error: unknown,
  sent: FallbackPolicy,
): RoutingWriteResult {
  if (!(error instanceof HostRpcError))
    return { kind: "failed", message: SAVE_FAILED };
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
