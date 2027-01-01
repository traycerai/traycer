import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UserMessageAttachmentGallery } from "@/components/chat/user-message-attachment-gallery";
import { OpeningBotContext } from "@/components/courier/use-courier-chat";
import {
  sessionImageBytes,
  sessionObjectUrl,
} from "@/lib/composer/landing-image-store";
import { useChatAttachmentBlobSrc } from "@/lib/attachments/use-attachment-blob-src";

vi.mock(
  "@/lib/attachments/use-attachment-blob-src",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/lib/attachments/use-attachment-blob-src")
    >()),
    useChatAttachmentBlobSrc: vi.fn(),
  }),
);

vi.mock("@/lib/composer/landing-image-store", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/composer/landing-image-store")
  >()),
  sessionObjectUrl: vi.fn(),
  sessionImageBytes: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const IMAGE_HASHES = ["hash-a", "hash-b", "hash-c"];

function srcForHash(hash: string): string {
  return `data:image/png;base64,${hash}`;
}

function threeImageAttachments() {
  return IMAGE_HASHES.map((hash) => ({
    kind: "image" as const,
    hash,
    mediaType: "image/png",
    dataUrl: null,
    name: `${hash}.png`,
    size: 128,
  }));
}

const PNG_MAGIC_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

function renderGallery(ui: ReactElement): void {
  render(
    <QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>,
  );
}

function shownImageSrc(): string | null {
  return within(screen.getByRole("dialog"))
    .getByRole("img")
    .getAttribute("src");
}

