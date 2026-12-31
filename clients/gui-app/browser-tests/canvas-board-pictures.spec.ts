import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A board's pictures that its file server could not deliver: what a real
// browser paints in their places, that nothing around them moves, that they
// come back without a reload, and that none of it reaches the board's file.

test.use({ viewport: { width: 1400, height: 900 }, actionTimeout: 10_000 });
// A board can still ask for a file when its test ends.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

type PictureState = "away" | "missing" | "broken" | "held" | "there";
interface PlayProbe {
  readonly ready: boolean;
  readonly setPicture: (state: PictureState) => void;
  readonly heldPictures: () => number;
  readonly boardASources: () => {
    readonly first: string;
    readonly now: string;
  };
  readonly publishStampedBoardA: () => boolean;
  readonly rewriteBoardA: () => void;
  readonly serve: (url: string) => Promise<{
    readonly status: number;
    readonly mediaType: string;
    readonly base64: string;
  }>;
}
interface ProbeWindow extends Window {
  __playProbe?: PlayProbe;
}

const LOADING = "Loading image…";
const UNAVAILABLE = "Image unavailable";
const GREEN = "0,160,80";
/** The pictures whose place has a size of its own. */
const SIZED = ["large", "cover", "icon"];
const BACKGROUNDS = [
  "inline",
  "sheet",
  "linked",
  "several",
  "before",
  "after",
  "media",
  "border",
  "mask",
  "variable",
  "tokens",
  "spaced",
  "shorthand",
  "root",
  "list",
  "made",
  "imported",
];

function board(page: Page) {
  return page.frameLocator('iframe[title="A"]');
}

async function open(page: Page, state: PictureState): Promise<void> {
  await page.route(
    /^https:\/\/artifact-[^/]+\.traycer-artifact\.invalid\//,
    async (route) => {
      const served = await page.evaluate(
        (url) => (window as ProbeWindow).__playProbe?.serve(url),
        route.request().url(),
      );
      if (served === undefined) {
        await route.abort();
        return;
      }
      // Held for a few frames, which show what a style file's absence would do.
      if (served.mediaType.startsWith("text/css")) await nextFrames(page, 6);
      await route.fulfill({
        status: served.status,
        contentType: served.mediaType,
        // As the app's own shells answer.
        headers: { "access-control-allow-origin": "*" },
        body: Buffer.from(served.base64, "base64"),
      });
    },
  );
  await page.addInitScript((first) => {
    const probe = window as ProbeWindow;
    let current: PlayProbe | undefined;
    Object.defineProperty(probe, "__playProbe", {
      get: () => current,
      set: (value: PlayProbe) => {
        value.setPicture(first);
        current = value;
      },
    });
  }, state);
  await page.goto(`${fixture("canvas-play")}?pictures`);
  await expect(board(page).locator('[data-tid="name"]')).toHaveText("A");
}

function setPicture(page: Page, state: PictureState): Promise<void> {
  return page.evaluate(
    (next) => (window as ProbeWindow).__playProbe?.setPicture(next),
    state,
  );
}

/** What each picture's place says; null when the picture itself is drawn. */
function wordsOf(page: Page): Promise<Record<string, string | null>> {
  return board(page)
    .locator("#pictures")
    .evaluate((element) =>
      Object.fromEntries(
        Array.from(element.querySelectorAll("img"), (image) => {
          const { content } = getComputedStyle(image);
          if (!content.startsWith("url(")) return [image.id, null];
          const svg = decodeURIComponent(content.slice(5, -2));
          return [image.id, svg.replace(/<[^>]*>|^[^<]*/g, "")];
        }),
      ),
    );
}

function placesOf(page: Page): Promise<Record<string, string>> {
  return board(page)
    .locator("#pictures")
    .evaluate(
      (element, ids) =>
        Object.fromEntries(
          [...ids, "line", "backgrounds", "madeimage"].map((id) => {
            const rect = element
              .querySelector(`#${id}`)
              ?.getBoundingClientRect();
            return [
              id,
              [rect?.x, rect?.y, rect?.width, rect?.height].join(" "),
            ];
          }),
        ),
      SIZED,
    );
}

