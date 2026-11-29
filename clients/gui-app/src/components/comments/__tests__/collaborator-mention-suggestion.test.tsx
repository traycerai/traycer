import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import {
  CommentMentionPortal,
  MentionSuggestionList,
} from "../collaborator-mention-suggestion";

function MountedMentionPortal() {
  const editor = useEditor({
    extensions: [StarterKit],
    content: "<p>Comment text</p>",
    editorProps: {
      attributes: { "data-testid": "comment-editor" },
    },
  });

  return (
    <>
      <EditorContent editor={editor} />
      <CommentMentionPortal
        editor={editor}
        items={[{ userId: "u1", displayName: "Alice", email: "a@x.io" }]}
        command={() => undefined}
        getReferenceClientRect={() => new DOMRect(0, 0, 0, 0)}
      />
    </>
  );
}

afterEach(() => cleanup());

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("CommentMentionPortal pane routing (HIGH3)", () => {
  // Exercise the production portal owner with an attached Tiptap view. The
  // presentational list alone does not install the editor attachment or pane
  // portal context used by a real comment composer.
  it("renders into the pane portal host with a mounted comment editor", async () => {
    render(
      <SurfacePresentationBoundary visible focused>
        <QueryClientProvider client={new QueryClient()}>
          <MountedMentionPortal />
        </QueryClientProvider>
      </SurfacePresentationBoundary>,
    );
    const editorContent = await screen.findByTestId("comment-editor");
    expect(editorContent.isConnected).toBe(true);

    const list = await screen.findByRole("listbox");
    await waitFor(() => {
      const panePortalHost = document.querySelector(
        "[data-slot='pane-portal-host']",
      );
      expect(panePortalHost).not.toBeNull();
      expect(list.parentElement).toBe(panePortalHost);
    });
  });
});

describe("MentionSuggestionList", () => {
  it("renders the empty state instead of crashing when items is empty", async () => {
    // Regression: the scroll-into-view effect indexed itemRefs with a
    // `=== null` guard, but an empty `items` array never populates any
    // itemRefs slot, so the ref there is `undefined` - `undefined` !==
    // `null`, so the guard didn't catch it and `undefined.scrollIntoView`
    // threw during commit, crashing before the empty state could render.
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MentionSuggestionList
          items={[]}
          command={vi.fn()}
          getReferenceClientRect={null}
        />
      </QueryClientProvider>,
    );
    await flush();

    expect(screen.getByText("No matching collaborators")).toBeTruthy();
  });
});
