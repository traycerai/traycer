import { useComposerSurfaceHostKey } from "@/hooks/host/use-composer-surface-host-pin";
import { useStagedSandbox } from "@/stores/composer/staged-sandbox-store";

/** The landing composer's staged sandbox in this window, or `null`. */
export function useStagedSandboxInThisWindow() {
  return useStagedSandbox(useComposerSurfaceHostKey());
}