describe("UserMessageAttachmentGallery", () => {
  it("steps through the images attached together and returns focus to the last one shown", async () => {
    vi.mocked(useChatAttachmentBlobSrc).mockImplementation((hash) => ({
      status: "ready",
      src: srcForHash(hash ?? ""),
      mediaType: "image/png",
    }));
    renderGallery(
      <UserMessageAttachmentGallery
        align="end"
        browserAnnotations={undefined}
        annotationsFindUnitId={null}
        prQuotes={null}
        attachments={threeImageAttachments()}
      />,
    );

    // A keyboard user tabbed onto the thumbnail before activating it.
    const secondThumb = screen.getByRole("button", { name: /^Open Image#2/ });
    secondThumb.focus();
    fireEvent.click(secondThumb);

    expect(
      await screen.findByRole("status", { name: "Image 2 of 3" }),
    ).toBeTruthy();
    expect(shownImageSrc()).toBe(srcForHash("hash-b"));

    fireEvent.click(screen.getByRole("button", { name: "Next image" }));

    expect(screen.getByRole("status", { name: "Image 3 of 3" })).toBeTruthy();
    expect(shownImageSrc()).toBe(srcForHash("hash-c"));
    expect(
      screen
        .getByRole("button", { name: "Next image" })
        .hasAttribute("disabled"),
    ).toBe(true);

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowLeft" });

    expect(screen.getByRole("status", { name: "Image 2 of 3" })).toBeTruthy();
    expect(shownImageSrc()).toBe(srcForHash("hash-b"));

    fireEvent.click(screen.getByRole("button", { name: "Next image" }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: /^Open Image#3/ }),
      );
    });
  });

  it("returns focus to where it was when a mouse click opened the viewer", async () => {
    vi.mocked(useChatAttachmentBlobSrc).mockImplementation((hash) => ({
      status: "ready",
      src: srcForHash(hash ?? ""),
      mediaType: "image/png",
    }));
    renderGallery(
      <>
        <button type="button">Outside</button>
        <UserMessageAttachmentGallery
          align="end"
          browserAnnotations={undefined}
          annotationsFindUnitId={null}
          prQuotes={null}
          attachments={threeImageAttachments()}
        />
      </>,
    );
    const outside = screen.getByRole("button", { name: "Outside" });
    outside.focus();
    const thumb = screen.getByRole("button", { name: /^Open Image#2/ });
    // jsdom moves no focus on a press, so the press's own default is what
    // keeps focus off the thumbnail in a browser.
    const press = createEvent.mouseDown(thumb);
    fireEvent(thumb, press);
    expect(press.defaultPrevented).toBe(true);

    fireEvent.click(thumb);
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Next image" }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(document.activeElement).toBe(outside);
  });

  it("draws no navigation for a single image", async () => {
    vi.mocked(useChatAttachmentBlobSrc).mockReturnValue({
      status: "ready",
      src: srcForHash("hash-a"),
      mediaType: "image/png",
    });
    renderGallery(
      <UserMessageAttachmentGallery
        align="end"
        browserAnnotations={undefined}
        annotationsFindUnitId={null}
        prQuotes={null}
        attachments={threeImageAttachments().slice(0, 1)}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Open Image#1/ }));

    await screen.findByRole("dialog");
    expect(screen.queryByRole("button", { name: "Previous image" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Next image" })).toBeNull();
    expect(screen.queryByRole("status", { name: /^Image \d+ of/ })).toBeNull();
  });

  it("surfaces an unavailable image in both the thumbnail and dialog", async () => {
    vi.mocked(useChatAttachmentBlobSrc).mockReturnValue({
      status: "unavailable",
      src: null,
    });

    const { container } = render(
      <UserMessageAttachmentGallery
        align="end"
        browserAnnotations={undefined}
        annotationsFindUnitId={null}
        prQuotes={null}
        attachments={[
          {
            kind: "image",
            hash: "missing-hash",
            mediaType: "image/png",
            dataUrl: null,
            name: "missing.png",
            size: 128,
          },
        ]}
      />,
    );

    const trigger = screen.getByRole("button", {
      name: "Open Image#1: missing.png (image unavailable)",
    });
    expect(
      trigger.querySelector("[data-attachment-image-unavailable]"),
    ).not.toBeNull();
    expect(container.querySelector(".animate-pulse")).toBeNull();

    fireEvent.click(trigger);

    expect(await screen.findByText("Image unavailable")).not.toBeNull();
  });

  it("says that an image is loading in both the thumbnail and dialog", async () => {
    vi.mocked(useChatAttachmentBlobSrc).mockReturnValue({
      status: "loading",
      src: null,
    });
    renderGallery(
      <UserMessageAttachmentGallery
        align="end"
        browserAnnotations={undefined}
        annotationsFindUnitId={null}
        prQuotes={null}
        attachments={threeImageAttachments().slice(0, 1)}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Open Image#1: hash-a.png (loading image…)",
      }),
    );

    expect(await screen.findByText("Loading image…")).not.toBeNull();
    expect(screen.queryByText("Image unavailable")).toBeNull();
  });

  it("says that the image's computer is offline in both the thumbnail and dialog", async () => {
    const message = `"Ada's Mac" is offline. This image loads when it's back online.`;
    vi.mocked(useChatAttachmentBlobSrc).mockReturnValue({
      status: "computer-offline",
      src: null,
      message,
    });
    renderGallery(
      <UserMessageAttachmentGallery
        align="end"
        browserAnnotations={undefined}
        annotationsFindUnitId={null}
        prQuotes={null}
        attachments={threeImageAttachments().slice(0, 1)}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: `Open Image#1: hash-a.png (${message})`,
      }),
    );

    expect(await screen.findByText(message)).not.toBeNull();
    expect(screen.queryByText("Image unavailable")).toBeNull();
  });

  describe("an opening image whose chat read has not answered", () => {
    function renderOpeningGallery(previewUrl: string): void {
      renderGallery(
        <OpeningBotContext.Provider
          value={{
            chatId: "chat-1",
            hostId: "host-1",
            previews: {
              messageId: "message-first",
              urls: new Map([["hash-a", previewUrl]]),
            },
          }}
        >
          <UserMessageAttachmentGallery
            messageId="message-first"
            align="end"
            browserAnnotations={undefined}
            annotationsFindUnitId={null}
            prQuotes={null}
            attachments={threeImageAttachments().slice(0, 1)}
          />
        </OpeningBotContext.Provider>,
      );
    }

    it("opens the viewer on the thumbnail's preview when the session still holds it", async () => {
      vi.mocked(useChatAttachmentBlobSrc).mockReturnValue({
        status: "unavailable",
        src: null,
      });
      vi.mocked(sessionObjectUrl).mockReturnValue("blob:preview-a");
      vi.mocked(sessionImageBytes).mockReturnValue(PNG_MAGIC_BYTES);
      renderOpeningGallery("blob:preview-a");

      fireEvent.click(screen.getByRole("button", { name: /^Open Image#1/ }));

      await screen.findByRole("dialog");
      expect(shownImageSrc()).toBe("blob:preview-a");
    });

    it("does not open the viewer on a preview the session no longer holds", async () => {
      vi.mocked(useChatAttachmentBlobSrc).mockReturnValue({
        status: "unavailable",
        src: null,
      });
      vi.mocked(sessionObjectUrl).mockReturnValue("blob:preview-b");
      vi.mocked(sessionImageBytes).mockReturnValue(PNG_MAGIC_BYTES);
      renderOpeningGallery("blob:preview-a");

      fireEvent.click(
        screen.getByRole("button", {
          name: "Open Image#1: hash-a.png (image unavailable)",
        }),
      );

      expect(await screen.findByText("Image unavailable")).not.toBeNull();
      expect(within(screen.getByRole("dialog")).queryByRole("img")).toBeNull();
    });
  });
});
