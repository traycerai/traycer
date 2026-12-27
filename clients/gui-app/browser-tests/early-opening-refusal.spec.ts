import type { ChatOpeningTranscriptState } from "@traycer/protocol/host/agent/gui/subscribe";
import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures";
import { fontsLoaded } from "./support/opening-frames";
import { installFrameReader } from "./support/painted-frames";

/** What one painted frame shows of the two tasks, the start page and any wait. */
interface Picture {
  /** The refused task's text can be read. */
  readonly refused: boolean;
  /** The text of the task beside it can be read. */
  readonly neighbour: boolean;
  /** A new task's message box can be seen. */
  readonly startPage: boolean;
  /** The refused task stands in the task list. */
  readonly listed: boolean;
  /** Everything on the screen that says or shows that something loads. */
  readonly waits: readonly string[];
}

const OPEN: Picture = {
  refused: true,
  neighbour: false,
  startPage: false,
  listed: true,
  waits: [],
};
const NEXT_TASK: Picture = {
  refused: false,
  neighbour: true,
  startPage: false,
  listed: false,
  waits: [],
};
const BLANK: Picture = { ...NEXT_TASK, neighbour: false };
const WAIT_LINE = "Loading conversation…";
const TEXTS = {
  refused: "The roadmap has three parts.",
  neighbour: "The notes list seven changes.",
};

declare global {
  interface Window {
    /** Set by src/__tests__/browser/early-opening-refusal.tsx */
    __earlyRefusal?: {
      readonly asked: () => boolean;
      readonly sendText: () => void;
      readonly say: (state: ChatOpeningTranscriptState) => void;
      readonly end: () => void;
      readonly answer: () => void;
      readonly deny: () => void;
      readonly arrive: () => void;
    };
    __pictures?: Picture[];
  }
}

/** Keeps what every painted frame shows from now on. Runs in the page. */
function watchPictures(texts: {
  readonly refused: string;
  readonly neighbour: string;
}): void {
  const pictures: Picture[] = [];
  let watched = 0;
  window.__pictures = pictures;
  const seen = (element: Element): boolean => {
    const { width, height } = element.getBoundingClientRect();
    return (
      width > 1 &&
      height > 1 &&
      element.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
      })
    );
  };
  const sees = (selector: string): Element[] =>
    Array.from(document.querySelectorAll(selector)).filter(seen);
  const reads = (words: string): boolean =>
    sees("[data-row-key]").some((row) => row.textContent.includes(words));
  window.__inEveryFrame((frame) => {
    // The last call of a frame reads what it paints.
    if (frame === watched) pictures.pop();
    watched = frame;
    pictures.push({
      refused: reads(texts.refused),
      neighbour: reads(texts.neighbour),
      startPage:
        sees('[data-surface-kind="draft"] [data-testid="composer-editor"]')
          .length > 0,
      listed:
        document.querySelector('[data-testid="tab-epic-tab-refused"]') !== null,
      waits: sees(
        '[role="status"], [data-slot="skeleton"], [data-testid*="skeleton"], [data-testid*="loading"], [data-testid*="pending"], [data-testid*="spinner"], .animate-pulse',
      ).map((element) => element.textContent),
    });
  });
}

/** The pictures the page has gone through, each once in a row. */
async function picturesOf(page: Page): Promise<readonly Picture[]> {
  await nextFrames(page, 30);
  const frames = await page.evaluate(() => window.__pictures ?? []);
  return frames.filter(
    (picture, at) =>
      at === 0 || JSON.stringify(picture) !== JSON.stringify(frames[at - 1]),
  );
}

