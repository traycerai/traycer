import { Directory, File, Paths } from "expo-file-system";
import { Image } from "expo-image";
import * as SecureStore from "expo-secure-store";
import {
  PERSIST_PREFIX,
  retiredMobilePreferredHostKeyPrefix,
} from "@/lib/persist/keys";
import { phoneDraftLifetimeKey } from "@/lib/persist/phone-draft-lifetime";
import { clearRecord } from "../../../native/diagnostics/record";
import { deletePassedFiles } from "../../../native/files";
import { clearStores } from "../../../native/plugins/idb-keyval";
import { privateFolder } from "../../../native/private-folder";
import { keys, removeItem, writeItem } from "../../../native/storage";
import { edits } from "../../resources/files/drafts";

// Everything here is safe to lose while staying signed in: sign-in and
// connector returns are kept under other names.
const prefixes = [
  `${PERSIST_PREFIX}:`,
  retiredMobilePreferredHostKeyPrefix(),
  "lab.",
  "traycer:recent-tasks",
  "traycer:notices",
  "settings.move.pending.",
];
const appearanceKeys = ["lab.colorMode", "lab.palette", "lab.startPage"];
const kept = ["start-page-wallpaper", "draft-attachments", "file-drafts"];
const caches = [
  "wallpaper-dots",
  "traycer-files",
  "traycer-stills",
  "diagrams-1",
];
/** A wallpaper download the app was closed in the middle of. */
const download = /^wallpaper-.*\.webp$/;

/**
 * Forgets what this device keeps about how the app looks, what is open and
 * what is unsent. The app must restart straight after, or its open screens
 * write their state again.
 */
export async function clearLocalAppState(): Promise<void> {
  await edits.teardown();
  await Promise.all(
    appearanceKeys.map((key) => SecureStore.deleteItemAsync(key)),
  );
  await clearStores();
  const folders = [
    ...kept.map(privateFolder),
    ...caches.map((name) => new Directory(Paths.cache, name)),
  ];
  for (const folder of folders) if (folder.exists) folder.delete();
  for (const item of Paths.cache.list())
    if (item instanceof File && download.test(item.name)) item.delete();
  deletePassedFiles();
  clearRecord();
  await Image.clearDiskCache().catch(() => false);
  for (const prefix of prefixes)
    for (const key of keys(prefix)) removeItem(key);
  // A draft writer from before the clear sees another lifetime and stops.
  writeItem(phoneDraftLifetimeKey, crypto.randomUUID());
}
