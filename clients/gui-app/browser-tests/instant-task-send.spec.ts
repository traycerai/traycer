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
  stopped: boolean;
}

/** What the Start Page's slot showed in each frame since the keydown of Enter. */
interface SlotFrames {
  frames: number;
  /** Frames showing neither the draft's composer nor the task's surface. */
  emptyFrames: number[];
  sawDraft: boolean;
  sawTask: boolean;
  stopped: boolean;
}

declare global {
  interface Window {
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
      readonly taskSurfaceLoaded: () => Promise<void>;
    };
    __sendFrames?: FrameRecord;
    __slotFrames?: SlotFrames;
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
      stopped: false,
    };
    window.__sendFrames = record;
    const handles = new Map<string, Element>();
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter") return;
        const watch = (): void => {
          if (record.stopped) return;
          record.frames += 1;
          for (const name of names) {
            const node = document.querySelector(selectors[name]);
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

/** From the keydown of Enter, records what the slot shows in every frame. */
function watchSlotFromEnter(page: Page): Promise<void> {
  return page.evaluate(() => {
    const record: SlotFrames = {
      frames: 0,
      emptyFrames: [],
      sawDraft: false,
      sawTask: false,
      stopped: false,
    };
    window.__slotFrames = record;
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter") return;
        const watch = (): void => {
          if (record.stopped) return;
          record.frames += 1;
          const draft =
            document.querySelector(
              '[data-visible="true"] [data-testid="composer-editor"]',
            ) !== null;
          const task =
            document.querySelector(
              '[data-visible="true"] [data-epic-surface], [data-visible="true"][data-epic-surface]',
            ) !== null;
          record.sawDraft ||= draft;
          record.sawTask ||= task;
          if (!draft && !task) record.emptyFrames.push(record.frames);
          requestAnimationFrame(watch);
        };
        requestAnimationFrame(watch);
      },
      { once: true, capture: true },
    );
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
  const editor = await openDraftWithText(
    page,
    "Please inspect these images",
    "ack=held&pending=1",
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

  await page.evaluate(() => window.__newTaskRealScreen?.taskSurfaceLoaded());
  await watchFramesFromEnter(page, PARTS);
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

  const record = await stopRecording(page);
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
  expect(
    await page.evaluate(
      (ref) => window.__instantTaskSend?.headerTabName(ref),
      draftSurface,
    ),
  ).not.toBe("Untitled task");

  await page.getByRole("button", { name: "Retry" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => window.__newDraftShortcut?.createRequests()),
    )
    .toBe(2);
  await expect
    .poll(() =>
      page.evaluate(() => window.__instantTaskSend?.reservation()?.state),
    )
    .toBe("reserved");
});

test("a create answered before the task surface's code arrives keeps the draft in its slot until it does, and no frame shows an empty slot", async ({
  page,
}) => {
  // The task surface's module is held in the dev server until the test
  // releases it, so the answer comes first and the code second.
  const code = Promise.withResolvers<void>();
  await page.route("**/src/components/epic-tabs/epic-surface.tsx*", (route) =>
    code.promise.then(() => route.continue()),
  );
  const editor = await openDraftWithText(
    page,
    "A task whose code is slow",
    "ack=held&pending=1",
  );
  await watchSlotFromEnter(page);
  await editor.click();
  await page.keyboard.press("Enter");
  await expect
    .poll(() => page.evaluate(() => window.__newTaskRealScreen?.created()))
    .not.toBeNull();
  const reservation = await reservedIds(page);
  const draftSurface = `[data-surface-ref="draft:${reservation.draftId}"][data-visible="true"]`;
  const taskSurface = page.locator(
    `[data-epic-surface="${reservation.tabId}"]`,
  );

  // The press hold: the task cannot draw yet, so the draft keeps the slot.
  await expect(
    page.locator(`${draftSurface} [data-testid="composer-editor"]`),
  ).toBeVisible();
  await expect(taskSurface).toHaveCount(0);

  await page.evaluate(() => window.__newTaskRealScreen?.acknowledge());
  await expect
    .poll(() => page.evaluate(() => window.__newTaskRealScreen?.answered()))
    .toBe(true);
  await nextFrames(page, 4);

  // Answered, and still the draft's slot: nothing is placed.
  expect(
    await page.evaluate(() => window.__instantTaskSend?.reservation()?.state),
  ).toBe("reserved");
  expect(
    await page.evaluate(
      (ref) => window.__instantTaskSend?.headerTabName(ref),
      `draft:${reservation.draftId}`,
    ),
  ).not.toBeNull();
  await expect(
    page.locator(`${draftSurface} [data-testid="composer-editor"]`),
  ).toBeVisible();
  await expect(taskSurface).toHaveCount(0);
  expect(await claimsForTask(page, reservation)).toBe(0);

  // The code arrives second, and the task takes the slot.
  code.resolve();
  await expect(taskSurface).toBeVisible();
  await expect.poll(() => claimsForTask(page, reservation)).toBe(1);
  await page.evaluate(() => window.__newTaskRealScreen?.grantOwnership());
  await expect(page.getByTestId("epic-shell")).toHaveAttribute(
    "data-session-ready",
    "true",
  );
  await page.evaluate(() => window.__newTaskRealScreen?.deliverSnapshot());
  await expect(page.getByTestId("task-panel-bot-row")).toContainText(
    "Inspect project",
  );
  await nextFrames(page, 2);

  const frames = await page.evaluate(() => {
    if (window.__slotFrames === undefined)
      throw new Error("the slot record was never started");
    window.__slotFrames.stopped = true;
    return window.__slotFrames;
  });
  expect(frames.sawDraft, "the draft held the slot").toBe(true);
  expect(frames.sawTask, "the task took the slot").toBe(true);
  expect(frames.emptyFrames, "frames with an empty slot").toEqual([]);
});