/** What a rule sets besides the picture. */
function stylesOf(page: Page): Promise<string[]> {
  return board(page)
    .locator("#tokens, #spaced, #shorthand")
    .evaluateAll((elements) =>
      elements.map((element) => {
        const style = getComputedStyle(element);
        return [
          style.margin,
          style.backgroundColor,
          style.backgroundSize,
          style.backgroundPosition,
        ].join(" / ");
      }),
    );
}

function markupOf(page: Page): Promise<string> {
  return board(page)
    .locator("html")
    .evaluate((element) => element.outerHTML);
}

/** Where the middle of an element of the scaled-down board is on the page. */
async function middleOf(
  page: Page,
  selector: string,
): Promise<{ readonly x: number; readonly y: number }> {
  const frame = await page.locator('iframe[title="A"]').boundingBox();
  if (frame === null) throw new Error("board A has no box");
  const at = await board(page)
    .locator(selector)
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        x: (rect.x + rect.width / 2) / innerWidth,
        y: (rect.y + rect.height / 2) / innerHeight,
      };
    });
  return {
    x: frame.x + at.x * frame.width,
    y: frame.y + at.y * frame.height,
  };
}

/** The colour painted in the middle of each element. */
async function paintedIn(
  page: Page,
  ids: readonly string[],
): Promise<string[]> {
  const points = await Promise.all(ids.map((id) => middleOf(page, `#${id}`)));
  const shot = await page.screenshot({ caret: "initial" });
  return page.evaluate(
    async ([base64, spots]) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes]));
      const context = new OffscreenCanvas(
        bitmap.width,
        bitmap.height,
      ).getContext("2d");
      if (context === null) throw new Error("no 2d context");
      context.drawImage(bitmap, 0, 0);
      return spots.map(({ x, y }) =>
        Array.from(context.getImageData(x, y, 1, 1).data.slice(0, 3)).join(","),
      );
    },
    [shot.toString("base64"), points] as const,
  );
}

/** Null where the browser shows what it always does, with the `alt` text. */
function saying(words: string): Record<string, string | null> {
  return {
    large: words,
    cover: words,
    icon: "",
    free: null,
    named: null,
    set: words,
    madeimage: words,
  };
}
const WAITING = saying(LOADING);

