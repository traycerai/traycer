import Storage from "expo-sqlite/kv-store";
import { readFrame, writeFrame, type SavedFrame } from "./frame";

const frameKey = (userId: string) => `lab.frame.${userId}`;

/** What this account last had open on this phone. */
export function loadFrame(userId: string | null): SavedFrame | null {
  if (!userId) return null;
  try {
    return readFrame(Storage.getItemSync(frameKey(userId)));
  } catch {
    return null;
  }
}
export function saveFrame(userId: string | null, saved: SavedFrame) {
  if (!userId) return;
  void Storage.setItemAsync(frameKey(userId), writeFrame(saved)).catch(
    () => undefined,
  );
}
export function forgetFrame(userId: string) {
  void Storage.removeItemAsync(frameKey(userId)).catch(() => undefined);
}

/** A setting kept on this phone, whoever is signed in. */
export function phoneSetting<Value>(
  key: string,
  initial: Value,
  parse: (raw: unknown) => Value | null,
) {
  let value: Value | null = null;
  const listeners = new Set<() => void>();
  function get(): Value {
    if (value !== null) return value;
    try {
      const raw = Storage.getItemSync(key);
      value = (raw === null ? null : parse(JSON.parse(raw))) ?? initial;
    } catch {
      value = initial;
    }
    return value;
  }
  return {
    get,
    set(next: Value) {
      value = next;
      for (const listener of listeners) listener();
      void Storage.setItemAsync(key, JSON.stringify(next)).catch(
        () => undefined,
      );
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
