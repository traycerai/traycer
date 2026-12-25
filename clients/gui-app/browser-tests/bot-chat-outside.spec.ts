import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A bot's conversation with people in Slack or Teams or on GitHub, in dark, at
// 1280 and 390 wide: nothing runs past the column, and on a phone an open
// request card's buttons are at least 44px tall.
//
// Pictures, saved with each test's output path, named after the query:
// <view>-<width>.png, <view>-long-<width>.png for long names, and
// fold-opened-<width>.png for the fold pressed open.

interface Picture {
  readonly view: string;
  readonly long: boolean;
  /** What the person presses first, to reach the state. */
  readonly press: string | null;
  /** Text that says the state is on screen. */
  readonly ready: string;
}

function shown(view: string, ready: string): Picture {
  return { view, long: false, press: null, ready };
}

const PICTURES: ReadonlyArray<Picture> = [
  shown("rows", "Try again"),
  { view: "rows", long: true, press: null, ready: "Try again" },
  shown("fold", "Omar Farouk ·"),
  { view: "fold", long: true, press: null, ready: "Omar Farouk ·" },
  shown("github", "no write access to acme/web"),
  { view: "github", long: true, press: null, ready: "dan-kim" },
  shown("ask-asked", "Add to Slack"),
  {
    view: "ask-waiting",
    long: false,
    press: "Add to Slack",
    ready: "Adding @Reviewer",
  },
  shown("ask-approval", "Waiting for approval"),
  {
    view: "ask-failed",
    long: false,
    press: "Add to Slack",
    ready: "Couldn't connect.",
  },
  shown("ask-cant", "Dana Reed can connect Slack"),
  shown("ask-let", "Dana Reed can let you add it to Slack."),
  shown("ask-added", "Added to Slack"),
  shown("ask-dismissed", "Dismissed"),
  shown("lines", "Removed in Slack · comes back with no channels"),
  shown("lines-permissions", "Needs new permissions in Slack"),
  shown("lines-teams-removed", "Removed in Teams · comes back with no teams"),
  shown("lines-teams-pick", "Approved for Teams · not in a team yet"),
  shown("lines-teams-approved", "Sign in to choose teams"),
  shown("lines-teams-declined", "Request turned down"),
  shown(
    "lines-teams-each-approved",
    "Approved · Teams can take hours to show it",
  ),
  shown("lines-teams-submitted-refused", "A Teams admin turned this down."),
  shown("raise", "Needs you"),
  { view: "raise", long: true, press: null, ready: "Needs you" },
];

const OPEN_CARDS: ReadonlyArray<string> = [
  "ask-asked",
  "ask-waiting",
  "ask-approval",
  "ask-failed",
  "ask-cant",
  "ask-let",
  "raise",
];

/**
 * The `github` view with its fold open: the divider, three head lines and three
 * "Sent to" lines.
 */
const GITHUB_NUMBERS = 7;

const FORMS = [
  { width: 1280, height: 1000, touch: false },
  { width: 390, height: 1400, touch: true },
] as const;

/** The elements drawn past the window's side edges, by their text. */
async function runsPast(page: Page): Promise<ReadonlyArray<string>> {
  await nextFrames(page, 2);
  return page.evaluate(() =>
    Array.from(document.querySelectorAll("#root button, #root p, #root span"))
      .filter((element) => {
        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) return false;
        return box.left < -0.5 || box.right > window.innerWidth + 0.5;
      })
      .map((element) => element.textContent.slice(0, 80)),
  );
}

/**
 * Each " #42" the page draws, by the words around it, and whether it is in
 * sight: within the window and within every ancestor that cuts it off.
 */
