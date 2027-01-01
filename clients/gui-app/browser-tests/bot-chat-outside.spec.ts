import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { expectActionsShown } from "./support/courier-bubble-line.ts";
import {
  boxOf,
  fixture,
  isHitAtCentre,
  nextFrames,
} from "./support/fixtures.ts";

// A bot's conversation with people in Slack or Teams or on GitHub, in dark, at
// 1280 and 390 wide: nothing runs past the column, and on a phone an open
// request card's buttons are at least 44px tall.
//
// Pictures, saved with each test's output path, named after the query:
// <view>-<width>.png, <view>-long-<width>.png for long names,
// fold-opened-<width>.png for the fold pressed open, and
// incidents-opened-<width>.png for a card of resolved incidents pressed open.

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
  shown("fold", "Why did the nightly run stop?"),
  {
    view: "fold",
    long: true,
    press: null,
    ready: "Why did the nightly run stop?",
  },
  shown("github", "dan-kim"),
  { view: "github", long: true, press: null, ready: "dan-kim" },
  shown("m-mention", "Sam Rivera"),
  { view: "m-mention", long: true, press: null, ready: "Sam Rivera" },
  shown("m-mention-fold", "Sam Rivera"),
  { view: "m-mention-fold", long: true, press: null, ready: "Sam Rivera" },
  shown("incidents", "Four are still open."),
  shown("incidents-resolved", "Checkout errors started"),
  shown("notes", "Added a note on 5 incidents"),
  shown("waited", "The payments one still needs someone."),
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
  shown("ask-added", "Connected"),
  shown("ask-dismissed", "Dismissed"),
  shown("lines", "Out of credits"),
  shown("lines-permissions", "Needs new permissions in Slack"),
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

// Each of the three comments in the expanded GitHub thread has a head line.
const GITHUB_NUMBERS = 3;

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

