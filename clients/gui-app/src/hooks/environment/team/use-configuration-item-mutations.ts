import { useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentConfigurationItemWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  ITEM_READS,
  refreshReadsAfterItemWrite,
} from "@/hooks/environment/revision-rereads";
import { useEnvironmentCloudMutation } from "@/hooks/environment/use-environment-cloud";
import {
  knownRevision,
  noteItemDeleted,
  noteItemSaved,
} from "@/lib/environment/revision-reads";
import { environmentMutationKeys } from "@/lib/query-keys";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";

/** Every save addresses the row revision the editor read, including creates. */
export function useConfigurationItemMutations() {
  return useScopedConfigurationItemMutations(
    environmentMutationKeys.configurationItemsPut(),
  );
}

export function useScopedConfigurationItemMutations(
  putKey: readonly unknown[],
) {
  return useItemMutations("Couldn't save these settings.", putKey);
}

/** The same writes, for a page that says itself how a save went: no toast. */
export function useConfigurationItemWrites() {
  return useItemMutations(
    null,
    environmentMutationKeys.configurationItemsPut(),
  );
}

function useItemMutations(
  putErrorMessage: string | null,
  putKey: readonly unknown[],
) {
  const queries = useQueryClient();
  // Every page projection of this configuration, on every scope that read it,
  // and no other configuration. A conflict rereads the current value just as a
  // successful save does; a `forbidden` answer rereads the reader's role.
  // The override summary names the environment row each override sits over
  // (`effectiveEnvOs`), so a per-OS row added or removed rereads it too.
  const reread = (
    environmentId: string,
    answer: EnvironmentConfigurationItemWriteResponse,
  ): void => {
    void refreshReadsAfterItemWrite(
      queries,
      environmentId,
      answer.outcome === "saved",
      ITEM_READS,
    );
    void queries.invalidateQueries({
      queryKey: hostOverrideQueryKeys.summaries(environmentId),
    });
  };
  // An unmount's write is armed with the sign-in its text was typed on; the next put or delete takes it.
  const origin = useRef<EnvironmentCloud | null>(null);
  const takeOrigin = (): EnvironmentCloud | null => {
    const armed = origin.current;
    origin.current = null;
    return armed;
  };
  const put = useEnvironmentCloudMutation({
    method: "environment.configuration.items.put",
    mutationKey: putKey,
    errorMessage: putErrorMessage,
    invalidateMethods: [],
    onSuccess: (result, request) => {
      noteItemSaved(queries, request, result.movedTo);
      reread(request.environmentId, result);
    },
    takeOrigin,
  });
  const remove = useEnvironmentCloudMutation({
    method: "environment.configuration.items.delete",
    mutationKey: environmentMutationKeys.configurationItemsDelete(),
    errorMessage: "Couldn't remove these settings.",
    invalidateMethods: [],
    captureContext: (request) => knownRevision(queries, request.environmentId),
    onSuccess: (result, request, _hostId, knownWhenSent) => {
      if (result.outcome === "saved")
        noteItemDeleted(queries, request, knownWhenSent);
      reread(request.environmentId, result);
    },
    takeOrigin,
  });
  const armOrigin = (cloud: EnvironmentCloud | null): void => {
    origin.current = cloud;
  };
  return { put, remove, armOrigin };
}
