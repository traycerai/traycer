import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ImageAttachmentAttrs } from "@/components/chat/composer/editor/extensions/image-attachment-extension";
import {
  makeHandle,
  NO_FILE_ROUTE,
  NO_MENTION_ROOTS,
  NOOP_FILE_DROPS,
} from "@/hooks/composer/__tests__/use-landing-composer-paste-test-helpers";
import { realDraftImagesMain } from "@/lib/composer/__tests__/real-draft-images-main";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import {
  launchDesktopDraftWindow,
  openSavedLandingWindows,
} from "./desktop-draft-window";

const WINDOW_ID = "window-1";
const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO9ZSKsAAAAASUVORK5CYII=",
    "base64",
  ),
);
const DRAFT_TEXT = "Keep this draft and image";

afterEach(() => {
  vi.restoreAllMocks();
});

async function openLanding(main: DesktopStateTestMain) {
  const images = await realDraftImagesMain(main.directory, main.service);
  const { disk, windows, filePath } = await openSavedLandingWindows(
    main,
    main.directory,
  );
  await launchDesktopDraftWindow(main, WINDOW_ID, images);
  // The real composer root reader refuses to read while the index is held.
  await import("@/stores/composer/composer-draft-store");
  const landing = await import("@/stores/home/landing-draft-store");
  const { preferenceLedgerHeld } =
    await import("@/lib/persist/preference-storage");
  const { createDesktopPerWindowProjectionBridge } =
    await import("@/lib/windows/per-window-projection-debounce");
  const projection = createDesktopPerWindowProjectionBridge({
    update: (patch) => windows.update(WINDOW_ID, patch),
  });
  landing.setLandingDraftDesktopProjectionBridge(projection);
  const syncLanding = () =>
    landing.applyLandingDraftDesktopProjection(
      windows.landingProjection(WINDOW_ID),
    );
  syncLanding();
  return {
    images,
    disk,
    windows,
    filePath,
    landing,
    projection,
    preferenceLedgerHeld,
    syncLanding,
    close: async () => {
      await projection.flush();
      await main.quit();
      projection.dispose();
      landing.setLandingDraftDesktopProjectionBridge(null);
      images.store.dispose();
    },
  };
}

async function attachPng(
  entry: "paste" | "drop" | "picker",
  draftId: string,
  mimeType: "image/png" | "image/bmp",
  attach: (attrs: readonly ImageAttachmentAttrs[]) => void,
): Promise<ImageAttachmentAttrs[][]> {
  const { useLandingComposerPaste } =
    await import("@/hooks/composer/use-landing-composer-paste");
  const { toast } = await import("sonner");
  const toastError = vi.spyOn(toast, "error");
  const inserted: ImageAttachmentAttrs[][] = [];
  const { handle } = makeHandle(inserted, []);
  const file = new File(
    [PNG],
    mimeType === "image/bmp" ? "copied.bmp" : "copied.png",
    { type: mimeType },
  );
  const transfer = {
    files: [file],
    items: [],
    types: ["Files"],
    getData: () => "",
  };
  function Composer() {
    const input = useLandingComposerPaste({
      editorRef: {
        current: {
          ...handle,
          insertImageAttachments: (attrs) => {
            inserted.push([...attrs]);
            attach(attrs);
          },
        },
      },
      draftId,
      disabled: false,
      fileDrops: NOOP_FILE_DROPS,
      mentionRoots: NO_MENTION_ROOTS,
      fileRoute: NO_FILE_ROUTE,
      pathsReachTarget: true,
    });
    return (
      <div onPaste={input.onPaste} onDrop={input.onDrop}>
        <button type="button" onClick={() => input.attachImageFiles([file])}>
          Attach
        </button>
      </div>
    );
  }
  const view = render(<Composer />);
  try {
    const picker = view.getByRole("button", { name: "Attach" });
    if (entry === "paste") fireEvent.paste(picker, { clipboardData: transfer });
    else if (entry === "drop")
      fireEvent.drop(picker, { dataTransfer: transfer });
    else fireEvent.click(picker);
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Couldn't attach the image.",
        expect.anything(),
      ),
    );
    expect(toastError).toHaveBeenCalledTimes(1);
    return inserted;
  } finally {
    view.unmount();
  }
}

