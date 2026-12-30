import { describe, expect, it } from "vitest";

import { artifactSpanResponse } from "../artifact-span-response";
import {
  ARTIFACT_OBJECT_SPAN_BYTES,
  type SandboxArtifactSpan,
} from "../sandbox-artifacts";

// What the desktop's `sandbox-artifact-ipc.test.ts` asks of the same code is
// not asked again here.
const FILE = new Uint8Array(ARTIFACT_OBJECT_SPAN_BYTES * 2 + 7);

describe("artifactSpanResponse", () => {
  it("fails the stream on a later piece of the wrong length", async () => {
    let reads = 0;
    const response = await artifactSpanResponse({
      request: new Request("https://artifact.test/clip.webm"),
      // Every piece after the first comes one byte short.
      requestSpan: (offset, length): Promise<SandboxArtifactSpan> => {
        reads += 1;
        const end = offset + length - (reads > 1 ? 1 : 0);
        return Promise.resolve({
          kind: "bytes",
          bytes: FILE.slice(offset, end),
          offset,
          totalBytes: FILE.byteLength,
          mediaType: "video/webm",
          representationId: "a".repeat(64),
        });
      },
      headersFor: (mediaType) => new Headers({ "Content-Type": mediaType }),
    });

    await expect(response.arrayBuffer()).rejects.toThrow(
      "Artifact stream unavailable",
    );
  });
});
