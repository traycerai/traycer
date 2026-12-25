import * as SecureStore from "expo-secure-store";

/** Unlocked phones only, and never copied to another phone. */
const options: SecureStore.SecureStoreOptions = {
  keychainService: "traycer.connector-returns",
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};
const HISTORY_KEY = "traycer.connector-returns.history";
const INSTALL_KEY = "traycer.connector-returns.installed";

// Keychain items outlive an uninstall and app storage does not, so the first
// use after an install starts empty.
async function prepare(): Promise<void> {
  if (localStorage.getItem(INSTALL_KEY) !== null) return;
  await SecureStore.deleteItemAsync("attempts", options);
  localStorage.setItem(INSTALL_KEY, "1");
}

interface StoredAttempts {
  readonly partition: string;
  readonly value: string;
}

function isStoredAttempts(value: unknown): value is StoredAttempts {
  return (
    typeof value === "object" &&
    value !== null &&
    "partition" in value &&
    typeof value.partition === "string" &&
    "value" in value &&
    typeof value.value === "string"
  );
}

/** Backs the shell's `ConnectorReturnStorage` plugin. */
export const connectorReturnStorage = {
  async read({ partition }: { readonly partition: string }) {
    await prepare();
    const raw = await SecureStore.getItemAsync("attempts", options);
    const stored: unknown = raw === null ? null : JSON.parse(raw);
    return {
      available: true,
      value:
        isStoredAttempts(stored) && stored.partition === partition
          ? stored.value
          : null,
    };
  },
  async write({ partition, value }: StoredAttempts) {
    await prepare();
    await SecureStore.setItemAsync(
      "attempts",
      JSON.stringify({ partition, value }),
      options,
    );
  },
  async clear() {
    await SecureStore.deleteItemAsync("attempts", options);
  },
  // Digests and deadlines only, never a link or its proof.
  async readDeliveryHistory() {
    return { history: localStorage.getItem(HISTORY_KEY) ?? "" };
  },
  async writeDeliveryHistory({ history }: { readonly history: string }) {
    localStorage.setItem(HISTORY_KEY, history);
  },
};
