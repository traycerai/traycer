import { describe, expect, it } from "vitest";
import { artifactFileViewerFromName } from "../artifact-file-viewer";

describe("artifactFileViewerFromName", () => {
  it.each([
    ["deck.pptx", "pptx"],
    ["clip.mp3", "audio"],
    ["photo.png", "image"],
    ["notes.md", "text"],
    ["blob.bin", null],
  ])("reads %s as %s", (name, viewer) => {
    expect(artifactFileViewerFromName(name)).toBe(viewer);
  });
});
