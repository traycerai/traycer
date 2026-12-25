import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A bot's conversation with people in Slack or Teams, in dark, at 1280 and 390
// wide: nothing runs past the column, and on a phone an open request card's
// buttons are at least 44px tall.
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
  shown("m-mention", "Sent to"),
  { view: "m-mention", long: true, press: null, ready: "Sent to" },
  shown("m-mention-fold", "Sam Rivera ·"),
  { view: "m-mention-fold", long: true, press: null, ready: "Sam Rivera ·" },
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

        if (view.startsWith("m-mention")) {
          // Each number stands whole, however long the project: in the line
          // over a comment and in the one under its answer, or in the one both
          // fold into, before how many it counts.
          const fold = view === "m-mention-fold";
          for (const number of ["!42", "#7", ...(fold ? ["· 2"] : [])]) {
            const shownNumbers = page.getByText(number, { exact: true });
            await expect(shownNumbers).toHaveCount(fold ? 1 : 2);
            for (const one of await shownNumbers.all())
              expect(
                await one.evaluate((element) => {
                  const box = element.getBoundingClientRect();
                  return element.contains(
                    document.elementFromPoint(
                      box.right - 2,
                      box.top + box.height / 2,
                    ),
                  );
                }),
              ).toBe(true);
          }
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