/** What Find highlights in the sender lines above outside messages. */
async function foundInHeadLines(page: Page, query: string): Promise<unknown> {
  return page.evaluate(`(async () => {
    const { drawnTextMatches } = await import("/src/lib/find-engine/drawn-text-lines.ts");
    return Array.from(document.querySelectorAll('#root [data-chat-find-unit$=":sender"]'))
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
        const dividers = page.getByTestId("outside-fold").getByRole("button");
        const cards = page.getByTestId("outside-activity-cards");
        if (
          ["rows", "fold", "github", "m-mention", "m-mention-fold"].includes(
            view,
          )
        )
          await dividers.click();
        await expect(page.getByText(ready).first()).toBeVisible();
        if (view.startsWith("lines")) {
          await expect(page.getByText("Are you there?")).toBeVisible();
        }
        if (view === "lines") {
          await expect(page.getByText(/Sign-in to .* ran out/)).toBeVisible();
        }
        await picture(page, testInfo, name);
        expect(await runsPast(page)).toEqual([]);

        if (view === "rows") {
          await cards.getByText("A message was not sent").click();
          await expect(
            page.getByText("Two tests failed: the login and the export one."),
          ).toBeVisible();
          expect(await runsPast(page)).toEqual([]);
        }

        if (view === "notes") {
          await dividers.first().click();
          await cards.getByRole("button", { name: /PagerDuty/ }).click();
          await expect(page.getByTestId("external-event")).toBeVisible();
          expect(await runsPast(page)).toEqual([]);
        }

        if (view === "github")
          await expectGithubThread(page, cards, long, form.touch);
        await expectGitlabNumbers(page, view, long);

        if (view === "fold") {
          await expect(dividers).toHaveCount(1);
          await cards.getByRole("button", { name: /Omar Farouk/ }).click();
          await expect(
            page.getByText(/The build box ran out of memory/),
          ).toBeVisible();
          await picture(
            page,
            testInfo,
            `fold-opened${long ? "-long" : ""}-${String(form.width)}`,
          );
          expect(await runsPast(page)).toEqual([]);
        }

        if (view === "incidents") {
          await expect(dividers).toHaveCount(2);
          await dividers.first().click();
          await expect(
            cards.getByRole("button", { name: "Show all 5" }),
          ).toBeVisible();
          await dividers.last().click();
          await cards
            .last()
            .getByRole("button", { name: /PagerDuty/ })
            .click();
          await expect(
            page.getByRole("button", { name: "Open in PagerDuty" }),
          ).toHaveCount(1);
          expect(await runsPast(page)).toEqual([]);
        }
        if (view === "incidents-resolved") {
          await expect(dividers).toHaveCount(4);
          await dividers.last().click();
          await expect(
            cards.getByRole("button", { name: "Show all 6" }),
          ).toBeVisible();
          await cards
            .getByRole("button", { name: /Checkout API error rate/ })
            .click();
          await expect(page.getByTestId("external-event")).toBeVisible();
          await picture(
            page,
            testInfo,
            `incidents-opened-${String(form.width)}`,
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

    test("Find highlights the Jira writer through the issue key", async ({
      page,
    }) => {
      await page.goto(`${fixture("bot-chat-outside")}?view=rows&provider=jira`);
      await page.getByTestId("outside-fold").getByRole("button").click();
      await page
        .getByTestId("outside-activity-cards")
        .getByRole("button", { expanded: false })
        .click();
      await expect(page.getByText("And the changelog?")).toBeVisible();
      const query = "Dana Lee · KAN-12";
      expect(await foundInHeadLines(page, query)).toEqual([query, query]);
    });

    test("Change host stands under the list of what waited", async ({
      page,
    }) => {
      await page.goto(`${fixture("bot-chat-outside")}?view=waited`);
      const list = page.getByRole("group", {
        name: "PagerDuty incidents that waited",
      });
      const button = page.getByRole("button", { name: "Change host" });
      await expect(button).toBeVisible();
      await nextFrames(page, 2);

      const card = await boxOf(list);
      const box = await boxOf(button);
      const gap = box.y - (card.y + card.height);
      expect(Math.abs(box.x - card.x)).toBeLessThanOrEqual(0.5);
      expect(gap).toBeGreaterThanOrEqual(6);
      expect(gap).toBeLessThanOrEqual(12);

      // A finger reaches 21px either way from the button's middle.
      if (form.touch) {
        const reached = await button.evaluate((element) => {
          const { left, width, top, height } = element.getBoundingClientRect();
          return [-21, 21].map((step) =>
            element.contains(
              document.elementFromPoint(
                left + width / 2,
                top + height / 2 + step,
              ),
            ),
          );
        });
        expect(reached).toEqual([true, true]);
      }
    });
  });
}

async function expectGithubThread(
  page: Page,
  cards: Locator,
  long: boolean,
  touch: boolean,
): Promise<void> {
  await cards.getByRole("button", { name: /dan-kim/ }).click();
  await expect(page.getByText("Why does checkout crash?")).toBeVisible();
  expect(await runsPast(page)).toEqual([]);
  const numbers = await conversationNumbers(page);
  expect(numbers).toHaveLength(GITHUB_NUMBERS);
  expect(numbers.filter(({ inSight }) => !inSight)).toEqual([]);
  // A match that runs from the repository's name into the number.
  const query = `${long ? "kit" : "web"} #42`;
  expect(await foundInHeadLines(page, query)).toEqual([query, query, query]);
  if (!long) {
    await expect(page.getByText(/write access/i)).toHaveCount(0);
    const writer = page.getByRole("button", {
      name: "dan-kim",
      exact: true,
    });
    if (touch) await writer.tap();
    else await writer.click();
    await expect(page.getByRole("dialog", { name: "dan-kim" })).toHaveText(
      "No write access to acme/web.",
    );
  }
}

async function expectGitlabNumbers(
  page: Page,
  view: string,
  long: boolean,
): Promise<void> {
  if (!view.startsWith("m-mention")) return;
  const comments = page
    .getByTestId("outside-activity-cards")
    .getByRole("button", { name: /Sam Rivera/ });
  await comments.nth(1).click();
  await comments.first().click();

  expect(await runsPast(page)).toEqual([]);
  // Each incoming comment keeps its issue number even on a long project.
  const fold = view === "m-mention-fold";
  if (!fold && !long) {
    const query = "Sam Rivera · acme/web !42";
    expect(await foundInHeadLines(page, query)).toEqual([query]);
  }
  for (const number of ["!42", "#7"]) {
    const shownNumbers = page.getByText(number, { exact: true });
    await expect(shownNumbers).toHaveCount(fold && number === "#7" ? 2 : 1);
    for (const one of await shownNumbers.all())
      expect(
        await one.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return element.contains(
            document.elementFromPoint(box.right - 2, box.top + box.height / 2),
          );
        }),
      ).toBe(true);
  }
}

