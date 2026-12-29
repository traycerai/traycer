import type { DesktopSoundtrackBridge } from "../desktop-soundtrack-bridge";

/**
 * The preload bridge of a desktop build with a track set to read. A null
 * manifest is a source that has no set to give.
 */
export function sourceBridge(manifest: unknown): DesktopSoundtrackBridge {
  return {
    soundtrackSourceAvailable: true,
    readSoundtrackSet: () =>
      Promise.resolve(
        manifest === null ? { kind: "unavailable" } : { kind: "ok", manifest },
      ),
  };
}
