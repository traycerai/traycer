import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { VoiceSelectionCapability } from "@traycer-clients/shared/host-client/voice-sessions";
import type { AuthService } from "@/lib/auth/auth-service";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useHostBinding } from "@/lib/host";
import { voiceQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Whether this deployment offers voice, and the voices a call may ask for
 * there; `voiceSelection` is `null` where calls can name no voice.
 */
export interface VoiceAvailability {
  readonly available: boolean;
  readonly voiceSelection: VoiceSelectionCapability | null;
}

const FIRST_REASK_MS = 5_000;
const LONGEST_REASK_MS = 5 * 60_000;

/**
 * The server refused who is asking. Asking again changes nothing until the
 * sign-in does, and that asks again by itself (`signInReadMeta`).
 */
class VoiceSignInRefusedError extends Error {}

/** How long to wait after `failures` reads that got no answer. */
function reaskDelay(failures: number): number {
  return Math.min(
    FIRST_REASK_MS * 2 ** Math.max(0, failures - 1),
    LONGEST_REASK_MS,
  );
}

function voiceAvailabilityQueryOptions(
  auth: AuthService | null,
  hostId: string | null,
  userId: string | null,
  enabled: boolean,
) {
  if (auth === null) {
    return queryOptions<VoiceAvailability>({
      queryKey: voiceQueryKeys.availabilityMissing(),
      queryFn: () => Promise.reject(new Error("Sign in to use voice.")),
      enabled: false,
    });
  }
  return queryOptions<VoiceAvailability>({
    queryKey: voiceQueryKeys.availability(hostId, userId),
    meta: signInReadMeta(userId, null),
    queryFn: async () => {
      const result = await auth.getVoiceAvailability();
      if (result.kind === "ok") {
        return {
          available: result.available,
          voiceSelection: result.voiceSelection,
        };
      }
      if (result.kind === "unauthorized")
        throw new VoiceSignInRefusedError("Sign in to use voice.");
      throw new Error("Voice could not be checked.");
    },
    enabled,
    // Whether a deployment offers voice changes with a deploy, not with a
    // person's actions: one answer lasts the window, "no" included, and is
    // read again only when a mint says otherwise (the controller invalidates
    // it then). A read that failed is no answer: it is asked again, less and
    // less often, or Call would stay hidden until the app restarts.
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: ({ state }) =>
      state.status === "error" &&
      !(state.error instanceof VoiceSignInRefusedError)
        ? reaskDelay(state.errorUpdateCount)
        : false,
    // The interval is the retry: the app's own would ask twice every time.
    retry: false,
    refetchOnWindowFocus: false,
  });
}

/**
 * `GET /api/voice/availability`: whether this deployment offers voice, and
 * which voices a call may ask for. Read before Call is drawn, so a person on
 * a server without a voice key never opens a microphone to learn so. `data`
 * is the answer; Call stays hidden until a read gets one, and the dormant mint
 * stays the fallback.
 */
export function useVoiceAvailabilityQuery(
  enabled: boolean,
): UseQueryResult<VoiceAvailability> {
  const binding = useHostBinding();
  const auth = binding === null ? null : binding.auth;
  const hostId = binding === null ? null : binding.hostId;
  const signedIn = useAuthStore((s) => s.status === "signed-in");
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  return useQuery(
    voiceAvailabilityQueryOptions(auth, hostId, userId, signedIn && enabled),
  );
}
