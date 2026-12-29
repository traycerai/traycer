import { useSignInLifetime } from "@/hooks/auth/use-verified-session";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";

function editsRevision(request: unknown, revision: number | null): boolean {
  if (typeof request !== "object" || request === null) return false;
  if ("revision" in request) return request.revision === revision;
  return (
    "policyVersion" in request &&
    request.policyVersion === (revision?.toString() ?? null)
  );
}

// The observer must keep conflict feedback when the reread replaces the form.
// Only the lock follows the submitted revision, including across remounts.
export function useConfigurationSaving(
  key: readonly string[],
  setting: {
    readonly environmentId: string | null;
    readonly revision: number | null;
    readonly item: { readonly kind: string; readonly key: string } | null;
  },
  refreshing: boolean,
) {
  const { revision, ...scope } = setting;
  const mutationKey = [
    ...key,
    useCloudChatViewerId(),
    useSignInLifetime(),
    scope,
  ];
  const saves = useMutationStateOf(
    { mutationKey, exact: true },
    ({ state }) => {
      if (!editsRevision(state.variables, revision)) return false;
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