it.each([
  ["paste", "image/png"],
  ["drop", "image/png"],
  ["picker", "image/png"],
  ["paste", "image/bmp"],
] as const)(
  "refuses %s of %s while the import index is unread and keeps the draft",
  async (entry, mimeType) => {
    const directory = await mkdtemp(join(tmpdir(), "traycer-paste-index-"));
    let readable = false;
    const fs = {
      ...nodeDesktopStateFs,
      readFile: (path: string) =>
        !readable && path === join(directory, "import.json")
          ? Promise.reject(
              Object.assign(new Error("unreadable index"), { code: "EACCES" }),
            )
          : nodeDesktopStateFs.readFile(path),
    };
    const createMain = () =>
      DesktopStateTestMain.createIn(
        directory,
        new DesktopStateTestAuthSession(),
        fs,
      );
    vi.stubGlobal(
      "URL",
      class extends URL {
        static override createObjectURL(): string {
          return "blob:pending-png";
        }
        static override revokeObjectURL(): void {}
      },
    );
    try {
      const main = await createMain();
      const first = await openLanding(main);
      const text = { type: "text", text: DRAFT_TEXT };
      const { draftId } = await (async () => {
        try {
          const store = first.landing.useLandingDraftStore;
          const draftId = store.getState().createDraft(null);
          function draftContent(): JsonContent {
            return {
              type: "doc",
              content: [
                {
                  type: "paragraph",
                  content: [text],
                },
              ],
            };
          }
          act(() =>
            store.getState().setDraftContent(draftId, draftContent(), null),
          );
          expect(first.preferenceLedgerHeld()).toBe(true);
          const inserted = await attachPng(
            entry,
            draftId,
            mimeType,
            () => undefined,
          );
          expect(inserted).toEqual([]);
          expect(first.images.answered.puts).toBe(0);
          expect(
            store.getState().drafts.find(({ id }) => id === draftId)?.content,
          ).toEqual(draftContent());
          await first.projection.flush();
          await first.windows.update(WINDOW_ID, {
            activeLandingDraftId: draftId,
            activeRoute: "/draft/" + draftId,
          });
          await first.disk.flush();
          expect(
            (await readdir(first.images.directory)).filter(
              (name) => name !== "cleared.json",
            ),
          ).toEqual([]);
          return { draftId };
        } finally {
          await first.close();
        }
      })();

      const restarted = await createMain();
      const second = await openLanding(restarted);
      try {
        expect(second.preferenceLedgerHeld()).toBe(true);
        expect(second.windows.landingProjection(WINDOW_ID)).toMatchObject({
          landingDrafts: [],
          pendingLandingDraftId: draftId,
        });
        await expect(
          restarted.service.clear({ requestId: "clear-held-image" }),
        ).rejects.toThrow(
          "desktop state cannot save retired keys; not cleared",
        );
        expect(
          second.windows.landingProjection(WINDOW_ID).pendingLandingDraftId,
        ).toBe(draftId);

        readable = true;
        await restarted.flush();
        await second.images.store.clearCompleted();
        second.syncLanding();
        expect(second.preferenceLedgerHeld()).toBe(false);
        expect(
          second.landing.useLandingDraftStore
            .getState()
            .drafts.find(({ id }) => id === draftId)?.content,
        ).toEqual({
          type: "doc",
          content: [{ type: "paragraph", content: [text] }],
        });
        expect((await second.images.store.list()).images).toEqual([]);
        await second.disk.flush();
        expect(
          (await readdir(directory)).filter((name) =>
            name.startsWith("pending-index-"),
          ),
        ).toEqual([]);
        expect(
          JSON.parse(await readFile(second.filePath, "utf8")),
        ).not.toHaveProperty("pendingLandingWrites");

        await act(async () => {
          await restarted.service.clear({ requestId: "clear-recovered-image" });
          await second.images.store.clearCompleted();
        });
        expect((await second.images.store.list()).images).toEqual([]);
        expect(
          second.windows.landingProjection(WINDOW_ID).landingDrafts,
        ).toEqual([]);
      } finally {
        await second.close();
      }
    } finally {
      vi.unstubAllGlobals();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