/** The two tasks, the first one's chat still waiting for its text. */
async function openTasks(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("early-opening-refusal")}${query}`);
  if (!new URLSearchParams(query).has("last")) {
    await expect(page.getByText(TEXTS.neighbour)).toBeVisible();
    await page.getByTestId("tab-epic-tab-refused").click();
  }
  await page.waitForFunction(() => window.__earlyRefusal?.asked() === true);
  await fontsLoaded(page);
  await expect(page.getByText(WAIT_LINE).first()).toBeVisible();
  await installFrameReader(page);
}

/** That chat's text on the screen, and every frame from there on kept. */
async function openEarly(page: Page, query: string): Promise<void> {
  await openTasks(page, query);
  await page.evaluate(() => window.__earlyRefusal?.sendText());
  await expect(page.getByText(TEXTS.refused)).toBeVisible();
  await nextFrames(page, 10);
  await page.evaluate(watchPictures, TEXTS);
  await nextFrames(page, 5);
}

/** What the host says of the text it showed, some frames after each other. */
async function say(
  page: Page,
  ...words: readonly ChatOpeningTranscriptState[]
): Promise<void> {
  for (const word of words) {
    await page.evaluate((state) => window.__earlyRefusal?.say(state), word);
    await nextFrames(page, 20);
  }
}

test.describe("a refusal after the text", () => {
  for (const { end, notice } of [
    {
      end: "refused",
      notice: 'You no longer have access to "Quarterly roadmap"',
    },
    { end: "deleted", notice: 'Task "Quarterly roadmap" was deleted' },
  ] as const) {
    for (const before of [[], ["questioned"]] as const) {
      const words = [...before, end];
      test(`goes to the next task in one step: ${words.join(", ")}`, async ({
        page,
      }) => {
        await openEarly(page, "");
        await say(page, ...words);
        await page.evaluate(() => window.__earlyRefusal?.end());
        expect(await picturesOf(page)).toEqual([OPEN, NEXT_TASK]);
        await expect(page.locator("[data-sonner-toast]")).toHaveText([notice]);
      });
    }
  }

  test("hides the text before the registry answers and closes the tab on cloud denial", async ({
    page,
  }) => {
    await openEarly(page, "?unknownOwner");
    await page.evaluate(() => {
      // Start at the first paint after the refusal, even if it still shows the old text.
      window.__pictures?.splice(0);
      window.__earlyRefusal?.say("refused");
    });
    const waiting = {
      ...OPEN,
      refused: false,
      waits: expect.arrayContaining([expect.stringContaining(WAIT_LINE)]),
    };
    expect(await picturesOf(page)).toEqual([waiting]);

    await page.evaluate(() => window.__earlyRefusal?.deny());
    expect(await picturesOf(page)).toEqual([waiting, NEXT_TASK]);
    await expect(page.locator("[data-sonner-toast]")).toHaveText([
      'You no longer have access to "Quarterly roadmap"',
    ]);
  });

  test("goes to the start page from the only tab, with no wait between", async ({
    page,
  }) => {
    await openEarly(page, "?last&slowRoute");
    await say(page, "refused");
    expect(await picturesOf(page)).toEqual([OPEN, BLANK]);
    await page.evaluate(() => window.__earlyRefusal?.arrive());
    await expect(page.getByTestId("composer-editor")).toBeVisible();
    const pictures = await picturesOf(page);
    expect(pictures.slice(0, 2)).toEqual([OPEN, BLANK]);
    // The start page fills its own lists.
    for (const { waits: _waits, ...shown } of pictures.slice(2))
      expect(shown).toEqual({
        refused: false,
        neighbour: false,
        startPage: true,
        listed: false,
      });
  });

  test("that turns out to be none changes nothing on the screen", async ({
    page,
  }) => {
    await openEarly(page, "");
    await say(page, "questioned", "frozen");
    await page.evaluate(() => window.__earlyRefusal?.answer());
    expect(await picturesOf(page)).toEqual([OPEN]);
  });

  test("whose reason stays unknown leaves the wait from before the text", async ({
    page,
  }) => {
    // The line itself moves to a clock of its own.
    const line = page.getByRole("status").filter({ hasText: WAIT_LINE });
    const still = {
      animations: "disabled" as const,
      mask: [line.locator("> *")],
    };
    await openTasks(page, "");
    await nextFrames(page, 10);
    const before = await page.screenshot(still);
    await page.evaluate(watchPictures, TEXTS);
    await nextFrames(page, 3);
    await page.evaluate(() => window.__earlyRefusal?.sendText());
    await expect(page.getByText(TEXTS.refused)).toBeVisible();
    await say(page, "questioned", "ended");
    const pictures = await picturesOf(page);
    expect(pictures).toEqual([pictures[0], OPEN, pictures[0]]);
    expect(pictures[0].waits.join()).toContain(WAIT_LINE);
    const after = await page.screenshot(still);
    expect(after.equals(before)).toBe(true);
  });
});

/** Where the text is when the page hears what comes before its paint. */
const MOMENTS = ["not rendered", "rendered behind the wait"] as const;

/** Says `words` once the text is where `moment` says. Runs in the page. */
async function hearBeforePaint({
  moment,
  words,
  text,
}: {
  readonly moment: (typeof MOMENTS)[number];
  readonly words: readonly ChatOpeningTranscriptState[];
  readonly text: string;
}): Promise<void> {
  window.__earlyRefusal?.sendText();
  if (moment === "rendered behind the wait") {
    await new Promise<void>((resolve) => {
      new MutationObserver((_, observer) => {
        const row = Array.from(
          document.querySelectorAll("[data-row-key]"),
        ).find((element) => element.textContent.includes(text));
        if (row === undefined) return;
        observer.disconnect();
        resolve();
      }).observe(document.body, { childList: true, subtree: true });
    });
  }
  for (const word of words) window.__earlyRefusal?.say(word);
}

/** Goes to the other tab once `text` is laid out, and before its first frame.
 * Runs in the page. */
async function leaveBeforePaint(text: string): Promise<void> {
  window.__earlyRefusal?.sendText();
  await new Promise<void>((resolve) => {
    new MutationObserver((_, observer) => {
      const row = Array.from(document.querySelectorAll("[data-row-key]")).find(
        (element) => element.textContent.includes(text),
      );
      const isUncovered = row?.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
      });
      if (isUncovered !== true) return;
      observer.disconnect();
      document
        .querySelector<HTMLElement>('[data-testid="tab-epic-tab-neighbour"]')
        ?.click();
      resolve();
    }).observe(document.body, {
      attributes: true,
      childList: true,
      subtree: true,
    });
  });
}

test.describe("a refusal before the text is painted", () => {
  for (const moment of MOMENTS) {
    for (const words of [
      ["questioned"],
      ["questioned", "refused"],
      ["ended"],
    ] as const) {
      test(`never shows it, ${moment}: ${words.join(", ")}`, async ({
        page,
      }) => {
        await openTasks(page, "");
        await page.evaluate(watchPictures, TEXTS);
        await nextFrames(page, 3);
        await page.evaluate(hearBeforePaint, {
          moment,
          words,
          text: TEXTS.refused,
        });
        const pictures = await picturesOf(page);
        expect(pictures).toEqual([pictures[0]]);
        expect(pictures[0].waits.join()).toContain(WAIT_LINE);
      });
    }
  }

  test("never shows it to a reader who left the tab before that frame", async ({
    page,
  }) => {
    await openTasks(page, "");
    await page.evaluate(watchPictures, TEXTS);
    await nextFrames(page, 3);
    await page.evaluate(leaveBeforePaint, TEXTS.refused);
    await nextFrames(page, 5);
    await say(page, "questioned");
    await page.getByTestId("tab-epic-tab-refused").click();
    const pictures = await picturesOf(page);
    expect(pictures.filter(({ refused }) => refused)).toEqual([]);
    expect(pictures.filter(({ neighbour }) => neighbour)).not.toEqual([]);
    expect(pictures.at(-1)?.waits.join()).toContain(WAIT_LINE);
  });
});
