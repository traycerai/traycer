import { describe, expect, it } from "vitest";
import { splitPromptIntoComposerSegments } from "@/lib/composer/segments";
import { createLegacyMentionAttachment } from "../legacy";

describe("createLegacyMentionAttachment browser-tab rehydration", () => {
  it("rebuilds a reference-only browser-tab attachment from the LLM token's title", () => {
    const mention = createLegacyMentionAttachment("browser-tab:GitHub");
    expect(mention).toEqual({
      kind: "mention",
      contextType: "browser-tab",
      path: "browser-tab:GitHub",
      pathKind: null,
      relPath: null,
      absolutePath: null,
      workspacePath: null,
      label: "GitHub",
      description: "",
      tabId: "",
      sessionId: "",
      url: "",
    });
  });

  it("reads a dashboard request's token as the request, not as a file", () => {
    const [mention] = splitPromptIntoComposerSegments(
      "@dashboard-request:request-1 Only count pull requests",
    );
    if (mention.type !== "mention") throw new Error("expected a mention");
    expect(createLegacyMentionAttachment(mention.path)).toMatchObject({
      contextType: "dashboard-request",
      label: "Dashboard request",
      requestId: "request-1",
    });
  });

  it("rebuilds a canvas artifact mention from its LLM token", () => {
    const mention = createLegacyMentionAttachment("canvas:epic-1/canvas-1");
    expect(mention).toMatchObject({
      kind: "mention",
      contextType: "canvas",
      artifactType: "canvas",
      epicId: "epic-1",
      artifactId: "canvas-1",
    });
  });

  it("rebuilds a file artifact mention under its own context type", () => {
    const mention = createLegacyMentionAttachment("file-artifact:epic-1/logo");
    expect(mention).toMatchObject({
      kind: "mention",
      contextType: "file-artifact",
      artifactType: "file",
      epicId: "epic-1",
      artifactId: "logo",
    });
  });

  it("falls back to a plain file mention for an unrelated path", () => {
    const mention = createLegacyMentionAttachment("src/index.ts");
    expect(mention.contextType).toBe("file");
  });
});