test("a delayed answer opens with its question across a local message", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto(`${fixture("bot-chat-outside")}?view=delivery&delayed`);
  const lines = page.getByTestId("outside-fold");
  await expect(lines).toHaveCount(2);
  await lines.first().getByRole("button").click();
  await page.getByRole("button", { name: /Omar Farouk/ }).click();
  const answer = page.getByText("Yes, archived projects are in the export.", {
    exact: true,
  });
  await expect(answer).toBeVisible();
  const boundary = page.getByText("I checked the export settings.", {
    exact: true,
  });
  expect((await boxOf(answer)).y).toBeLessThan((await boxOf(boundary)).y);
  await lines.last().getByRole("button").click();
  await expect(page.getByRole("button", { name: /Priya Shah/ })).toBeVisible();
  await expect(answer).toHaveCount(1);
});

for (const width of [390, 1440]) {
  const url = `${fixture("bot-chat-outside")}?view=delivery`;
  const answer = "Yes, archived projects are in the export.";

  test(`one Slack delivery at ${String(width)}px in Focused`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(url);
    await page.getByTestId("outside-fold").getByRole("button").click();
    await page.getByRole("button", { name: /Omar Farouk/ }).click();
    await expect(page.getByText(answer, { exact: true })).toBeVisible();
    await expect(page.getByText("Sent to #support")).toHaveCount(0);
  });

  test(`one Slack delivery at ${String(width)}px in Detailed`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`${url}&detailed`);
    const toggle = page.getByRole("button", {
      name: /Sent to #support/,
      expanded: false,
    });
    await expect(toggle).toContainText(answer);
    await page.evaluate(() => document.fonts.ready);
    const before = await boxOf(toggle);
    await toggle.click();
    const opened = page.getByRole("button", {
      name: /Sent to #support/,
      expanded: true,
    });
    await expect(page.getByText(answer, { exact: true })).toBeVisible();
    const label = page.getByText("Sent to #support", { exact: true });
    await expect(label).toHaveCount(1);
    expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await expect(
      page.getByRole("button", { name: "Open in Slack" }),
    ).toBeVisible();
    expect(await boxOf(opened)).toEqual(before);
    await opened.click();
    await expect(toggle).toContainText(answer);
  });
}

