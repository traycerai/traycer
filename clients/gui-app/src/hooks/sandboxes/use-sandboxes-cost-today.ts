import { useSandboxCardCosts } from "@/hooks/sandboxes/use-sandbox-card-costs";
import { useSandboxReadsEnabled } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * What the sandboxes cost today together, in millicredits, and `null` when the
 * cost list could not be read or is missing one of them: a sum over the rest
 * would understate it.
 */
export function useSandboxesCostToday(
  sandboxIds: ReadonlyArray<string>,
): number | null {
  const costs = useSandboxCardCosts();
  const enabled = useSandboxReadsEnabled();
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  if (!enabled || userId === null || costs.isError) return null;
  const held = (costs.data?.sandboxes ?? []).filter((row) =>
    sandboxIds.includes(row.sandboxId),
  );
  return held.length < sandboxIds.length
    ? null
    : held.reduce((total, row) => total + row.todayMillicredits, 0);
}
