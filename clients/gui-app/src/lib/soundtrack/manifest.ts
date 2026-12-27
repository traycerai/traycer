import { desktopSoundtrackBridge } from "./desktop-soundtrack-bridge";
import type { SoundtrackView } from "./signals";
import type { StemManifest } from "./stems";
import type { VariableTrack } from "./variable-sound";

export interface ComposedTrack {
  readonly kind: "composed";
  readonly name: string;
  readonly title: string;
  readonly recording: string;
}

export type SoundtrackTrack = VariableTrack | ComposedTrack;

/** What can sound, and where. */
export interface SoundtrackManifest {
  readonly tracks: readonly SoundtrackTrack[];
  /** By view, the names of the tracks it may play. */
  readonly views: Readonly<Record<SoundtrackView, readonly string[]>>;
  /** Where each track's samples are. */
  readonly stems: StemManifest;
}

/** Silent fallback when the staging catalog is unavailable. */
export const SOUNDTRACK_MANIFEST: SoundtrackManifest = {
  tracks: [],
  views: { home: [], task: [], bot: [], settings: [] },
  stems: { tracks: [] },
};

/** Saved preferences cannot grant access to the staging desktop catalog. */
export function soundtrackOffered(): boolean {
  return desktopSoundtrackBridge() !== null;
}

// Settings reads availability on startup. Load the query client only on play.
export function readSoundtrackManifest():
  | SoundtrackManifest
  | Promise<SoundtrackManifest> {
  const bridge = desktopSoundtrackBridge();
  if (bridge === null) return SOUNDTRACK_MANIFEST;
  return import("./desktop-set")
    .then(({ readDesktopSet }) => readDesktopSet(bridge))
    .then((set) => set ?? SOUNDTRACK_MANIFEST);
}

/**
 * Fresh links for a session whose signed links have run out. Null where there
 * is no bridge to ask, or when it has none to give.
 */
export async function reissueStemManifest(): Promise<StemManifest | null> {
  const bridge = desktopSoundtrackBridge();
  if (bridge === null) return null;
  const { readDesktopSet } = await import("./desktop-set");
  const set = await readDesktopSet(bridge);
  return set?.stems ?? null;
}
