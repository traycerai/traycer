import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

// Send, on the Start Page fixture with the create held by the spec
// (`?ack=held`) and, for the first test, the uploads held too (`&pending=1`).
// From the keydown of Enter, the page records in every animation frame whether
// each part of the task's real screen is the very node the first frame showed.

/** The parts of the real task screen, by the selector each is found with. */
const PARTS = {
  sidebar: '[data-testid="epic-sidebar-column"]',
  botRow: '[data-testid="task-panel-bot-row"]',
  tabStripItem: '[data-testid^="tab-item-"]',
  tileSlot: '[data-testid="tile-surface-slot"]',
  hostedRecord: '[data-testid^="stable-tile-surface-record-"]',
  surface: "[data-epic-surface]",
} as const;
type PartName = keyof typeof PARTS;

interface PartRecord {
  /** Frames (counted from the keydown) in which the part was absent. */
  absentFrames: number[];
  /** Frames in which the part was a different node from the first one seen. */
  replacedFrames: number[];
  firstSeen: number | null;
}

interface FrameRecord {
  frames: number;
  readonly parts: Record<PartName, PartRecord>;
  /** The header tab of the draft, as of the first frame. */
  draftTabNameAtFirstFrame: string | null;
  draftSurfaceVisibleAtFirstFrame: boolean | null;
  /** Per frame, aria-pressed of the Detailed view eye in the task's chat tile. */
  readonly detailedViewPressed: Array<string | null>;
  stopped: boolean;
}

declare global {
  interface Window {
    /** Per frame, the sources of the painted, loaded images in user bubbles. */
    __bubbleImages?: string[][];
    __instantTaskSend?: {
      readonly uploads: () => number;
      readonly released: () => boolean;
      readonly release: () => void;
      readonly resolveCreate: () => void;
      readonly failCreate: () => void;
      readonly reservation: () => {
        readonly draftId: string;
        readonly epicId: string;
        readonly chatId: string;
        readonly tabId: string;
        readonly state: "reserved" | "adopted";
      } | null;
      readonly requestsFor: (method: string, epicId: string) => number;
      readonly methodsFor: (ids: readonly string[]) => readonly string[];
      readonly headerTabName: (ref: string) => string | null;
    };
    __newTaskRealScreen?: {
      readonly created: () => { epicId: string; chatId: string } | null;
      readonly acknowledge: () => void;
      readonly answered: () => boolean;
      readonly claimsFor: (tabId: string, epicId: string) => number;
      readonly reserved: () => { epicId: string; tabId: string } | null;
      readonly grantOwnership: () => void;
      readonly deliverSnapshot: () => void;
    };
    __sendFrames?: FrameRecord;
  }
}

