import { hasStageableNewSandboxRow } from "@/components/composer/new-sandbox-rows";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";

/** Whether the server says that nobody can start a sandbox now. */
export function useSandboxesAreClosed(): boolean {
  const { data } = useSandboxCatalogue(true);
  return data !== undefined && !hasStageableNewSandboxRow(data);
}
