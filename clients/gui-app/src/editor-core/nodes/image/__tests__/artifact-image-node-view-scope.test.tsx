/**
 * Attachment scope must cross the ReactNodeViewRenderer portal or images
 * on lane-backed hosts silently take the unavailable path.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import { EditorContent, EditorContext } from "@tiptap/react";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { buildArtifactExtensions, deriveCollabUser } from "@/editor-core";
import {
  ArtifactAttachmentScopeContext,
  useArtifactAttachmentScope,
  type ArtifactAttachmentScopeValue,
} from "@/lib/attachments/artifact-attachment-scope-context";

/** Observe the scope inside the node view without fetching bytes. */
vi.mock("@/lib/attachments/use-attachment-blob-src", () => ({
  useAttachmentBlobSrc: (): {
    status: "unavailable";
    src: null;
  } => {
    const scope = useArtifactAttachmentScope();
    seenScopes.push(scope);
    return { status: "unavailable", src: null };
  },
}));

const seenScopes: Array<ArtifactAttachmentScopeValue | null> = [];

const SCOPE: ArtifactAttachmentScopeValue = {
  epicId: "epic-1",
  artifactId: "artifact-1",
  hostId: "host-1",
  hostVersion: "1.2.3",
  imageWaitsFor: null,
  client: null,
};

afterEach(() => {
  cleanup();
  seenScopes.length = 0;
});

function mountImageEditor(): Editor {
  const ydoc = new Y.Doc();
  const fragment = ydoc.getXmlFragment("default");
  const awareness = new Awareness(ydoc);
  const user = deriveCollabUser({ userName: "I", email: "i@x.io" });
  const editor = new Editor({
    editable: true,
    extensions: buildArtifactExtensions({
      doc: ydoc,
      fragment,
      awareness,
      user,
      onCommentShortcut: null,
      placeholderText: "Start writing…",
      titlePlaceholderText: "Untitled",
    }),
  });
  editor.commands.insertContent({
    type: "image",
    attrs: {
      src: "images/hash.png",
      alt: "scoped",
      attachmentHash: "hash",
      mediaType: "image/png",
    },
  });
  return editor;
}

describe("ArtifactImageNodeView - attachment scope", () => {
  it("sees the provider's scope through the node-view portal", async () => {
    const editor = mountImageEditor();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ArtifactAttachmentScopeContext.Provider value={SCOPE}>
          <EditorContext.Provider value={{ editor }}>
            <EditorContent editor={editor} />
          </EditorContext.Provider>
        </ArtifactAttachmentScopeContext.Provider>
      </QueryClientProvider>,
    );

    await screen.findByText("Image unavailable");

    expect(seenScopes.at(-1)).toEqual(SCOPE);
    editor.destroy();
  });

  it("reads null with no provider, so the fetcher's no-scope branch is reachable", async () => {
    const editor = mountImageEditor();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EditorContext.Provider value={{ editor }}>
          <EditorContent editor={editor} />
        </EditorContext.Provider>
      </QueryClientProvider>,
    );

    await screen.findByText("Image unavailable");

    // Without a provider the hook should see the same null as a lost scope.
    expect(seenScopes.at(-1)).toBeNull();
    editor.destroy();
  });
});