test("a board says that its pictures are loading, and shows them without a reload once they are there", async ({
  page,
}) => {
  await open(page, "away");
  const token = board(page).locator('[data-tid="token"]');
  await expect.poll(() => wordsOf(page)).toEqual(WAITING);
  await expect(token).not.toBeEmpty();
  const before = await token.innerText();
  const places = await placesOf(page);
  const styles = await stylesOf(page);
  expect(styles[1]).toMatch(/^4px 4px 4px 9px /);
  // A field in use, and the two style sheets without the picture.
  await board(page)
    .locator('[data-tid="field"]')
    .evaluate((field: HTMLInputElement) => {
      field.focus();
      field.value = "typed";
      field.setSelectionRange(1, 3);
    });
  const kept = await board(page)
    .locator("html")
    .evaluateHandle((html) => {
      const spacings = new Set<string>();
      const linked = html.querySelector("#linked");
      const sample = (): void => {
        if (linked !== null)
          spacings.add(getComputedStyle(linked).letterSpacing);
        requestAnimationFrame(sample);
      };
      sample();
      return {
        spacings,
        plain: Array.from(
          html.querySelectorAll<HTMLLinkElement | HTMLStyleElement>(
            'link[href$="plain.css"], #plain-styles',
          ),
          (node) => node.sheet,
        ),
      };
    });
  const markup = await markupOf(page);
  expect(markup).not.toContain("Loading");
  expect(await paintedIn(page, BACKGROUNDS)).not.toContain(GREEN);

  await setPicture(page, "there");
  await expect
    .poll(() => wordsOf(page), { timeout: 30_000 })
    .toEqual({
      large: null,
      cover: null,
      icon: null,
      free: null,
      named: null,
      set: null,
      madeimage: null,
    });
  await expect
    .poll(() => paintedIn(page, BACKGROUNDS))
    .toEqual(BACKGROUNDS.map(() => GREEN));
  await expect
    .poll(() =>
      board(page)
        .locator("#pictures img")
        .evaluateAll((images) =>
          images.map((image) => (image as HTMLImageElement).naturalWidth),
        ),
    )
    .toEqual([40, 40, 40, 40, 40, 40, 40]);
  expect(await stylesOf(page)).toEqual(styles);
  // Nothing that has a size of its own moved, before or after.
  expect(await placesOf(page)).toEqual(places);
  expect(await markupOf(page)).toBe(markup);
  expect(await token.innerText()).toBe(before);
  expect(
    await kept.evaluate(({ plain }) =>
      plain.map((sheet) => sheet?.ownerNode?.isConnected),
    ),
  ).toEqual([true, true]);
  expect(
    await board(page)
      .locator('[data-tid="field"]')
      .evaluate((field: HTMLInputElement) => [
        document.activeElement === field,
        field.value,
        field.selectionStart,
        field.selectionEnd,
      ]),
  ).toEqual([true, "typed", 1, 3]);
  // Taking a linked style file out and in again would show the board without
  // its styles for a few frames.
  expect(await kept.evaluate(({ spacings }) => [...spacings])).toEqual(["3px"]);
  // The board's own styles still decide: no rule of the app's stays behind.
  // `.off` was added by the board's script, and setting the text of its style
  // block again would lose it.
  await board(page)
    .locator("#sheet")
    .evaluate((element) => element.classList.add("off"));
  expect(
    await board(page)
      .locator("#sheet")
      .evaluate((element) => getComputedStyle(element).backgroundImage),
  ).toBe("none");
});

test("a board that loads again behind the one on screen gets its pictures too", async ({
  page,
}) => {
  await open(page, "away");
  await expect.poll(() => wordsOf(page)).toEqual(WAITING);
  await page.evaluate(() =>
    (window as ProbeWindow).__playProbe?.rewriteBoardA(),
  );
  await expect(board(page).locator('[data-tid="name"]')).toHaveText("A2");
  await expect.poll(() => wordsOf(page)).toEqual(WAITING);
  await setPicture(page, "there");
  await expect
    .poll(() => paintedIn(page, ["large", "sheet"]), { timeout: 30_000 })
    .toEqual([GREEN, GREEN]);
});

test("a style block with an import keeps the rule that the board's script added", async ({
  page,
}) => {
  await open(page, "away");
  await expect.poll(() => wordsOf(page)).toEqual(WAITING);
  await setPicture(page, "there");
  // The style blocks are loaded again one after another. This one has an import
  // too, but no script's rule, and it is the last: the other's turn is over.
  await expect
    .poll(() => paintedIn(page, ["imported"]), { timeout: 30_000 })
    .toEqual([GREEN]);
  // Its picture comes when the board is loaded again, as before.
  expect(await paintedIn(page, ["scripted"])).not.toEqual([GREEN]);
  const scripted = board(page).locator("#scripted");
  expect(
    await scripted.evaluate(
      (element) => getComputedStyle(element).letterSpacing,
    ),
  ).toBe("5px");
  // A linked file needs no such care: no script can add to it.
  expect(
    await board(page)
      .locator("link")
      .first()
      .evaluate((link: HTMLLinkElement) => {
        try {
          link.sheet?.insertRule(".added{color:red}", 0);
          return "added";
        } catch (error) {
          return error instanceof DOMException ? error.name : "other";
        }
      }),
  ).toBe("SecurityError");
});

