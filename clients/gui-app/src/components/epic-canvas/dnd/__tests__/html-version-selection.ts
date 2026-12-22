import type { HtmlArtifactVersionSelection } from "@traycer/protocol/host/epic/html-artifact-versions";

/** A captured HTML version, told apart from another by when it was captured. */
export function htmlVersionCapturedAt(
  capturedAt: number,
): HtmlArtifactVersionSelection {
  return {
    manifest: {
      files: {
        "index.html": {
          sha256: "a".repeat(64),
          byteLength: 1,
          mediaType: "text/html",
        },
      },
      capturedAt,
    },
    entryPath: "index.html",
  };
}
