import { expect, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames, type Point } from "./fixtures.ts";

// For the specs of an artifact on a phone, on the real phone tile
// (`src/__tests__/browser/phone-artifact-tile.tsx`). Its probe stands in for
// what a browser has no way to do: an iPhone's keyboard, which lies over the
// page, the phone's Back, and moving between the task's tiles.

export const PHONE = { width: 390, height: 844 };
export const SIDEWAYS = { width: 844, height: 390 };
/** An iPhone's keyboard, upright and on its side. */
export const KEYBOARD_PX = 336;
export const SIDEWAYS_KEYBOARD_PX = 208;

type Artifact = "pages" | "page" | "canvas";

interface ServedFile {
  readonly status: number;
  readonly mediaType: string;
  readonly base64: string;
}

interface PhoneArtifactWindow extends Window {
  __phoneArtifactProbe?: {
    readonly serve: (url: string) => Promise<ServedFile>;
    readonly keyboard: (heightPx: number) => void;
    readonly back: () => boolean;
    readonly showTile: (artifact: string) => void;
    readonly addNote: (at: Point) => void;
    readonly showBeside: (artifact: string) => void;
    readonly reopenTile: (artifact: string) => void;
  };
}

/** Answers the artifact frames' requests from the fixture's own files. */
async function serveArtifactFiles(page: Page): Promise<void> {
  await page.route(
    /^https:\/\/artifact-[^/]+\.traycer-artifact\.invalid\//,
    async (route) => {
      const served = await page.evaluate(
        (url) =>
          (window as PhoneArtifactWindow).__phoneArtifactProbe?.serve(url),
        route.request().url(),
      );
      if (served === undefined) {
        await route.abort();
        return;
      }
      await route.fulfill({
        status: served.status,
        contentType: served.mediaType,
        body: Buffer.from(served.base64, "base64"),
      });
    },
  );
}

export async function openPhoneArtifact(
  page: Page,
  artifact: Artifact,
): Promise<void> {
  await serveArtifactFiles(page);
  await page.goto(`${fixture("phone-artifact-tile")}?artifact=${artifact}`);
}

/** The task on a chat, with no artifact open yet. */
export async function openPhoneChat(page: Page): Promise<void> {
  await serveArtifactFiles(page);
  await page.goto(`${fixture("phone-artifact-tile")}?from=chat`);
}

export async function raiseKeyboard(
  page: Page,
  heightPx: number,
): Promise<void> {
  await page.evaluate((height) => {
    (window as PhoneArtifactWindow).__phoneArtifactProbe?.keyboard(height);
  }, heightPx);
}

/** The phone's Back; answers whether the screen took it. */
export function pressBack(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const probe = (window as PhoneArtifactWindow).__phoneArtifactProbe;
    if (probe === undefined) throw new Error("no phone artifact probe");
    return probe.back();
  });
}

export async function showTile(page: Page, artifact: Artifact): Promise<void> {
  await page.evaluate((id) => {
    (window as PhoneArtifactWindow).__phoneArtifactProbe?.showTile(id);
  }, artifact);
}

/** Another person's title, at a place in the canvas's own coordinates. */
export async function addNote(page: Page, at: Point): Promise<void> {
  await page.evaluate((place) => {
    (window as PhoneArtifactWindow).__phoneArtifactProbe?.addNote(place);
  }, at);
}

/** Shows the second five-page artifact in a tile beside the first. */
export async function showSecondArtifactBeside(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as PhoneArtifactWindow).__phoneArtifactProbe?.showBeside(
      "pages-two",
    );
  });
}

/** Closes the artifact's tile and opens it again as a new one. */
export async function reopenTile(
  page: Page,
  artifact: Artifact,
): Promise<void> {
  await page.evaluate((id) => {
    (window as PhoneArtifactWindow).__phoneArtifactProbe?.reopenTile(id);
  }, artifact);
}

/** A board on the canvas, by its file's name. */
export function canvasBoard(page: Page, name: "update-ready" | "phone") {
  return page.locator(`.react-flow__node[data-id="board:boards/${name}.html"]`);
}

/** Returns once the element has stopped moving. */
export async function atRest(target: Locator): Promise<void> {
  let before = "";
  await expect
    .poll(async () => {
      await nextFrames(target.page(), 4);
      const now = JSON.stringify(await boxOf(target));
      const same = now === before;
      before = now;
      return same;
    })
    .toBe(true);
}

/** Opens the canvas and fits it, so every board of its page is on screen. */
export async function openFittedCanvas(page: Page): Promise<void> {
  await openPhoneArtifact(page, "canvas");
  const update = canvasBoard(page, "update-ready");
  await expect(
    page.locator('iframe[title="1 · Update is ready (today)"]'),
  ).toBeVisible();
  await page.getByRole("button", { name: "More actions" }).tap();
  const screen = page.viewportSize() ?? PHONE;
  await page.getByRole("menuitem", { name: "Fit to screen" }).tap();
  await expect
    .poll(async () => (await boxOf(update)).width)
    .toBeLessThan(screen.width / 2);
  await atRest(update);
}

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export function centreOfBox(box: Box): Point {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Where an element of the frame titled `title` is drawn on the screen. */
export async function boxOnScreen(
  page: Page,
  title: string,
  selector: string,
): Promise<Box> {
  const outer = await boxOf(page.locator(`iframe[title="${title}"]`));
  const inner = await page
    .frameLocator(`iframe[title="${title}"]`)
    .locator(selector)
    .evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height, frameWidth: window.innerWidth };
    });
  // A canvas board is drawn smaller than its page.
  const scale = outer.width / inner.frameWidth;
  return {
    x: outer.x + inner.x * scale,
    y: outer.y + inner.y * scale,
    width: inner.width * scale,
    height: inner.height * scale,
  };
}

async function touch(
  page: Page,
  from: readonly Point[],
  to: readonly Point[],
): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const steps = 8;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: from.map((point, id) => ({ ...point, id })),
  });
  const moveTo = (share: number) =>
    cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: from.map((point, id) => ({
        x: point.x + (to[id].x - point.x) * share,
        y: point.y + (to[id].y - point.y) * share,
        id,
      })),
    });
  for (let step = 1; step <= steps; step += 1) await moveTo(step / steps);
  // A finger comes to rest before it lifts. An abrupt end is a flick, and
  // Chrome drops the tap that follows one.
  for (let rest = 0; rest < 3; rest += 1) {
    await page.waitForTimeout(40);
    await moveTo(1);
  }
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await cdp.detach();
}

export function dragFinger(page: Page, from: Point, to: Point): Promise<void> {
  return touch(page, [from], [to]);
}

/** Two fingers moving apart either side of `centre`. */
export function pinchOpen(page: Page, centre: Point): Promise<void> {
  const either = (reach: number): Point[] => [
    { x: centre.x - reach, y: centre.y },
    { x: centre.x + reach, y: centre.y },
  ];
  return touch(page, either(20), either(100));
}
