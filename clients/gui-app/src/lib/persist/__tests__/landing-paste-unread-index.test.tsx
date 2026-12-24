import { putAndEnd } from "@/lib/composer/__tests__/ended-image-writes";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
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
import { isIndexFile } from "../../../../../desktop/src/electron-main/desktop-state/__tests__/desktop-state-test-support";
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
  attach: (attrs: readonly ImageAttachmentAttrs[]) => void,
): Promise<string> {
  const { useLandingComposerPaste } =
    await import("@/hooks/composer/use-landing-composer-paste");
  const inserted: ImageAttachmentAttrs[][] = [];
  const { handle } = makeHandle(inserted, []);
  const file = new File([PNG], "copied.png", { type: "image/png" });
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
    await waitFor(() => expect(inserted).toHaveLength(1));
    const hash = inserted[0]?.[0]?.hash;
    if (typeof hash !== "string")
      throw new Error("expected a stored image hash");
    return hash;
  } finally {
    view.unmount();
  }
}

async function checkBufferedImageBudget(draftId: string): Promise<void> {
  const { hasLandingImageBytes, releaseSession, startImageWrite } =
    await import("@/lib/composer/landing-image-store");
  const { LANDING_IMAGE_BUDGET_BYTES, reserveLandingImageBudget } =
    await import("@/lib/composer/landing-image-budget");
  const {
    holdPendingIngestImageHash,
    mintPendingIngestHolderId,
    releasePendingIngestImageHashes,
  } = await import("@/lib/composer/pending-ingest-image-roots");
  const reservation = reserveLandingImageBudget(draftId, [
    { hash: null, bytes: PNG.byteLength },
  ]);
  if (reservation === null) throw new Error("expected the first PNG admission");
  const holder = mintPendingIngestHolderId("composer-hash-ingest");
  try {
    const hash = await putAndEnd(startImageWrite(), PNG);
    holdPendingIngestImageHash(holder, hash);
    reservation.settleStored(0, hash);
    const remaining = reserveLandingImageBudget(draftId, [
      { hash: null, bytes: LANDING_IMAGE_BUDGET_BYTES - PNG.byteLength },
    ]);
    if (remaining === null)
      throw new Error("expected the buffered PNG to count once");
    try {
      expect(
        reserveLandingImageBudget(draftId, [{ hash: null, bytes: 1 }]),
      ).toBeNull();
    } finally {
      remaining.release();
    }
    releaseSession(hash);
    expect(hasLandingImageBytes(hash)).toBe(false);
  } finally {
    reservation.release();
    releasePendingIngestImageHashes(holder);
  }
}

it.each(["paste", "drop", "picker"] as const)(
  "keeps a PNG from %s on disk through a restart with the import index held",
  async (entry) => {
    const directory = await mkdtemp(join(tmpdir(), "traycer-paste-index-"));
    let readable = false;
    const fs = {
      ...nodeDesktopStateFs,
      readFile: (path: string) =>
        !readable && isIndexFile(path)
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
      const { draftId, hash, pendingFile } = await (async () => {
        try {
          const store = first.landing.useLandingDraftStore;
          const draftId = store.getState().createDraft(null);
          function draftContent(
            images: readonly ImageAttachmentAttrs[],
          ): JsonContent {
            return {
              type: "doc",
              content: [
                {
                  type: "paragraph",
                  content: [
                    text,
                    ...images.map((attrs) => ({
                      type: "imageAttachment",
                      attrs: { ...attrs },
                    })),
                  ],
                },
              ],
            };
          }
          const setImages = (attrs: readonly ImageAttachmentAttrs[]) =>
            store
              .getState()
              .setDraftContent(draftId, draftContent(attrs), null);
          setImages([]);
          const {
            LANDING_IMAGE_BUDGET_BYTES,
            landingLiveImageRootHashes,
            reserveLandingImageBudget,
          } = await import("@/lib/composer/landing-image-budget");
          expect(first.preferenceLedgerHeld()).toBe(true);
          expect(landingLiveImageRootHashes).toThrow(
            "The image roots could not be read",
          );
          if (entry === "paste") await checkBufferedImageBudget(draftId);
          const hash = await attachPng(entry, draftId, setImages);
          expect(
            store.getState().drafts.find(({ id }) => id === draftId)?.content,
          ).toMatchObject({
            content: [{ content: [text, { attrs: { hash } }] }],
          });
          const remaining = reserveLandingImageBudget(draftId, [
            { hash: null, bytes: LANDING_IMAGE_BUDGET_BYTES - PNG.byteLength },
          ]);
          if (remaining === null)
            throw new Error("the first PNG was double charged");
          try {
            expect(
              reserveLandingImageBudget(draftId, [{ hash: null, bytes: 1 }]),
            ).toBeNull();
          } finally {
            remaining.release();
          }
          await first.projection.flush();
          await first.windows.update(WINDOW_ID, {
            activeLandingDraftId: draftId,
            activeRoute: "/draft/" + draftId,
          });
          await first.disk.flush();
          const pending = (await readdir(first.images.directory)).filter(
            (name) => name.startsWith(hash),
          );
          expect(pending).toEqual([
            expect.stringMatching(new RegExp(`^${hash}\\.pending-index-`)),
          ]);
          const pendingFile = pending.at(0);
          if (pendingFile === undefined)
            throw new Error("expected a pending image");
          const markers = (await readdir(directory)).filter((name) =>
            name.startsWith("pending-index-"),
          );
          expect(markers).toHaveLength(2);
          expect(markers).toContain(pendingFile.slice(hash.length + 1));
          expect(
            await readFile(join(first.images.directory, pendingFile)),
          ).toEqual(Buffer.from(PNG));
          return { draftId, hash, pendingFile };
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
          await readFile(join(second.images.directory, pendingFile)),
        ).toEqual(Buffer.from(PNG));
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
        ).toMatchObject({
          content: [{ content: [text, { attrs: { hash } }] }],
        });
        expect((await second.images.store.list()).images).toEqual([
          { hash, size: PNG.byteLength },
        ]);
        expect(await readdir(second.images.directory)).not.toContain(
          pendingFile,
        );
        await second.disk.flush();
        expect(
          (await readdir(directory)).filter((name) =>
            name.startsWith("pending-index-"),
          ),
        ).toEqual([]);
        expect(
          JSON.parse(await readFile(second.filePath, "utf8")),
        ).not.toHaveProperty("pendingLandingWrites");

        const { LANDING_IMAGE_BUDGET_BYTES, tryReserveLandingImageBudget } =
          await import("@/lib/composer/landing-image-budget");
        const { getImageBytes } =
          await import("@/lib/composer/landing-image-store");
        expect(await getImageBytes(hash)).toEqual(PNG);
        const full = tryReserveLandingImageBudget([
          { hash: null, bytes: LANDING_IMAGE_BUDGET_BYTES - PNG.byteLength },
        ]);
        if (full === null)
          throw new Error("the recovered image was double charged");
        expect(
          tryReserveLandingImageBudget([{ hash: null, bytes: 1 }]),
        ).toBeNull();
        full.release();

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
