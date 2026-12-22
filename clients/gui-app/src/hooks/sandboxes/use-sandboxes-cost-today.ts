import { useSandboxCardCosts } from "@/hooks/sandboxes/use-sandbox-card-costs";
import { useSandboxReadsEnabled } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * What the sandboxes cost today together, in millicredits: the sum over those
 * the cost list holds, and `null` when it holds none of them or could not be
 * read.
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
  return held.length === 0
    ? null
    : held.reduce((total, row) => total + row.todayMillicredits, 0);
}
