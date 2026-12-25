import type { SandboxSetupToolsCard } from "@/components/sandbox-setup/sandbox-setup-tool-changes";
import { useCell } from "../../cell";
import type { SetupStore } from "./store";

/** What a version installs: null for no version, undefined until it is read. */
export function useToolsCard(
  store: SetupStore,
  versionId: string | null,
): SandboxSetupToolsCard | null | undefined {
  const version = useCell(versionId === null ? null : store.version(versionId))
    .data?.value?.version;
  if (versionId === null) return null;
  return version !== undefined && "content" in version
    ? version.content.card
    : undefined;
}