test("a background that names its file in a shorthand with a variable comes on its own", async ({
  page,
}) => {
  await open(page, "away");
  await expect.poll(() => wordsOf(page)).toEqual(WAITING);
  // Any other style that is set again could refresh this one along with it.
  await board(page)
    .locator("html")
    .evaluate((html) => {
      for (const node of html.querySelectorAll("link, style")) node.remove();
      const pictures = html.querySelector("#pictures");
      if (pictures !== null)
        pictures.innerHTML = `<style>.only{--at:center;background:url(../assets/plan.png) var(--at)}</style><i class="only" id="only" style="display:block;width:20px;height:20px"></i>`;
    });
  await nextFrames(page, 6);
  expect(await paintedIn(page, ["only"])).not.toEqual([GREEN]);
  await setPicture(page, "there");
  await expect
    .poll(() => paintedIn(page, ["only"]), { timeout: 30_000 })
    .toEqual([GREEN]);
});

test("what a board's script did to its styles stays, also while they load again", async ({
  page,
}) => {
  await open(page, "away");
  await expect.poll(() => wordsOf(page)).toEqual(WAITING);
  await board(page)
    .locator("html")
    .evaluate((html) => {
      for (const node of html.querySelectorAll("link, style"))
        if (!node.textContent.includes(".popup")) node.remove();
      const pictures = html.querySelector("#pictures");
      if (pictures === null) return;
      const block = (id: string): string =>
        `<style id="${id}-styles">@import url(../assets/imported.css);.${id}{letter-spacing:7px}</style>`;
      const at = "display:block;width:20px;height:20px";
      pictures.innerHTML = `${["off", "print", "extra", "during", "gone"].map(block).join("")}<style>@import url(../assets/imported.css);</style><i id="off" class="off"></i><i id="print" class="print"></i><i id="extra" class="linked"></i><i id="during" class="during"></i><i id="gone" class="gone"></i><i id="last" class="imported" style="${at}"></i><i id="capitals" style="${at};background-image:URL(../assets/plan.png)"></i>`;
      const styles = (id: string) =>
        pictures.querySelectorAll<HTMLStyleElement>(`[id="${id}-styles"]`);
      const sheetOf = (id: string) => styles(id)[0].sheet;
      const off = sheetOf("off");
      if (off !== null) off.disabled = true;
      const print = sheetOf("print");
      if (print !== null) print.media.mediaText = "print";
      sheetOf("extra")?.insertRule("@import url(../assets/pictures.css)", 1);
      // These two once the app's copy of the block is in, before it has loaded.
      const during = new MutationObserver(() => {
        if (styles("during").length < 2) return;
        during.disconnect();
        sheetOf("during")?.insertRule(
          ".during{letter-spacing:5px!important}",
          1,
        );
      });
      during.observe(pictures, { childList: true });
      const gone = new MutationObserver(() => {
        if (styles("gone").length < 2) return;
        gone.disconnect();
        for (const node of styles("gone")) node.remove();
      });
      gone.observe(pictures, { childList: true });
    });
  const spacings = () =>
    board(page)
      .locator("#off, #print, #extra, #during, #gone")
      .evaluateAll((elements) =>
        Object.fromEntries(
          elements.map((element) => [
            element.id,
            getComputedStyle(element).letterSpacing,
          ]),
        ),
      );
  await expect.poll(spacings).toEqual({
    off: "normal",
    print: "normal",
    extra: "3px",
    during: "7px",
    gone: "7px",
  });
  await setPicture(page, "there");
  // The last block comes only if the one that was taken out holds up nothing.
  await expect
    .poll(() => paintedIn(page, ["last", "capitals"]), { timeout: 30_000 })
    .toEqual([GREEN, GREEN]);
  expect(await spacings()).toEqual({
    off: "normal",
    print: "normal",
    extra: "3px",
    during: "5px",
    gone: "normal",
  });
  // The app's copy of the last block paints before the app takes one of the
  // two out again, which it does once the block it put back has loaded.
  await expect
    .poll(() =>
      board(page)
        .locator("#pictures style")
        .evaluateAll((nodes) => nodes.map((node) => node.id)),
    )
    .toEqual([
      "off-styles",
      "print-styles",
      "extra-styles",
      "during-styles",
      "",
    ]);
});

