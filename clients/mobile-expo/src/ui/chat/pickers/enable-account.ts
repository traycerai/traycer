import {
  TUI_HARNESS_ID_TO_PROVIDER_ID,
  type ProviderId,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { profileUsesRecord } from "@/components/providers/provider-profile-model";
import { PROVIDER_INVALIDATIONS } from "@/hooks/providers/invalidations";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { authService } from "../../auth/session";
import { call, type Remote } from "./catalog";

const FAILED = "Couldn’t update profile availability.";
const REFUSED = {
  forbidden: "You don’t have permission to do that.",
  conflict: "This profile changed. Try again.",
  failed: FAILED,
};

/**
 * Turns an account on: a shared one for its whole environment, any other on
 * this computer. Resolves to what the person must know, or null.
 */
export async function enableAccount(
  remote: Remote,
  account: {
    readonly providerId: ProviderId;
    readonly profile: ProviderProfile;
    readonly environmentId: string | undefined;
  },
): Promise<{
  readonly tone: "error" | undefined;
  readonly message: string;
} | null> {
  const { providerId, profile, environmentId } = account;
  const ask = { signal: remote.signal, timeout: undefined, needs: null };
  const readAgain = () =>
    Promise.all(
      PROVIDER_INVALIDATIONS.map((method) =>
        queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(remote.hostId, method),
        }),
      ),
    );
  try {
    if (!profileUsesRecord(profile)) {
      await call(
        remote,
        "providers.setProfileEnabled",
        { providerId, profileId: profile.profileId, enabled: true },
        ask,
      );
      await readAgain();
      return null;
    }
    if (environmentId === undefined)
      return {
        tone: "error",
        message: "Update Traycer on this computer to enable this profile.",
      };
    const harnessId =
      Object.entries(TUI_HARNESS_ID_TO_PROVIDER_ID).find(
        ([, id]) => id === providerId,
      )?.[0] ?? providerId;
    const saved = await authService.setProfileRecordEnabled(
      {
        environmentId,
        expectedHost: {
          hostId: remote.hostId,
          readEnvironmentId: async () => {
            const binding = await call(
              remote,
              "environment.host.read",
              {},
              ask,
            );
            return binding.sharingGeneration === null
              ? null
              : binding.environment.environmentId;
          },
        },
      },
      harnessId,
      { profileId: profile.profileId, enabled: true },
      remote.signal,
    );
    // The computer refuses turns from its own copy, so it reads the change
    // before the banner asks it again.
    const read =
      saved.kind === "ok" &&
      (await call(remote, "environment.readNow", { environmentId }, ask).then(
        ({ applied }) => applied,
        () => false,
      ));
    await readAgain();
    if (saved.kind !== "ok")
      return { tone: "error", message: REFUSED[saved.kind] };
    return read
      ? null
      : {
          tone: undefined,
          message: "Saved. This computer hasn’t picked up the change yet.",
        };
  } catch {
    return { tone: "error", message: FAILED };
  }
}
