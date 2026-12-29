import { useSignInLifetime } from "@/hooks/auth/use-verified-session";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";

// The mutation cache outlives a Settings visit. Keep the old revision locked
// through its reread, even if a new form mounts with that cached revision.
export function useConfigurationSaving(
  key: readonly string[],
  setting: {
    readonly environmentId: string | null;
    readonly revision: number | null;
    readonly item: { readonly kind: string; readonly key: string } | null;
  },
  refreshing: boolean,
) {
  const mutationKey = [
    ...key,
    useCloudChatViewerId(),
    useSignInLifetime(),
    setting,
  ];
  const saves = useMutationStateOf(
    { mutationKey, exact: true },
    ({ state }) => {
      if (state.status === "pending") return true;
      const result = state.data;
      return (
        refreshing &&
        typeof result === "object" &&
        result !== null &&
        "outcome" in result &&
        result.outcome === "saved"
      );
    },
  );
  return { saving: saves.includes(true), mutationKey };
}
