import { File, Paths } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { launchImageLibraryAsync } from "expo-image-picker";
import { useSyncExternalStore } from "react";
import {
  APPEARANCE_INPUT_MAX_BYTES,
  APPEARANCE_WALLPAPER_MAX_EDGE,
  MAX_START_PAGE_WALLPAPER_BYTES,
} from "@/lib/appearance/appearance-image-processing";
import type { CuratedWallpaper } from "@/lib/appearance/curated-wallpapers";
import {
  DEFAULT_START_PAGE_WALLPAPER_INTENSITY,
  useSettingsStore,
} from "@/stores/settings/settings-store";
import { privateFolder } from "../../../native/private-folder";

const MAX_PIXELS = 50_000_000;

/**
 * Holds the one start-page image. Its file name is new on every pick, so an
 * image view never shows the picture it cached under the old one.
 */
const folder = privateFolder("start-page-wallpaper");

interface Stored {
  readonly uri: string | null;
  /** The curated wallpaper being downloaded. */
  readonly pending: string | null;
}

function findImage(): string | null {
  if (!folder.exists) return null;
  return folder.list().find((entry) => entry instanceof File)?.uri ?? null;
}

let stored: Stored | null = null;
const listeners = new Set<() => void>();

function read(): Stored {
  stored ??= { uri: findImage(), pending: null };
  return stored;
}

function publish(next: Partial<Stored>) {
  stored = { ...read(), ...next };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The start-page wallpaper: its settings, its image, and any download. */
export function useWallpaper() {
  const wallpaper = useSettingsStore((state) => state.startPageWallpaper);
  const { uri, pending } = useSyncExternalStore(subscribe, read);
  return { wallpaper, uri: wallpaper === null ? null : uri, pending };
}

/** The newest pick or removal. Work started for an older one writes nothing. */
let latest = new AbortController();

function begin(): AbortSignal {
  latest.abort();
  latest = new AbortController();
  return latest.signal;
}

function clearFolder() {
  if (folder.exists) folder.delete();
}

function store(image: File, name: string, curatedId: string | null) {
  clearFolder();
  folder.create({ intermediates: true });
  const kept = new File(folder, `${Date.now()}${image.extension}`);
  image.moveSync(kept);
  const { startPageWallpaper: current, setStartPageWallpaper } =
    useSettingsStore.getState();
  setStartPageWallpaper({
    style: current?.style ?? "dither",
    intensity: current?.intensity ?? DEFAULT_START_PAGE_WALLPAPER_INTENSITY,
    tintWithAccent: current?.tintWithAccent ?? true,
    name,
    curatedId,
  });
  publish({ uri: kept.uri, pending: null });
}

/** The image at `uri` within the stored size, re-encoded only if it is over. */
async function fitted(
  uri: string,
  keepVerbatim: boolean,
  signal: AbortSignal,
): Promise<File> {
  const original = new File(uri);
  if (original.size === 0 || original.size > APPEARANCE_INPUT_MAX_BYTES)
    throw new Error("Choose an image no larger than 20 MiB.");
  const image = await ImageManipulator.manipulate(uri).renderAsync();
  signal.throwIfAborted();
  const { width, height } = image;
  if (width < 1 || height < 1 || width * height > MAX_PIXELS)
    throw new Error(
      "Choose an image with valid dimensions, no larger than 50 megapixels.",
    );
  const edge = Math.max(width, height);
  if (
    keepVerbatim &&
    original.size <= MAX_START_PAGE_WALLPAPER_BYTES &&
    edge <= APPEARANCE_WALLPAPER_MAX_EDGE
  )
    return original;
  const scale = Math.min(1, APPEARANCE_WALLPAPER_MAX_EDGE / edge);
  for (const multiplier of [1, 0.75, 0.5]) {
    const resized = await ImageManipulator.manipulate(image)
      .resize({ width: Math.max(1, Math.round(width * scale * multiplier)) })
      .renderAsync();
    for (const compress of [0.9, 0.75, 0.55]) {
      signal.throwIfAborted();
      const saved = new File(
        (await resized.saveAsync({ format: SaveFormat.WEBP, compress })).uri,
      );
      if (saved.size > 0 && saved.size <= MAX_START_PAGE_WALLPAPER_BYTES)
        return saved;
      saved.delete();
    }
  }
  throw new Error(
    "This image could not be reduced to the artwork size limit. Choose a smaller image.",
  );
}

/** Opens the photo library. Resolves false when nothing was chosen. */
export async function chooseWallpaper(): Promise<boolean> {
  const picked = await launchImageLibraryAsync({
    mediaTypes: ["images"],
    quality: 1,
  });
  const asset = picked.assets?.[0];
  if (asset === undefined) return false;
  const signal = begin();
  publish({ pending: null });
  try {
    const image = await fitted(asset.uri, false, signal);
    signal.throwIfAborted();
    store(image, asset.fileName ?? "Photo", null);
    return true;
  } catch (error) {
    if (signal.aborted) return false;
    throw error;
  } finally {
    // The picker leaves its own copy of the photo in the cache folder.
    const copy = new File(asset.uri);
    if (copy.exists) copy.delete();
  }
}

function hex(digest: ArrayBuffer): string {
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** Downloads a curated wallpaper and sets it, even if Settings is closed. */
export async function applyCurated(entry: CuratedWallpaper): Promise<void> {
  const signal = begin();
  publish({ pending: entry.id });
  const target = new File(Paths.cache, `wallpaper-${entry.id}.webp`);
  try {
    await File.downloadFileAsync(entry.fullUrl, target, {
      idempotent: true,
      signal,
    });
    signal.throwIfAborted();
    if (target.size > entry.bytes)
      throw new Error(
        "The wallpaper download is larger than the catalog declared.",
      );
    const digest = await crypto.subtle.digest("SHA-256", await target.bytes());
    if (hex(digest) !== entry.sha256)
      throw new Error(
        "The downloaded wallpaper failed its integrity check. Try again.",
      );
    const image = await fitted(target.uri, true, signal);
    signal.throwIfAborted();
    store(image, entry.title, entry.id);
  } catch (error) {
    if (signal.aborted) return;
    publish({ pending: null });
    throw error;
  } finally {
    if (target.exists) target.delete();
  }
}

export function removeWallpaper() {
  begin();
  useSettingsStore.getState().setStartPageWallpaper(null);
  clearFolder();
  publish({ uri: null, pending: null });
}
