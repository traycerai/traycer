import { appLogger, describeLogError } from "@/lib/logger";
import { isWebApp } from "@/lib/mobile-app";

export { storageIsFull } from "@traycer-clients/shared/platform/storage-is-full";

/**
 * Writes a setting to Local Storage. Whether it was saved: on the website the
 * person's drafts can fill the storage, and a setting that does not fit must
 * not fail the page. It holds in this tab, and the next change saves it. Not
 * for typed text, whose person has to be told.
 */
export function writeSetting(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch (error) {
    if (!isWebApp()) throw error;
    appLogger.warn("[preferences] storage refused a setting", {
      error: describeLogError(error),
    });
    return false;
  }
}

export const settingStorage = {
  getItem: (key: string): string | null => window.localStorage.getItem(key),
  setItem: (key: string, value: string): void => {
    writeSetting(key, value);
  },
  removeItem: (key: string): void => {
    window.localStorage.removeItem(key);
  },
};