async function conversationNumbers(
  page: Page,
): Promise<ReadonlyArray<{ readonly on: string; readonly inSight: boolean }>> {
  await nextFrames(page, 2);
  return page.evaluate(() => {
    const found: Array<{ on: string; inSight: boolean }> = [];
    const root = document.querySelector("#root");
    if (root === null) return found;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (
      let node = walker.nextNode();
      node !== null;
      node = walker.nextNode()
    ) {
      const text = node.textContent ?? "";
      const at = text.indexOf(" #42");
      if (at === -1) continue;
      const range = document.createRange();
      range.setStart(node, at + 1);
      range.setEnd(node, at + " #42".length);
      const box = range.getBoundingClientRect();
      let inSight =
        box.width > 0 &&
        box.left >= -0.5 &&
        box.right <= window.innerWidth + 0.5;
      for (
        let element = node.parentElement;
        element !== null;
        element = element.parentElement
      ) {
        if (getComputedStyle(element).overflowX === "visible") continue;
        const clip = element.getBoundingClientRect();
        if (box.left < clip.left - 0.5 || box.right > clip.right + 0.5) {
          inSight = false;
        }
      }
      found.push({ on: text, inSight });
    }
    return found;
  });
}

/** What find lights for `query` in each head line that names conversation #42. */
async function foundInHeadLines(page: Page, query: string): Promise<unknown> {
  return page.evaluate(`(async () => {
    const { drawnTextMatches } = await import("/src/lib/find-engine/drawn-text-lines.ts");
    return Array.from(document.querySelectorAll("#root [data-chat-find-unit]"))
      .filter((line) => line.textContent.includes(" #42"))
      .flatMap((line) => drawnTextMatches(line, ${JSON.stringify(query)}, false).map(String));
  })()`);
}

async function picture(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  // The pointer is left where it hovers nothing.
  await page.mouse.move(0, 0);
  await page.screenshot({
    path: testInfo.outputPath(`${name}.png`),
    animations: "disabled",
  });
}

for (const form of FORMS) {
  test.describe(`${String(form.width)} wide`, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      hasTouch: form.touch,
      isMobile: form.touch,
      colorScheme: "dark",
      deviceScaleFactor: 1,
    });

    for (const { view, long, press, ready } of PICTURES) {
      const name = `${view}${long ? "-long" : ""}-${String(form.width)}`;
      test(`${view}${long ? " with long names" : ""} stays in its column`, async ({
        page,
      }, testInfo) => {
        await page.goto(
          `${fixture("bot-chat-outside")}?view=${view}${long ? "&long=1" : ""}`,
        );
        if (press !== null) {
          const button = page.getByRole("button", { name: press });
          await expect(button).toBeEnabled();
          await button.click();
        }
        await expect(page.getByText(ready).first()).toBeVisible();
        if (view.startsWith("lines")) {
          await expect(page.getByText("Are you there?")).toBeVisible();
        }
        if (view === "lines") {
          await expect(page.getByText("Out of credits")).toBeVisible();
          await expect(page.getByText(/Sign-in to .* ran out/)).toBeVisible();
        }
        await picture(page, testInfo, name);
        expect(await runsPast(page)).toEqual([]);

        if (view === "github") {
          await page.getByTestId("outside-fold").getByRole("button").click();
          await expect(
            page.getByText("Why does checkout crash?"),
          ).toBeVisible();
          const numbers = await conversationNumbers(page);
          expect(numbers).toHaveLength(GITHUB_NUMBERS);
          expect(numbers.filter(({ inSight }) => !inSight)).toEqual([]);
          // A match that runs from the repository's name into the number.
          const query = `${long ? "kit" : "web"} #42`;
          expect(await foundInHeadLines(page, query)).toEqual([
            query,
            query,
            query,
          ]);
        }

        if (view === "fold") {
          const dividers = page.getByTestId("outside-fold").getByRole("button");
          await expect(dividers).toHaveCount(2);
          await dividers.nth(1).click();
          await dividers.nth(0).click();
          await expect(page.getByText("The papaya run passed.")).toBeVisible();
          await picture(
            page,
            testInfo,
            `fold-opened${long ? "-long" : ""}-${String(form.width)}`,
          );
          expect(await runsPast(page)).toEqual([]);
        }

        if (form.touch && OPEN_CARDS.includes(view)) {
          // A closed card's line is not measured: only what a card asks with.
          const card = page
            .getByRole("region")
            .filter({ hasText: "Needs you" });
          const heights = await card
            .getByRole("button")
            .evaluateAll((elements) =>
              elements.map((element) => ({
                button: element.textContent,
                height: element.getBoundingClientRect().height,
              })),
            );
          expect(heights.length).toBeGreaterThan(0);
          expect(heights.filter(({ height }) => height < 44)).toEqual([]);
        }
      });
    }
  });
}
