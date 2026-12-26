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
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/** How long an answer decides whether sharing is offered before it is asked again. */
const ARTIFACT_SHARE_OFFER_STALE_MS = 5 * 60_000;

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

/** Whether the task's host can answer for and change an artifact's sharing. */
function useArtifactShareSupported(): boolean {
  const hostId = useEpicSessionHostId();
  const reads = useHostSupportsMethod(hostId, "epic.getArtifactShare");
  const writes = useHostSupportsMethod(hostId, "epic.updateArtifactShare");
  return reads && writes;
}

/**
 * How one artifact is shared outside its task, asked of the host that serves
 * the task. The answer is the account's own, so only a confirmed sign-in asks.
 */
export function useEpicArtifactShareQuery(input: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly enabled: boolean;
  readonly staleTime: number;
}): SingleHostQueryResult<GetArtifactShareResponse> {
  const client = useEpicSessionHostClient();
  const viewerUserId = useCloudChatViewerId();
  const supported = useArtifactShareSupported();
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  return useHostQuery({
    ...artifactShareQueryScope(input.epicId, input.artifactId, viewerUserId),
    client,
    preflight: cloudVerdictPreflight("epic.getArtifactShare"),
    options: {
      enabled: input.enabled && supported && cloudAuthorized,
      staleTime: input.staleTime,
    },
  });
}

/**
 * Whether the person is offered sharing for an artifact: `null` until the
 * first answer. `ask` sends the question; without it only an answer already
 * held counts. A read that failed for a passing reason still offers it, and
 * opening it says what went wrong.
 */
export function useArtifactShareOffer(input: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly ask: boolean;
}): boolean | null {
  const supported = useArtifactShareSupported();
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const { data, error } = useEpicArtifactShareQuery({
    epicId: input.epicId,
    artifactId: input.artifactId,
    enabled: input.ask,
    staleTime: ARTIFACT_SHARE_OFFER_STALE_MS,
  });
  if (!supported || !cloudAuthorized || lastingHostRefusal(error) !== null)
    return false;
  if (data !== undefined) return data.audience !== "none";
  return error === null ? null : true;
}
