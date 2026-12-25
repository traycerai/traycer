import * as SecureStore from "expo-secure-store";

/**
 * Readable after the first unlock, so a refresh that runs while the phone is
 * locked can save its new token, and never copied to another phone.
 */
const options: SecureStore.SecureStoreOptions = {
  keychainService: "traycer",
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

// The Keychain module cannot list its items, and the shell asks which exist.
const INDEX_KEY = "traycer.keys";

async function readIndex(): Promise<readonly string[]> {
  const raw = await SecureStore.getItemAsync(INDEX_KEY, options);
  if (raw === null) return [];
  const parsed: unknown = JSON.parse(raw);
  return Array.isArray(parsed)
    ? parsed.filter((key): key is string => typeof key === "string")
    : [];
}

let chain: Promise<unknown> = Promise.resolve();

/** Index and item change together, one change at a time. */
function serialize<T>(run: () => Promise<T>): Promise<T> {
  const result = chain.then(run, run);
  chain = result.catch(() => undefined);
  return result;
}

const MISSING = "Item with given key does not exist";

export const SecureStoragePlugin = {
  async keys(): Promise<{ readonly value: string[] }> {
    return { value: [...(await readIndex())] };
  },
  async get({ key }: { readonly key: string }) {
    const value = await SecureStore.getItemAsync(key, options);
    if (value === null) throw new Error(MISSING);
    return { value };
  },
  set({ key, value }: { readonly key: string; readonly value: string }) {
    return serialize(async () => {
      const keys = await readIndex();
      // Listed first: a listed key with no item reads as absent, while an
      // item missing from the list would never be read or deleted again.
      if (!keys.includes(key))
        await SecureStore.setItemAsync(
          INDEX_KEY,
          JSON.stringify([...keys, key]),
          options,
        );
      await SecureStore.setItemAsync(key, value, options);
      return { value: true };
    });
  },
  remove({ key }: { readonly key: string }) {
    return serialize(async () => {
      await SecureStore.deleteItemAsync(key, options);
      const keys = await readIndex();
      if (keys.includes(key))
        await SecureStore.setItemAsync(
          INDEX_KEY,
          JSON.stringify(keys.filter((entry) => entry !== key)),
          options,
        );
      return { value: true };
    });
  },
};
