import { hasStageableNewSandboxRow } from "@/components/composer/new-sandbox-rows";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";

/**
 * Whether the server says that nobody can create a sandbox now. An earlier
 * answer that failed to refresh says nothing.
 */
export function useSandboxesAreClosed(enabled: boolean): boolean {
  const catalogue = useSandboxCatalogue(enabled);
  return catalogue.isSuccess && !hasStageableNewSandboxRow(catalogue.data);
}
