import {
  recordMapStoragePrefix,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist/keys";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";

/** A restart drops memory without recording the store reset as a Cancel. */
export async function reloadStagedSandboxStore(): Promise<void> {
  const prefix = recordMapStoragePrefix(
    persistKey(STORE_KEYS.stagedSandboxSend),
  );
  const stages = Object.keys(localStorage)
    .filter((key) => key.startsWith(prefix))
    .map((key) => [key, localStorage.getItem(key)] as const);
  useStagedSandboxStore.setState({ bySurface: {} });
  for (const [key, value] of stages)
    if (value !== null) localStorage.setItem(key, value);
  await useStagedSandboxStore.persist.rehydrate();
}