for (const colorScheme of ["dark", "light"] as const) {
  for (const width of [1440, 390, 240]) {
    test(`failed delivery at ${String(width)} in ${colorScheme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: width === 1440 ? 960 : 844 });
      await page.emulateMedia({ colorScheme });
      await page.goto(fixture("bot-chat-outside") + "?view=activity");
      const retry = page.getByRole("button", { name: "Try again" });
      await expect(retry).toBeEnabled();
      const filter = page.getByRole("button", { name: /Not sent 1/ });
      const name = "delivery-" + String(width) + "-" + colorScheme;
      await picture(page, testInfo, name + "-all");
      const border = () =>
        filter.evaluate((button) => getComputedStyle(button).borderColor);
      const normal = await border();
      await filter.click();
      await expect(filter).toHaveAttribute("aria-pressed", "true");
      await retry.click();
      const text = page.getByText(/Not sent · The app/);
      await expect(text).toBeVisible();
      await picture(page, testInfo, name + "-retry");
      const dismiss = page.getByRole("button", { name: "Dismiss" });
      const message = await boxOf(text);
      const cross = await boxOf(dismiss);
      expect
        .soft(cross.y + cross.height / 2)
        .toBeLessThan(message.y + message.height);
      expect.soft(cross.x).toBeGreaterThanOrEqual(message.x + message.width);
      expect.soft(await border()).not.toEqual(normal);
      const channel = await boxOf(page.getByText("#eng", { exact: true }));
      const sender = await boxOf(
        page.getByRole("button", { name: /Mia Chen/ }),
      );
      expect(channel.y + channel.height).toBeLessThanOrEqual(sender.y);
      expect(cross.x + cross.width).toBeLessThanOrEqual(width);
    });
  }
}

for (const width of [1350, 1440]) {
  test(`a place and Show all share the column beside the chat at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(fixture("bot-chat-outside") + "?view=lists");
    const chat = page.getByTestId("source-chat");
    const columns = page.locator("[data-split-child]");
    const cards = chat.getByTestId("outside-activity-cards");
    await chat.getByTestId("outside-fold").getByRole("button").click();
    const support = cards.getByRole("button", { name: /#support/ });
    await support.click();
    await expect(columns).toHaveCount(2);
    const half = (await boxOf(chat)).width;
    await cards.getByRole("button", { name: "Show all 46" }).click();
    const all = page.getByRole("button", { name: "Close all" });
    await expect(all).toHaveAttribute("aria-pressed", "true");
    await expect(columns).toHaveCount(2);
    expect((await boxOf(chat)).width).toBe(half);
    await support.click();
    const place = page.getByRole("button", { name: /Close .*support/ });
    await expect(place).toHaveAttribute("aria-pressed", "true");
    await place.click();
    await expect(all).toBeVisible();
    await all.click();
    await expect(columns).toHaveCount(1);
    expect((await boxOf(chat)).width).toBe(width);
  });
}

for (const [view, writer, question] of [
  ["delivery", "Omar Farouk", "Does the export include archived projects?"],
  ["activity", "Mia Chen", "Can you invite me to the channel?"],
] as const) {
  for (const position of ["above", "beside"] as const) {
    test(`a narrow desktop column keeps the ${view} preview and message readable with buttons ${position}`, async ({
      page,
    }) => {
      // Three columns between the sidebars leave 250px each, with desktop bubbles.
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(
        `${fixture("bot-chat-outside")}?view=${view}&messageButtons=${position}`,
      );
      await page.addStyleTag({
        content: "html { font-size: 15px; } #root { width: 250px; }",
      });
      if (view === "delivery")
        await page.getByTestId("outside-fold").getByRole("button").click();
      const row = page.getByRole("button", { name: new RegExp(writer) });
      await expect(row).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const sender = await boxOf(row.getByText(writer, { exact: true }));
      const preview = await boxOf(row.getByText(question, { exact: true }));
      expect(preview.y).toBeGreaterThanOrEqual(sender.y + sender.height);
      expect(preview.width).toBeGreaterThan((await boxOf(row)).width * 0.65);
      await row.click();
      const bubble = page
        .locator('[data-courier-highlight-surface="person"]')
        .filter({ hasText: question });
      await expect(bubble).toBeVisible();
      await bubble.hover();
      const messageColumn = bubble.locator(
        "xpath=ancestor::*[@data-courier-bubble-group][1]",
      );
      const actions = messageColumn.locator(
        '[data-testid="courier-bubble-line"]',
      );
      await expect(actions).toBeVisible();
      const frame = await boxOf(bubble);
      // Only the delivery has a time inside this person's bubble.
      if (view === "delivery") {
        const label = await boxOf(bubble.locator("time"));
        expect(label.x).toBeGreaterThanOrEqual(frame.x);
        expect(label.x + label.width).toBeLessThanOrEqual(
          frame.x + frame.width,
        );
      }
      if (position === "above") {
        await expect(actions.locator("[data-courier-action-dots]")).toHaveCount(
          0,
        );
        await expectActionsShown(actions);
        const copy = actions.getByRole("button", { name: "Copy text" });
        expect(await isHitAtCentre(copy)).toBe(true);
        const pill = await boxOf(actions);
        expect(pill.y).toBeLessThan(frame.y);
        expect(pill.y + pill.height).toBeGreaterThan(frame.y);
        expect(
          await bubble.evaluate((el) =>
            getComputedStyle(el).getPropertyValue("--courier-dots-inset"),
          ),
        ).toBe("");
        expect(frame.width).toBeGreaterThan((await boxOf(row)).width * 0.75);
        expect(
          Math.abs(frame.width - (await boxOf(messageColumn)).width),
        ).toBeLessThanOrEqual(1);
        return;
      }
      const layout = await bubble.evaluate((element, activity) => {
        const bubbleBox = element.getBoundingClientRect();
        const messageColumn = element.closest<HTMLElement>(
          "[data-courier-bubble-group]",
        );
        if (messageColumn === null)
          throw new Error("message column is missing");
        const line = messageColumn.querySelector<HTMLElement>(
          '[data-testid="courier-bubble-line"]',
        );
        if (line === null) throw new Error("message action line is missing");
        const dots = messageColumn.querySelector<HTMLElement>(
          "[data-courier-action-dots]",
        );
        if (dots === null) throw new Error("message action dots are missing");
        const marks =
          element
            .closest<HTMLElement>("[data-chat-transcript]")
            ?.querySelector<HTMLElement>(
              '[data-testid="chat-turn-minimap-hit-strip"]',
            ) ?? null;
        const style = getComputedStyle(element);
        const inset = activity
          ? 2.375 *
            Number.parseFloat(
              getComputedStyle(document.documentElement).fontSize,
            )
          : Number.parseFloat(style.getPropertyValue("--courier-dots-inset"));
        return {
          bubbleWidth: bubbleBox.width,
          messageColumnWidth: messageColumn.getBoundingClientRect().width,
          inset,
          bubbleRight: bubbleBox.right,
          lineRight: line.getBoundingClientRect().right,
          dotsLeft: dots.getBoundingClientRect().left,
          dotsRight: dots.getBoundingClientRect().right,
          marksLeft: marks?.getBoundingClientRect().left ?? null,
        };
      }, view === "activity");
      expect(layout.inset).toBeGreaterThan(0);
      const listRight = await bubble.evaluate((element) => {
        for (
          let ancestor = element.parentElement;
          ancestor !== null;
          ancestor = ancestor.parentElement
        ) {
          const overflow = getComputedStyle(ancestor);
          if (
            /auto|scroll/u.test(`${overflow.overflowX} ${overflow.overflowY}`)
          ) {
            const bounds = ancestor.getBoundingClientRect();
            return bounds.left + ancestor.clientLeft + ancestor.clientWidth;
          }
        }
        throw new Error("chat list is missing");
      });
      const freeRoomRight = layout.marksLeft ?? listRight;
      expect(Math.abs(layout.lineRight - freeRoomRight)).toBeLessThanOrEqual(1);
      expect(
        Math.abs(
          layout.bubbleWidth - (layout.messageColumnWidth - layout.inset),
        ),
      ).toBeLessThanOrEqual(1);
      expect(layout.dotsLeft).toBeGreaterThanOrEqual(layout.bubbleRight - 0.5);
      expect(layout.dotsRight).toBeLessThanOrEqual(listRight + 0.5);
    });
  }
}

test("web addresses read left to right in outside messages and replies", async ({
  page,
}) => {
  await page.goto(fixture("bot-chat-outside") + "?view=links&detailed");
  for (const path of ["ar", "he", "chat", "reply"]) {
    const url = "https://example.org/" + path;
    const link = page.getByRole("link", { name: url, exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", url);
    // The DOM text stays in source order even when the glyphs are reversed.
    const positions = await link.evaluate((anchor) => {
      const text = anchor.firstChild;
      if (!(text instanceof Text)) throw new Error("Expected a text link");
      const range = document.createRange();
      const left = (index: number): number => {
        range.setStart(text, index);
        range.setEnd(text, index + 1);
        return range.getBoundingClientRect().left;
      };
      return [left(0), left(text.length - 1)];
    });
    expect.soft(positions[0], url).toBeLessThan(positions[1]);
  }
});
