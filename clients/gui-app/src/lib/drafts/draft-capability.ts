import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { MIN_HOST_VERSION_FOR_ORDINARY_DRAFT_POOL_EDIT } from "@traycer/protocol/host/drafts/index";
import { compareHostVersions } from "@traycer/protocol/host/version-order";

export function isDraftsCapabilityMissing(error: unknown): boolean {
  return error instanceof HostRpcError && error.code === "E_HOST_UNSUPPORTED";
}

export function canEditOrdinaryDraftThroughPool(
  version: string | null,
): boolean {
  if (version === null) return false;
  const relation = compareHostVersions(
    version,
    MIN_HOST_VERSION_FOR_ORDINARY_DRAFT_POOL_EDIT,
  );
  return relation.comparable && relation.ordering !== "less";
}

export function isDraftUpdateRequired(error: unknown): boolean {
  return error instanceof HostRpcError && error.code === "update-required";
}