async function openDraftWithText(page: Page, text: string, query: string) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${fixture("new-draft-shortcut")}?${query}`);
  const editor = page.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type(text);
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  return editor;
}

/** From the keydown of Enter, a record per frame of every part's node identity. */
async function watchFramesFromEnter(
  page: Page,
  parts: Record<PartName, string>,
): Promise<void> {
  await page.evaluate((selectors) => {
    const names = Object.keys(selectors) as Array<keyof typeof selectors>;
    const empty = (): PartRecord => ({
      absentFrames: [],
      replacedFrames: [],
      firstSeen: null,
    });
    const record: FrameRecord = {
      frames: 0,
      parts: {
        sidebar: empty(),
        botRow: empty(),
        tabStripItem: empty(),
        tileSlot: empty(),
        hostedRecord: empty(),
        surface: empty(),
      },
      draftTabNameAtFirstFrame: null,
      draftSurfaceVisibleAtFirstFrame: null,
      detailedViewPressed: [],
      stopped: false,
    };
    window.__sendFrames = record;
    const handles = new Map<string, Element>();
    // A node that is mounted but not painted (opacity 0, hidden, no box) is absent.
    const painted = (element: Element): boolean => {
      for (
        let node: Element | null = element;
        node;
        node = node.parentElement
      ) {
        const style = getComputedStyle(node);
        if (
          style.opacity === "0" ||
          style.visibility === "hidden" ||
          style.display === "none"
        )
          return false;
      }
      const { width, height } = element.getBoundingClientRect();
      return width > 0 && height > 0;
    };
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter") return;
        // Sampled after the frame's layout and resize callbacks, so a part a
        // resize observer hides before paint is seen.
        const sample = (): void => {
          if (record.stopped) return;
          record.frames += 1;
          for (const name of names) {
            const node =
              Array.from(document.querySelectorAll(selectors[name])).find(
                painted,
              ) ?? null;
            const part = record.parts[name];
            const first = handles.get(name);
            if (node === null) {
              part.absentFrames.push(record.frames);
            } else if (first === undefined) {
              handles.set(name, node);
              part.firstSeen = record.frames;
            } else if (first !== node) {
              part.replacedFrames.push(record.frames);
            }
          }
          record.detailedViewPressed.push(
            document
              .querySelector(
                '[data-chat-pane] [data-testid="courier-detailed-view-toggle"]',
              )
              ?.getAttribute("aria-pressed") ?? null,
          );
          if (record.frames === 1) {
            const reservation = window.__instantTaskSend?.reservation() ?? null;
            if (reservation !== null) {
              record.draftTabNameAtFirstFrame =
                window.__instantTaskSend?.headerTabName(
                  `draft:${reservation.draftId}`,
                ) ?? null;
              record.draftSurfaceVisibleAtFirstFrame =
                document
                  .querySelector(
                    `[data-surface-ref="draft:${reservation.draftId}"]`,
                  )
                  ?.getAttribute("data-visible") === "true";
            }
          }
        };
        const watch = (): void => {
          if (record.stopped) return;
          const observer = new ResizeObserver(() => {
            observer.disconnect();
            sample();
          });
          observer.observe(document.documentElement);
          requestAnimationFrame(watch);
        };
        requestAnimationFrame(watch);
      },
      { once: true, capture: true },
    );
  }, parts);
}

async function stopRecording(page: Page): Promise<FrameRecord> {
  return page.evaluate(() => {
    if (window.__sendFrames === undefined)
      throw new Error("the frame record was never started");
    window.__sendFrames.stopped = true;
    return window.__sendFrames;
  });
}

/**
 * From now on, in every frame, the sources of the images a person sees in a
 * sent message's bubble: loaded, and painted with every ancestor (a live list
 * holds a row it has not laid out yet at opacity 0).
 */
async function recordBubbleImages(page: Page): Promise<void> {
  await page.evaluate(() => {
    const frames: string[][] = [];
    window.__bubbleImages = frames;
    const painted = (element: Element): boolean => {
      for (
        let node: Element | null = element;
        node;
        node = node.parentElement
      ) {
        const style = getComputedStyle(node);
        if (
          style.opacity === "0" ||
          style.visibility === "hidden" ||
          style.display === "none" ||
          node.hasAttribute("inert") ||
          node.getAttribute("aria-hidden") === "true"
        )
          return false;
      }
      const { width, height } = element.getBoundingClientRect();
      return width > 0 && height > 0;
    };
    const record = (): void => {
      frames.push(
        Array.from(
          document.querySelectorAll<HTMLImageElement>(
            "[data-user-message-display] img",
          ),
        )
          .filter((image) => painted(image) && image.naturalWidth > 0)
          .map((image) => image.currentSrc),
      );
    };
    // Sampled after the frame's layout and resize callbacks.
    const tick = (): void => {
      const observer = new ResizeObserver(() => {
        observer.disconnect();
        record();
      });
      observer.observe(document.documentElement);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function reservedIds(page: Page) {
  const reservation = await page.evaluate(() =>
    window.__instantTaskSend?.reservation(),
  );
  if (reservation === null || reservation === undefined)
    throw new Error("expected the Send's reservation");
  return reservation;
}

/** Ownership claims the window has made for a task's tab and epic. */
function claimsForTask(
  page: Page,
  task: { readonly tabId: string; readonly epicId: string },
): Promise<number> {
  return page.evaluate(
    (ids) => window.__newTaskRealScreen?.claimsFor(ids.tabId, ids.epicId) ?? -1,
    task,
  );
}

async function namesTheTask(page: Page): Promise<readonly string[]> {
  const reservation = await reservedIds(page);
  return page.evaluate(
    (ids) => window.__instantTaskSend?.methodsFor(ids) ?? [],
    [reservation.epicId, reservation.chatId, reservation.tabId],
  );
}

test("Send shows the real task screen from the frame after Enter, and every part of it is the same node from the press through the first snapshot", async ({
  page,
}, testInfo) => {
  // Keep this painted-frame claim independent of the task entrance motion.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const editor = await openDraftWithText(
    page,
    "Please inspect these images",
    "ack=held&pending=1&started=1",
  );

  // Four distinct PNGs go through the composer's paste ingestion, not a seeded
  // editor document. Chrome still handles the Enter below as keyboard input.
  for (const index of [0, 1, 2, 3]) {
    await editor.evaluate(async (element, color) => {
      const canvas = document.createElement("canvas");
      canvas.width = 8;
      canvas.height = 8;
      const context = canvas.getContext("2d");
      if (context === null) throw new Error("canvas context unavailable");
      context.fillStyle = `rgb(${String(color * 50)}, 80, 160)`;
      context.fillRect(0, 0, 8, 8);
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((value) => {
          if (value === null) reject(new Error("PNG encoding failed"));
          else resolve(value);
        }, "image/png");
      });
      const clipboard = new DataTransfer();
      clipboard.items.add(
        new File([blob], `image-${String(color)}.png`, { type: "image/png" }),
      );
      element.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: clipboard,
        }),
      );
    }, index);
  }
  await expect(
    page.locator('[data-visible="true"] button[aria-label^="Open "] img'),
  ).toHaveCount(4);
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  await expect
    .poll(() => page.evaluate(() => window.__instantTaskSend?.uploads() ?? 0))
    .toBeGreaterThan(0);

  const eye = page.locator(
    '[data-visible="true"] [data-testid="courier-detailed-view-toggle"]',
  );
  await expect(eye).toHaveAttribute("aria-pressed", "false");
  await eye.click();
  await expect(eye).toHaveAttribute("aria-pressed", "true");

  await watchFramesFromEnter(page, PARTS);
  await recordBubbleImages(page);
  await editor.click();
  await page.keyboard.press("Enter");
  await expect
    .poll(() => page.evaluate(() => window.__sendFrames?.frames ?? 0))
    .toBeGreaterThan(1);
  const reservation = await reservedIds(page);
  expect(reservation.state).toBe("reserved");
  await testInfo.attach("pending-task.png", {
    body: await page.screenshot(),
    contentType: "image/png",
  });

  // Uploads are held, so no create has gone out; the one thing the host hears
  // about the task is not allowed to be a stream either.
  expect(
    await page.evaluate(() => window.__newDraftShortcut?.createRequests()),
  ).toBe(0);
  expect(await namesTheTask(page)).toEqual([]);

  // The uploads finish and the create goes out, held: it is the only request
  // or stream that names the task.
  await page.evaluate(() => window.__instantTaskSend?.release());
  await expect
    .poll(() => page.evaluate(() => window.__newTaskRealScreen?.created()))
    .not.toBeNull();
  expect(await page.evaluate(() => window.__instantTaskSend?.uploads())).toBe(
    4,
  );
  expect(await namesTheTask(page)).toEqual(["epic.create"]);
  // The main process hears nothing of the task until its tab is placed.
  expect(await claimsForTask(page, reservation)).toBe(0);

  await nextFrames(page, 2);
  expect(await claimsForTask(page, reservation)).toBe(0);
  await page.evaluate(() => window.__newTaskRealScreen?.acknowledge());
  await expect
    .poll(() =>
      page.evaluate(
        (tabId) => window.__instantTaskSend?.headerTabName(`epic:${tabId}`),
        reservation.tabId,
      ),
    )
    .not.toBeNull();
  await nextFrames(page, 2);
  await expect.poll(() => claimsForTask(page, reservation)).toBe(1);
  await page.evaluate(() => window.__newTaskRealScreen?.grantOwnership());
  await expect(page.getByTestId("epic-shell")).toHaveAttribute(
    "data-session-ready",
    "true",
  );
  await nextFrames(page, 2);
  await page.evaluate(() => window.__newTaskRealScreen?.deliverSnapshot());
  await expect(page.getByTestId("task-panel-bot-row")).toContainText(
    "Inspect project",
  );
  await nextFrames(page, 2);

  // The chat's own snapshot, with the sent message in it, swaps the handoff's
  // rows for the live list while its image reads are never answered.
  await expect
    .poll(() => page.evaluate(() => window.__newTaskChat?.transport() ?? []))
    .toContain("stream:chat.subscribe");
  await page.evaluate(() => window.__newTaskChat?.deliverChatSnapshot());
  await nextFrames(page, 10);
  expect(
    await page.evaluate(
      (epicId) =>
        window.__instantTaskSend?.requestsFor(
          "epic.readChatAttachment",
          epicId,
        ),
      reservation.epicId,
    ),
  ).toBeGreaterThan(0);
  const bubbleImages = await page.evaluate(() => window.__bubbleImages ?? []);
  const drawn = bubbleImages.findIndex((sources) => sources.length > 0);
  expect(drawn).toBeGreaterThanOrEqual(0);
  const thumbnails = bubbleImages[drawn];
  expect(thumbnails).toHaveLength(4);
  // Every frame from the first one that draws them, through the swap.
  expect(bubbleImages.length - drawn).toBeGreaterThan(10);
  bubbleImages.slice(drawn).forEach((sources, index) => {
    expect(sources, `thumbnails in frame ${String(drawn + index)}`).toEqual(
      thumbnails,
    );
  });

  const record = await stopRecording(page);
  expect(new Set(record.detailedViewPressed)).toEqual(new Set(["true"]));
  expect(record.draftTabNameAtFirstFrame).toBe("Untitled task");
  expect(record.draftSurfaceVisibleAtFirstFrame).toBe(false);
  for (const name of Object.keys(PARTS) as PartName[]) {
    const part = record.parts[name];
    // Drawn in the first frame after Enter, and never absent or swapped for
    // another node until the snapshot has been delivered.
    expect(part.firstSeen, `${name} first drawn`).toBe(1);
    expect(part.absentFrames, `${name} absent in frames`).toEqual([]);
    expect(part.replacedFrames, `${name} replaced in frames`).toEqual([]);
  }
});

test("a refused create brings the draft back with its text and a Retry that sends it again", async ({
  page,
}) => {
  const editor = await openDraftWithText(
    page,
    "A task that is refused",
    "pending=1",
  );
  await editor.click();
  await page.keyboard.press("Enter");
  await expect
    .poll(() =>
      page.evaluate(() => window.__newDraftShortcut?.createRequests()),
    )
    .toBe(1);
  const reservation = await page.evaluate(() =>
    window.__instantTaskSend?.reservation(),
  );
  if (reservation === null || reservation === undefined)
    throw new Error("expected the Send's reservation");
  await expect(
    page.locator(`[data-epic-surface="${reservation.tabId}"]`),
  ).toBeVisible();

  await page.evaluate(() => window.__instantTaskSend?.failCreate());

  const draftSurface = `draft:${reservation.draftId}`;
  await expect(
    page.locator(
      `[data-surface-ref="${draftSurface}"][data-visible="true"] [data-testid="composer-editor"]`,
    ),
  ).toContainText("A task that is refused");
  await expect(
    page.locator(`[data-epic-surface="${reservation.tabId}"]`),
  ).toHaveCount(0);
  expect(
    await page.evaluate(() => window.__instantTaskSend?.reservation()),
  ).toBeNull();
  const restoredLabel = await page.evaluate(
    (ref) => window.__instantTaskSend?.headerTabName(ref) ?? null,
    draftSurface,
  );
  expect(restoredLabel, "the restored draft has a tab label").not.toBeNull();
  expect(restoredLabel).not.toBe("Untitled task");

  await page.getByRole("button", { name: "Retry" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => window.__newDraftShortcut?.createRequests()),
    )
    .toBe(2);
  const created = await page.evaluate(
    () => window.__newDraftShortcut?.createdMessages() ?? [],
  );
  expect(created[1]).toBe("A task that is refused");
  await expect
    .poll(() =>
      page.evaluate(() => window.__instantTaskSend?.reservation()?.state),
    )
    .toBe("reserved");
});

const TASK_SURFACE_DEV_PATH = "/src/components/epic-tabs/epic-surface.tsx";
/** The bundled build writes every non-spec chunk here (`entryFileNames`). */
const BUNDLED_SCRIPT_PATH = /\/assets\/[^/]+\.js$/;
/** The folder the preview server serves (`vite.browser-tests.config.ts`). */
const BUNDLE_DIR = fileURLToPath(
  new URL(
    `../node_modules/.vite/browser-tests-${process.env.BROWSER_TESTS_PORT ?? "4178"}-dist`,
    import.meta.url,
  ),
);
/**
 * Both are JSX props of the task surface's root element, so they sit in the
 * chunk that holds `EpicSurface` and are not in the selector strings other
 * modules build (`[data-epic-surface="..."]`).
 */
const TASK_SURFACE_CODE_MARKERS = [
  /["']data-shell-sheet["']\s*:\s*["']task["']/,
  /["']data-epic-surface["']\s*:/,
];
/** The preview server bundles the task surface into a shared JS chunk. */
async function holdTaskSurfaceCode(page: Page, held: Promise<void>) {
  let requested = false;
  await page.route(
    (url) =>
      url.pathname.endsWith(TASK_SURFACE_DEV_PATH) ||
      BUNDLED_SCRIPT_PATH.test(url.pathname),
    async (route) => {
      if (
        new URL(route.request().url()).pathname.endsWith(TASK_SURFACE_DEV_PATH)
      ) {
        requested = true;
        await held;
        await route.continue();
        return;
      }
      // Every script of the page passes here, so it is read from the build and
      // not asked of the preview server. Asking took longer than the wait for
      // the task surface allows on a busy machine, and a request that took a
      // connection the server was closing failed with "socket hang up".
      const body = await readFile(
        `${BUNDLE_DIR}${new URL(route.request().url()).pathname}`,
        "utf8",
      );
      if (TASK_SURFACE_CODE_MARKERS.every((marker) => marker.test(body))) {
        requested = true;
        await held;
      }
      await route.fulfill({ contentType: "text/javascript", body });
    },
  );
  return () => requested;
}

test("no composer editor can appear before the task surface's code is here, and a Send then shows the task in the frame after Enter", async ({
  page,
}) => {
  // The task surface's code is held in the server's response. The Start Page
  // imports it, so the Start Page cannot evaluate, let alone be typed in.
  const held = Promise.withResolvers<void>();
  try {
    const requested = await holdTaskSurfaceCode(page, held.promise);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${fixture("new-draft-shortcut")}?ack=held&pending=1`, {
      waitUntil: "commit",
    });
    await expect
      .poll(requested, {
        message:
          "the browser requested the task surface module or its bundled chunk",
        timeout: 15_000,
      })
      .toBe(true);
    await nextFrames(page, 4);
    await expect(page.locator('[data-testid="composer-editor"]')).toHaveCount(
      0,
    );

    held.resolve();
    const editor = page.locator(
      '[data-visible="true"] [data-testid="composer-editor"]',
    );
    await expect(editor).toBeVisible();
    await editor.click();
    await page.keyboard.type("A task whose code was slow");
    await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
    await watchFramesFromEnter(page, PARTS);
    await page.keyboard.press("Enter");
    await expect
      .poll(() => page.evaluate(() => window.__sendFrames?.frames ?? 0))
      .toBeGreaterThan(1);

    const record = await stopRecording(page);
    expect(record.parts.surface.firstSeen, "task surface first drawn").toBe(1);
    expect(record.parts.surface.absentFrames, "absent frames").toEqual([]);
    expect(record.parts.surface.replacedFrames, "replaced frames").toEqual([]);
  } finally {
    held.resolve();
  }
});
