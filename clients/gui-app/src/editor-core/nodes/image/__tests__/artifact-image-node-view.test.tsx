/**
 * Artifact image node view: loading / unavailable / ready states, SVG
 * thumbnails via <img>, and shared lightbox path. mediaType is stored on the
 * node (from prepare) and forwarded to the blob resolver + lightbox.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { ReactNode } from "react";
import { Editor } from "@tiptap/core";
import { EditorContent, EditorContext } from "@tiptap/react";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import {
  ArtifactLinkPopover,
  buildArtifactExtensions,
  deriveCollabUser,
} from "@/editor-core";
import { setArtifactEditorEditable } from "@/editor-core/editor-editability";
import { flushEditorDOM } from "@/editor-core/flush-editor-dom";
import * as imageActions from "@/lib/images/perform-image-action";
import { serializeArtifactMarkdown } from "@/lib/artifacts/artifact-export";
import { ArtifactToolbar } from "@/editor-core/toolbar/artifact-toolbar";

interface AttachmentBlobState {
  readonly status: "loading" | "computer-offline" | "ready" | "unavailable";
  readonly message?: string;
  readonly src: string | null;
}

const blobSrcState = vi.hoisted((): { value: AttachmentBlobState } => ({
  value: {
    status: "loading",
    src: null,
  },
}));

const useAttachmentBlobSrcMock = vi.hoisted(() =>
  vi.fn(
    (
      _hash: string | null,
      _mediaType: string,
      _dataUrl: string | null,
    ): AttachmentBlobState => blobSrcState.value,
  ),
);

vi.mock("@/lib/attachments/use-attachment-blob-src", () => ({
  useAttachmentBlobSrc: (
    hash: string | null,
    mediaType: string,
    dataUrl: string | null,
  ) => useAttachmentBlobSrcMock(hash, mediaType, dataUrl),
}));

function createEditor(ydoc: Y.Doc, editable: boolean): Editor {
  const fragment = ydoc.getXmlFragment("default");
  const awareness = new Awareness(ydoc);
  const user = deriveCollabUser({ userName: "I", email: "i@x.io" });
  onTestFinished(() => ydoc.destroy());
  return new Editor({
    editable,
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
}

function mountImageEditor(attrs: {
  readonly src: string;
  readonly alt: string;
  readonly attachmentHash: string;
  readonly mediaType: string | null;
}): Editor {
  const editor = createEditor(new Y.Doc(), true);
  editor.commands.insertContent({
    type: "image",
    attrs,
  });
  return editor;
}

function renderWithQueryClient(children: ReactNode): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      {children}
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  blobSrcState.value = { status: "loading", src: null };
  useAttachmentBlobSrcMock.mockClear();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  blobSrcState.value = { status: "loading", src: null };
  useAttachmentBlobSrcMock.mockClear();
});

const COMPUTER_OFFLINE = `"Ada's Mac" is offline. This image loads when it's back online.`;

describe("ArtifactImageNodeView", () => {
  it("renders the loading chip while attachment bytes are syncing", async () => {
    blobSrcState.value = { status: "loading", src: null };
    const editor = mountImageEditor({
      src: "images/hash.png",
      alt: "pending",
      attachmentHash: "hash",
      mediaType: "image/png",
    });
    renderWithQueryClient(
      <EditorContext.Provider value={{ editor }}>
        <EditorContent editor={editor} />
      </EditorContext.Provider>,
    );
    const loading = await screen.findByText("Loading image…");
    expect(loading).toBeTruthy();
    expect(loading.style.maxWidth).toBe("");
    expect(screen.queryByRole("img")).toBeNull();
    expect(useAttachmentBlobSrcMock).toHaveBeenCalledWith(
      "hash",
      "image/png",
      null,
    );
    editor.destroy();
  });

  it("says that the image's computer is offline", async () => {
    blobSrcState.value = {
      status: "computer-offline",
      src: null,
      message: COMPUTER_OFFLINE,
    };
    const editor = mountImageEditor({
      src: "images/hash.png",
      alt: "away",
      attachmentHash: "hash",
      mediaType: "image/png",
    });
    renderWithQueryClient(
      <EditorContext.Provider value={{ editor }}>
        <EditorContent editor={editor} />
      </EditorContext.Provider>,
    );
    expect(await screen.findByText(COMPUTER_OFFLINE)).toBeTruthy();
    expect(screen.queryByText("Loading image…")).toBeNull();
    editor.destroy();
  });

  it("renders the unavailable chip when the attachment cannot be resolved", async () => {
    blobSrcState.value = { status: "unavailable", src: null };
    const editor = mountImageEditor({
      src: "images/missing.png",
      alt: "gone",
      attachmentHash: "missing",
      mediaType: "image/png",
    });
    renderWithQueryClient(
      <EditorContext.Provider value={{ editor }}>
        <EditorContent editor={editor} />
      </EditorContext.Provider>,
    );
    expect(await screen.findByText("Image unavailable")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    expect(useAttachmentBlobSrcMock).toHaveBeenCalledWith(
      "missing",
      "image/png",
      null,
    );
    editor.destroy();
  });

  it("renders a ready PNG through the shared lightbox path with stored mediaType", async () => {
    blobSrcState.value = {
      status: "ready",
      src: "blob:http://localhost/ready-png",
    };
    const editor = mountImageEditor({
      src: "images/ready.png",
      alt: "ready shot",
      attachmentHash: "ready",
      mediaType: "image/png",
    });
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <EditorContext.Provider value={{ editor }}>
          <EditorContent editor={editor} />
        </EditorContext.Provider>
      </QueryClientProvider>,
    );
    const img = await waitFor((): HTMLImageElement => {
      const found = container.querySelector("img");
      if (found === null) throw new Error("img not mounted");
      return found;
    });
    expect(img.getAttribute("src")).toBe("blob:http://localhost/ready-png");
    expect(img.getAttribute("alt")).toBe("ready shot");
    const nodeView = container.querySelector<HTMLElement>(
      "[data-node-view-wrapper]",
    );
    expect(nodeView?.classList.contains("not-prose")).toBe(true);
    expect(nodeView?.classList.contains("w-fit")).toBe(false);
    const imageCard = nodeView?.firstElementChild;
    expect(imageCard).toBeInstanceOf(HTMLElement);
    if (!(imageCard instanceof HTMLElement)) {
      throw new Error("image card not mounted");
    }
    expect(imageCard.classList.contains("w-full")).toBe(true);
    expect(imageCard.style.maxWidth).toBe("");
    expect(img.classList.contains("w-full")).toBe(true);
    expect(img.style.maxHeight).toBe("");
    expect(
      screen
        .getByRole("button", { name: /open ready shot/i })
        .parentElement?.classList.contains("@container"),
    ).toBe(false);
    expect(useAttachmentBlobSrcMock).toHaveBeenCalledWith(
      "ready",
      "image/png",
      null,
    );
    // Lightbox trigger wraps the thumbnail.
    expect(
      screen.getByRole("button", { name: /open ready shot/i }),
    ).toBeTruthy();
    fireEvent.load(img);
    editor.destroy();
  });

  it("does not show the text formatting toolbar for an image selection", async () => {
    blobSrcState.value = {
      status: "ready",
      src: "blob:http://localhost/selected-png",
    };
    const editor = mountImageEditor({
      src: "images/selected.png",
      alt: "selected shot",
      attachmentHash: "selected",
      mediaType: "image/png",
    });
    renderWithQueryClient(
      <EditorContext.Provider value={{ editor }}>
        <EditorContent editor={editor} />
        <ArtifactToolbar
          editor={editor}
          className={undefined}
          scrollTarget={null}
          commentAction={null}
          sendToAction={null}
          suppressBubbleMenu={false}
          dock={null}
        />
      </EditorContext.Provider>,
    );

    editor.commands.setNodeSelection(0);

    await waitFor(() => {
      expect(
        screen.queryByRole("toolbar", {
          name: "Editor formatting",
          hidden: true,
        }),
      ).toBeNull();
    });
    editor.destroy();
  });

  it("renders SVG thumbnails with <img> and opens the shared sanitizer lightbox", async () => {
    blobSrcState.value = {
      status: "ready",
      src: "blob:http://localhost/ready-svg",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response("<svg xmlns='http://www.w3.org/2000/svg'></svg>", {
            status: 200,
            headers: { "Content-Type": "image/svg+xml" },
          }),
        ),
      ),
    );

    const editor = mountImageEditor({
      src: "images/icon.svg",
      alt: "icon",
      attachmentHash: "icon-hash",
      mediaType: "image/svg+xml",
    });
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <EditorContext.Provider value={{ editor }}>
          <EditorContent editor={editor} />
        </EditorContext.Provider>
      </QueryClientProvider>,
    );
    const img = await waitFor((): HTMLImageElement => {
      const found = container.querySelector("img");
      if (found === null) throw new Error("img not mounted");
      return found;
    });
    expect(img.tagName).toBe("IMG");
    expect(img.getAttribute("src")).toMatch(/^data:image\/svg\+xml;base64,/);
    // Thumbnail is an <img> (chat SVG policy). Lucide action icons may still
    // appear as decorative SVGs in the shared lightbox chrome.
    expect(container.querySelectorAll("img")).toHaveLength(1);
    expect(useAttachmentBlobSrcMock).toHaveBeenCalledWith(
      "icon-hash",
      "image/svg+xml",
      null,
    );

    fireEvent.click(screen.getByRole("button", { name: /open icon/i }));
    // Shared SVG lightbox loads through the sanitizer path (not a raw <img>).
    expect(await screen.findByLabelText(/loading svg/i)).toBeTruthy();
    await waitFor(() => {
      const calls = vi.mocked(fetch).mock.calls;
      expect(calls.length).toBeGreaterThan(0);
      const [url, init] = calls[0] as [
        RequestInfo | URL,
        RequestInit | undefined,
      ];
      expect(url).toBe("blob:http://localhost/ready-svg");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    });
    editor.destroy();
  });
});

async function openImagePage(
  attrs: {
    readonly href: string | null;
    readonly alt: string;
    readonly mediaType?: string;
  },
  editable: boolean,
) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  const image = new Y.XmlElement("image");
  image.setAttribute("src", "images/a.png");
  image.setAttribute("alt", attrs.alt);
  image.setAttribute("attachmentHash", "hash");
  image.setAttribute("mediaType", attrs.mediaType ?? "image/png");
  if (attrs.href !== null) image.setAttribute("href", attrs.href);
  const paragraph = new Y.XmlElement("paragraph");
  const after = new Y.XmlText("After");
  paragraph.insert(0, [after]);
  fragment.insert(0, [image, paragraph]);
  const update = vi.fn();
  doc.on("update", update);
  const editor = createEditor(doc, editable);
  const openLink = vi.fn();
  const client = new QueryClient();
  const page = (writable: boolean) => (
    <QueryClientProvider client={client}>
      <EditorContent editor={editor} />
      <ArtifactLinkPopover
        editor={editor}
        editable={writable}
        scrollContainer={null}
        openLink={openLink}
        onOpenChange={() => undefined}
      />
    </QueryClientProvider>
  );
  const view = render(page(editable));
  onTestFinished(() => editor.destroy());
  await screen.findByText("After");
  return {
    editor,
    fragment,
    image,
    after,
    openLink,
    update,
    changeMode: (writable: boolean) => {
      act(() => setArtifactEditorEditable(editor, writable));
      view.rerender(page(writable));
      act(() => {
        expect(flushEditorDOM(editor.view)).toBe(true);
      });
    },
  };
}

describe("linked page images", () => {
  it("opens the picture itself in the editor with the activating mouse button and modifiers", async () => {
    blobSrcState.value = { status: "ready", src: "blob:http://localhost/map" };
    const url = "https://example.com/map";
    const { openLink, update } = await openImagePage(
      { href: url, alt: "Map" },
      true,
    );
    const image = screen.getByRole("img", { name: "Map" });
    fireEvent.load(image);
    const link = screen.getByRole("link", { name: "Map" });
    expect(link.hasAttribute("href")).toBe(false);
    expect(screen.queryByRole("button", { name: "Open Map" })).toBeNull();
    const download = screen.getByRole("button", { name: "Download image" });
    const action = vi
      .spyOn(imageActions, "performImageAction")
      .mockResolvedValue(undefined);
    onTestFinished(() => {
      action.mockRestore();
    });
    fireEvent.click(download);
    await waitFor(() =>
      expect(action).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "download",
          src: "blob:http://localhost/map",
        }),
      ),
    );
    fireEvent.click(image, { shiftKey: true });
    expect(openLink).not.toHaveBeenCalled();
    fireEvent.click(image);
    fireEvent.click(image, { metaKey: true });
    fireEvent.click(image, { ctrlKey: true });
    fireEvent(image, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    const external = { kind: "external", url };
    expect(openLink.mock.calls).toEqual([
      [
        external,
        expect.objectContaining({ button: 0, ctrlKey: false, metaKey: false }),
      ],
      [external, expect.objectContaining({ metaKey: true })],
      [external, expect.objectContaining({ ctrlKey: true })],
      [external, expect.objectContaining({ button: 1 })],
    ]);
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: "loading", src: null }, "Loading image…"],
    [{ status: "unavailable", src: null }, "Image unavailable"],
    [
      { status: "computer-offline", src: null, message: COMPUTER_OFFLINE },
      COMPUTER_OFFLINE,
    ],
  ] as const)(
    "keeps the viewer link reachable during %s",
    async (state, message) => {
      blobSrcState.value = state;
      const href = "../Next%20Page.md";
      const { openLink } = await openImagePage({ href, alt: "" }, false);
      const link = screen.getByRole("link", { name: href });
      expect(link.tabIndex).toBe(0);
      expect(link.hasAttribute("href")).toBe(false);
      fireEvent.click(screen.getByText(message));
      expect(fireEvent.keyDown(link, { key: "Enter" })).toBe(false);
      expect(openLink).toHaveBeenCalledTimes(2);
      expect(openLink).toHaveBeenCalledWith(
        { kind: "file", path: "../Next Page.md", line: null, col: null },
        expect.anything(),
      );
    },
  );

  it("keeps native fragment navigation only in a viewer without writing to the open page", async () => {
    const { changeMode, update, openLink } = await openImagePage(
      { href: "#section", alt: "Section" },
      false,
    );
    const link = screen.getByRole("link", { name: "Section" });
    expect(link.getAttribute("href")).toBe("#section");
    changeMode(true);
    expect(link.hasAttribute("href")).toBe(false);
    expect(link.hasAttribute("tabindex")).toBe(false);
    fireEvent.click(link);
    changeMode(false);
    expect(screen.getByRole("link")).toBe(link);
    expect(link.getAttribute("href")).toBe("#section");
    expect(link.tabIndex).toBe(0);
    expect(fireEvent.keyDown(link, { key: "Enter" })).toBe(true);
    expect(openLink).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("cancels a stale native fragment when a peer removes the link before React redraws", async () => {
    const { image, openLink } = await openImagePage(
      { href: "#old", alt: "Map" },
      false,
    );
    const link = screen.getByRole("link");
    act(() => {
      image.removeAttribute("href");
      expect(link.getAttribute("href")).toBe("#old");
      expect(fireEvent.click(link)).toBe(false);
    });
    expect(openLink).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("link")).toBeNull());
  });

  it("keeps viewer Enter on the link when a sanitized SVG replaces its placeholder", async () => {
    const request = Promise.withResolvers<Response>();
    blobSrcState.value = {
      status: "ready",
      src: "blob:http://localhost/badge",
    };
    vi.stubGlobal("fetch", () => request.promise);
    const { openLink } = await openImagePage(
      {
        href: "https://badge.example",
        alt: "Build",
        mediaType: "image/svg+xml",
      },
      false,
    );
    screen.getByRole("link", { name: "Build" }).focus();
    request.resolve(
      new Response("<svg xmlns='http://www.w3.org/2000/svg'></svg>"),
    );
    const badge = await screen.findByRole("img", { name: "Build" });
    expect(badge.getAttribute("src")).toMatch(/^data:image\/svg\+xml;base64,/);
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Enter",
    });
    expect(openLink).toHaveBeenCalledWith(
      { kind: "external", url: "https://badge.example" },
      expect.anything(),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("uses the current image address through a peer edit, separately from neighboring text", async () => {
    const { image, after, openLink } = await openImagePage(
      { href: "https://old.example", alt: "Map" },
      true,
    );
    const link = screen.getByRole("link", { name: "Map" });
    act(() => {
      after.format(0, after.length, { link: { href: "https://text.example" } });
    });
    act(() => {
      image.setAttribute("href", "https://current.example");
      fireEvent.click(link);
    });
    fireEvent.click(screen.getByText("After"));
    expect(openLink.mock.calls).toEqual([
      [{ kind: "external", url: "https://current.example" }, expect.anything()],
      [{ kind: "external", url: "https://text.example" }, expect.anything()],
    ]);
  });

  it("keeps viewer Enter on the link when decoding fails", async () => {
    blobSrcState.value = {
      status: "ready",
      src: "blob:http://localhost/broken",
    };
    const { openLink } = await openImagePage(
      { href: "mailto:map@example.org", alt: "Map" },
      false,
    );
    screen.getByRole("link").focus();
    fireEvent.error(screen.getByRole("img"));
    expect(screen.getByText("Couldn't display this image.")).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Enter",
    });
    expect(openLink).toHaveBeenCalledWith(
      { kind: "external", url: "mailto:map@example.org" },
      expect.anything(),
    );
  });

  it.each(["javascript:alert(1)", "data:text/html,hello"])(
    "suppresses %s on click and Enter",
    async (href) => {
      const { openLink } = await openImagePage({ href, alt: "Map" }, false);
      const link = screen.getByRole("link");
      expect(link.hasAttribute("href")).toBe(false);
      expect(fireEvent.click(link)).toBe(false);
      expect(fireEvent.keyDown(link, { key: "Enter" })).toBe(false);
      expect(openLink).not.toHaveBeenCalled();
    },
  );

  it("keeps both addresses and escapes table pipes once in export and copy", async () => {
    const { editor, fragment } = await openImagePage(
      { href: "a", alt: "" },
      true,
    );
    const first = {
      type: "image",
      attrs: { alt: "", src: "a.png", href: "https://a.example" },
    };
    const second = {
      type: "image",
      attrs: { alt: "B", src: "b.png", href: "../b.md" },
    };
    const cell = {
      type: "image",
      attrs: {
        alt: "C|D",
        src: "c|d.png",
        href: "../c|d.md",
        title: "C|D",
        linkTitle: "Visit|C",
      },
    };
    act(() => {
      editor.commands.setContent({
        type: "doc",
        content: [
          first,
          second,
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: [{ type: "tableHeader", content: [cell] }],
              },
            ],
          },
          { type: "paragraph", content: [{ type: "text", text: "After" }] },
        ],
      });
      editor.commands.selectAll();
    });
    const markdown = serializeArtifactMarkdown(fragment);
    expect(markdown).toContain(
      "[![](a.png)](https://a.example)\n\n[![B](b.png)](../b.md)",
    );
    expect(markdown).toContain(
      '[![C\\|D](c\\|d.png "C\\|D")](../c\\|d.md "Visit\\|C")',
    );
    expect(
      editor.view.serializeForClipboard(editor.state.selection.content()).text,
    ).toBe(markdown);
  });

  it.each([
    [null, '![Map](images/a.png "Harbor \\"A\\"")'],
    ["../map", '[![Map](images/a.png "Harbor \\"A\\"")](../map "Open")'],
  ] as const)(
    "copies hidden picture titles after a sibling edit (href %s)",
    async (href, expected) => {
      const { editor, image, fragment } = await openImagePage(
        { href, alt: "Map" },
        true,
      );
      act(() => {
        image.setAttribute("title", 'Harbor "A"');
        if (href !== null) image.setAttribute("linkTitle", "Open");
      });
      act(() => {
        editor.commands.insertContentAt(2, "Edited ");
        editor.commands.setNodeSelection(0);
      });
      expect(serializeArtifactMarkdown(fragment)).toBe(
        expected + "\n\nEdited After",
      );
      expect(
        editor.view.serializeForClipboard(editor.state.selection.content())
          .text,
      ).toBe(expected);
      expect(editor.getHTML()).not.toContain("Harbor");
      expect(editor.getHTML()).not.toContain("Open");
    },
  );

  it.each([
    [null, "![Map](images/a.png)"],
    ["", "[![Map](images/a.png)]()"],
    ["../A (1).md", "[![Map](images/a.png)](<../A (1).md>)"],
  ] as const)(
    "exports and copies the image with href %s",
    async (href, expected) => {
      const { editor, fragment } = await openImagePage(
        { href, alt: "Map" },
        true,
      );
      expect(serializeArtifactMarkdown(fragment)).toBe(expected + "\n\nAfter");
      act(() => {
        editor.commands.setNodeSelection(0);
      });
      expect(
        editor.view.serializeForClipboard(editor.state.selection.content())
          .text,
      ).toBe(expected);
    },
  );
});
