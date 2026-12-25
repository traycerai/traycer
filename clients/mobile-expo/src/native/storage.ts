/**
 * Small values kept on this phone, read and written synchronously: drafts and
 * last choices. Nothing secret goes here; sign-in lives in the Keychain. The
 * store is the one behind `localStorage`, so prefix keys with their feature.
 */
import Storage from "expo-sqlite/kv-store";

export function readItem(key: string): string | null {
  return Storage.getItemSync(key);
}

export function writeItem(key: string, value: string): void {
  Storage.setItemSync(key, value);
}

export function removeItem(key: string): void {
  Storage.removeItemSync(key);
}

export function keys(prefix: string): string[] {
  return Storage.getAllKeysSync().filter((key) => key.startsWith(prefix));
}