/**
 * Answers the first request for each address "not there", and only when told:
 * it stays on its way while the file comes.
 */
async function holdFirstRequests(page: Page, address: RegExp) {
  const held = new Set<string>();
  const gate: { answer: () => void } = { answer: () => undefined };
  const answered = new Promise<void>((resolve) => {
    gate.answer = resolve;
  });
  await page.route(address, async (route) => {
    const url = route.request().url();
    if (held.has(url)) {
      await route.fallback();
      return;
    }
    held.add(url);
    await answered;
    await route.fulfill({
      status: 503,
      headers: { "access-control-allow-origin": "*" },
    });
  });
  return { held, answer: () => gate.answer() };
}

test("a style's picture comes also when an earlier request for it fails after the file has come", async ({
  page,
}) => {
  await open(page, "away");
  await expect.poll(() => wordsOf(page)).toEqual(WAITING);
  const requests = await holdFirstRequests(
    page,
    /\/assets\/plan\.png\?(attribute|rule)$/,
  );
  await board(page)
    .locator("html")
    .evaluate((html) => {
      // A board's script may have an `Image` of its own.
      Object.assign(window, { Image: null });
      // Without the board's other sheets, the app sets every style at once.
      for (const node of html.querySelectorAll("link, style"))
        if (!node.textContent.includes(".popup")) node.remove();
      const pictures = html.querySelector("#pictures");
      if (pictures === null) return;
      const at = "display:block;width:20px;height:20px";
      pictures.innerHTML = `<style>.ruled{background-image:url(../assets/plan.png?rule)}</style><i id="attribute" style="${at};background-image:url(../assets/plan.png?attribute)"></i><i id="ruled" class="ruled" style="${at}"></i>`;
      const attribute = pictures.querySelector("#attribute");
      if (attribute === null) return;
      new MutationObserver((_records, observer) => {
        observer.disconnect();
        attribute.setAttribute("data-set-again", "");
      }).observe(attribute, { attributeFilter: ["style"] });
    });
  await expect.poll(() => requests.held.size).toBe(2);
  await setPicture(page, "there");
  await expect(board(page).locator("#attribute")).toHaveAttribute(
    "data-set-again",
    "",
  );
  requests.answer();
  await expect
    .poll(() => paintedIn(page, ["attribute", "ruled"]))
    .toEqual([GREEN, GREEN]);
});

test("an imported style's picture comes also when an earlier request for it fails after the file has come", async ({
  page,
}) => {
  await open(page, "away");
  await expect.poll(() => wordsOf(page)).toEqual(WAITING);
  await board(page)
    .locator("html")
    .evaluate((html) => {
      for (const node of html.querySelectorAll("link, style"))
        if (!node.textContent.includes(".popup")) node.remove();
      const pictures = html.querySelector("#pictures");
      if (pictures !== null) pictures.innerHTML = "";
    });
  const requests = await holdFirstRequests(page, /\/assets\/plan\.png$/);
  await board(page)
    .locator("#pictures")
    .evaluate((pictures) => {
      pictures.innerHTML = `<style>@import url(../assets/imported.css);</style><i id="imported" class="imported" style="display:block;width:20px;height:20px"></i>`;
      // The app takes a block out once it has loaded it anew.
      new MutationObserver((records, observer) => {
        if (!records.some((record) => record.removedNodes.length > 0)) return;
        if (pictures.querySelectorAll("style").length !== 1) return;
        observer.disconnect();
        pictures.setAttribute("data-loaded-again", "");
      }).observe(pictures, { childList: true });
    });
  await expect.poll(() => requests.held.size).toBe(1);
  await setPicture(page, "there");
  await expect(board(page).locator("#pictures")).toHaveAttribute(
    "data-loaded-again",
    "",
  );
  requests.answer();
  await expect.poll(() => paintedIn(page, ["imported"])).toEqual([GREEN]);
});

