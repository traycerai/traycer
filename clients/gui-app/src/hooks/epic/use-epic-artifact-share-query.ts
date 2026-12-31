import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { GetArtifactShareResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import {
  hostQueryEntryKey,
  useHostQuery,
  type SingleHostQueryResult,
} from "@/hooks/host/use-host-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { readAppServingDecision } from "@/lib/host/app-serving-decision";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { lastingHostRefusal } from "@/lib/host/lasting-host-refusal";
import {
  ARTIFACT_SHARE_REFUSALS,
  artifactShareReadFailure,
} from "@/lib/artifacts/artifact-share-copy";
import { isArtifactSharingDogfooded } from "@/lib/artifacts/artifact-sharing-dogfood";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * How old an answer can be and still decide, unasked, whether sharing is
 * offered. An older one still decides, and is asked again when a row menu or
 * an artifact's tile opens and when a hidden window is shown again.
 */
const ARTIFACT_SHARE_OFFER_STALE_MS = 60_000;

function artifactShareQueryScope(
  epicId: string,
  artifactId: string,
  viewerUserId: string,
) {
  return {
    method: "epic.getArtifactShare",
    params: { epicId, artifactId },
    cacheKeyIdentity: [viewerUserId],
  } as const;
}

export function artifactShareQueryKey(input: {
  readonly hostId: string;
  readonly epicId: string;
  readonly artifactId: string;
  readonly viewerUserId: string;
}): readonly unknown[] {
  const { hostId, epicId, artifactId, viewerUserId } = input;
  return hostQueryEntryKey<HostRpcRegistry, "epic.getArtifactShare">({
    hostId,
    effectiveHostId: hostId,
    ...artifactShareQueryScope(epicId, artifactId, viewerUserId),
    serving: readAppServingDecision(),
  });
}

export type ArtifactShareAccess = "open" | "signed-out" | "unsupported";

/**
 * Whether sharing can be asked about at all: this install offers it, the
 * sign-in is confirmed, since the answer is the account's own, and the task's
 * host can both answer for an artifact's sharing and change it.
 */
export function useArtifactShareAccess(): ArtifactShareAccess {
  const hostId = useEpicSessionHostId();
  const reads = useHostSupportsMethod(hostId, "epic.getArtifactShare");
  const writes = useHostSupportsMethod(hostId, "epic.updateArtifactShare");
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  if (!isArtifactSharingDogfooded()) return "unsupported";
  if (!cloudAuthorized) return "signed-out";
  return reads && writes ? "open" : "unsupported";
}

/**
 * How one artifact is shared outside its task, asked of the host that serves
 * the task. An answer older than `staleTime` is asked again when a hidden
 * window is shown again.
 */
export function useEpicArtifactShareQuery(input: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly enabled: boolean;
  readonly staleTime: number;
}): SingleHostQueryResult<GetArtifactShareResponse> {
  const client = useEpicSessionHostClient();
  const viewerUserId = useCloudChatViewerId();
  const access = useArtifactShareAccess();
  return useHostQuery({
    ...artifactShareQueryScope(input.epicId, input.artifactId, viewerUserId),
    client,
    preflight: cloudVerdictPreflight("epic.getArtifactShare"),
    options: {
      enabled: input.enabled && access === "open",
      staleTime: input.staleTime,
      refetchOnWindowFocus: true,
    },
  });
}

export interface ArtifactShareOffer {
  /** `null` while no answer says either way. */
  readonly offered: boolean | null;
  /** Why it is not offered, where that can be told. */
  readonly reason: string | null;
}

const NOT_OFFERED: ArtifactShareOffer = { offered: false, reason: null };

/**
 * Whether the person is offered sharing for an artifact: only on an answer
 * that names who it can be shared with. `ask` sends the question; without it
 * only an answer already held counts.
 */
export function useArtifactShareOffer(input: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly ask: boolean;
}): ArtifactShareOffer {
  const access = useArtifactShareAccess();
  const { data, error } = useEpicArtifactShareQuery({
    epicId: input.epicId,
    artifactId: input.artifactId,
    enabled: input.ask,
    staleTime: ARTIFACT_SHARE_OFFER_STALE_MS,
  });
  if (access !== "open") return NOT_OFFERED;
  if (error !== null && lastingHostRefusal(error) !== null)
    return { offered: false, reason: artifactShareReadFailure(error) };
  if (data !== undefined)
    return data.audience === "none"
      ? { offered: false, reason: ARTIFACT_SHARE_REFUSALS[data.reason] }
      : { offered: true, reason: null };
  return {
    offered: null,
    reason: error === null ? null : artifactShareReadFailure(error),
  };
}
