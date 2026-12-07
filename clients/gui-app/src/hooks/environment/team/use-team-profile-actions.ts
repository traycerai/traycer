import { useMutation, useQueryClient } from "@tanstack/react-query";
import { providerIdSchema } from "@traycer/protocol/host/provider-schemas";
import { retireTeamProfileUsage } from "@/lib/rate-limits/retire-profile-usage";
import { toast } from "sonner";
import { useAuthService } from "@/lib/host";
import { environmentMutationKeys } from "@/lib/query-keys";

interface TeamProfileActionRequest {
  readonly environmentId: string;
  readonly providerId: string;
  readonly profileId: string;
}

/** A team page names its environment; no computer's placement chose it, so its writes name no computer. */
export function useTeamProfileActions(reread: () => Promise<unknown>) {
  const auth = useAuthService();
  const queryClient = useQueryClient();
  const retire = (request: TeamProfileActionRequest): void => {
    const provider = providerIdSchema.safeParse(request.providerId);
    if (provider.success)
      retireTeamProfileUsage(
        queryClient,
        request.environmentId,
        provider.data,
        request.profileId,
      );
  };
  const signOut = useMutation({
    mutationKey: environmentMutationKeys.providersSignOut(),
    retry: false,
    mutationFn: async (request: TeamProfileActionRequest) => {
      const result = await auth.signOutProfileRecord(
        { environmentId: request.environmentId, expectedHost: null },
        request.providerId,
        request.profileId,
        null,
      );
      if (result.kind !== "ok") throw new Error(result.message);
    },
    onSuccess: (_data, request) => retire(request),
    onError: (error: Error) => toast.error(error.message),
    onSettled: () => reread(),
  });
  const remove = useMutation({
    mutationKey: environmentMutationKeys.providersRemove(),
    retry: false,
    mutationFn: async (request: TeamProfileActionRequest) => {
      const result = await auth.removeProfileRecord(
        { environmentId: request.environmentId, expectedHost: null },
        request.providerId,
        request.profileId,
        null,
      );
      if (result.kind !== "ok") throw new Error(result.message);
    },
    onSuccess: (_data, request) => retire(request),
    onError: (error: Error) => toast.error(error.message),
    onSettled: () => reread(),
  });
  const rename = useMutation({
    mutationKey: environmentMutationKeys.providersRename(),
    retry: false,
    mutationFn: async (
      request: TeamProfileActionRequest & { readonly label: string },
    ) => {
      const result = await auth.nameProfileRecord(
        { environmentId: request.environmentId, expectedHost: null },
        request.providerId,
        { profileId: request.profileId, name: request.label },
        null,
      );
      if (result.kind !== "ok") throw new Error(result.message);
      return result.name;
    },
    onError: (error: Error) => toast.error(error.message),
    onSettled: () => reread(),
  });
  return { signOut, remove, rename };
}