test("a picture comes also when the browser reports its failure late", async ({
  page,
}) => {
  await open(page, "away");
  await expect.poll(() => wordsOf(page)).toEqual(WAITING);
  await board(page)
    .locator("#pictures")
    .evaluate((element) => {
      const hold = (event: Event): void => {
        const { target } = event;
        if (!(target instanceof HTMLImageElement) || target.id !== "late")
          return;
        event.stopImmediatePropagation();
        window.removeEventListener("error", hold, true);
        target.title = "held";
      };
      window.addEventListener("error", hold, true);
      element.innerHTML = `<img id="late" src="../assets/plan.png" width="40" height="20" alt=""><img id="other" src="../assets/plan.png" width="40" height="20" alt="">`;
    });
  const late = board(page).locator("#late");
  await expect(late).toHaveAttribute("title", "held");
  await setPicture(page, "there");
  const width = (id: string) =>
    board(page)
      .locator(`#${id}`)
      .evaluate((image: HTMLImageElement) => image.naturalWidth);
  await expect.poll(() => width("other"), { timeout: 30_000 }).toBe(40);
  expect(await width("late")).toBe(0);
  await late.evaluate((image) => image.dispatchEvent(new Event("error")));
  await expect.poll(() => width("late")).toBe(40);
});

test("a board shows every picture, however many arrive at the same moment", async ({
  page,
}) => {
  await open(page, "away");
  await expect.poll(() => wordsOf(page)).toEqual(WAITING);
  await board(page)
    .locator("#pictures")
    .evaluate((element) => {
      element.innerHTML = Array.from(
        { length: 40 },
        (_, index) =>
          `<img id="many-${index}" src="../assets/many-${index}.png" width="20" height="20" alt="">`,
      ).join("");
    });
  await expect
    .poll(async () => Object.values(await wordsOf(page)))
    .toEqual(Array.from({ length: 40 }, () => ""));
  await setPicture(page, "held");
  // Board A's own picture is still asked for as well.
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          (window as ProbeWindow).__playProbe?.heldPictures(),
        ),
      { timeout: 30_000 },
    )
    .toBe(41);
  await setPicture(page, "there");
  await expect
    .poll(() =>
      board(page)
        .locator("#pictures img")
        .evaluateAll((images) =>
          images
            .filter((image) => (image as HTMLImageElement).naturalWidth !== 40)
            .map((image) => image.id),
        ),
    )
    .toEqual([]);
});

test("a board says that a deleted picture is unavailable", async ({ page }) => {
  await open(page, "missing");
  await expect.poll(() => wordsOf(page)).toEqual(saying(UNAVAILABLE));
});

test("a file that arrives and is no picture is unavailable", async ({
  page,
}) => {
  await open(page, "away");
  await expect.poll(() => wordsOf(page)).toEqual(WAITING);
  await setPicture(page, "broken");
  await expect
    .poll(() => wordsOf(page), { timeout: 30_000 })
    .toEqual(saying(UNAVAILABLE));
});

test("the words stay out of a real edit", async ({ page }) => {
  await open(page, "away");
  await expect.poll(() => wordsOf(page)).toEqual(WAITING);

  // The first comment on an element writes an id into the board's file.
  await page.getByRole("button", { name: "Comments", exact: true }).click();
  const unmarked = await middleOf(page, "#unmarked");
  await page.mouse.click(unmarked.x, unmarked.y);
  const dialog = page.getByRole("dialog", { name: "New comment" });
  await dialog.locator('[contenteditable="true"]').fill("About this");
  await dialog.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.evaluate(() =>
    (window as ProbeWindow).__playProbe?.publishStampedBoardA(),
  );
  await nextFrames(page, 6);

  const sources = await page.evaluate(() =>
    (window as ProbeWindow).__playProbe?.boardASources(),
  );
  expect(sources?.now).not.toBe(sources?.first);
  expect(sources?.now.replace(' data-tid="comment-1"', "")).toBe(
    sources?.first,
  );
  // The edit moved the elements' markers, and the words moved with them.
  expect(await wordsOf(page)).toEqual(WAITING);
});
