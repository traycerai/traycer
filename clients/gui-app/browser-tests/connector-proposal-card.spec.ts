import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

type ProposalScene =
  | "chat-1"
  | "chat-reading"
  | "chat-reading-ended"
  | "chat-waiting"
  | "chat-trouble"
  | "chat-code"
  | "chat-role"
  | "chat-role-ended"
  | "approved"
  | "chat-viewer"
  | "chat-2"
  | "phone-chat"
  | "linear-chat-1"
  | "linear-chat-waiting"
  | "linear-chat-admin"
  | "linear-chat-admin-reading"
  | "linear-chat-no-teams"
  | "linear-chat-no-teams-reading"
  | "github-chat-1"
  | "github-chat-waiting";

interface ProposalAttemptAnswer {
  readonly kind: "result";
  readonly result: Readonly<Record<string, unknown>>;
}

declare global {
  interface Window {
    __connectorProposalCard?: {
      readonly ready: boolean;
      readonly show: (scene: ProposalScene) => Promise<void>;
      readonly answer: (
        operation: string,
        answer: ProposalAttemptAnswer,
      ) => void;
      readonly release: () => void;
      readonly opened: () => readonly string[];
    };
  }
}

const SHOTS_DIR = process.env.CONNECTOR_PROPOSAL_SHOTS_DIR;

const VIEWPORTS = [
  { width: 1152, height: 700 },
  { width: 390, height: 844 },
] as const;

const THEMES = ["dark", "light"] as const;
type Theme = (typeof THEMES)[number];

async function openScene(page: Page, scene: ProposalScene): Promise<void> {
  await page.goto(`${fixture("connector-proposal-card")}?scene=${scene}`);
  await page.waitForFunction(
    () => window.__connectorProposalCard?.ready === true,
  );
}

async function openFixture(page: Page, theme: Theme): Promise<void> {
  await openScene(page, "chat-1");
  if (theme === "dark") {
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  } else {
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  }
}

async function showScene(page: Page, scene: ProposalScene): Promise<void> {
  // Each scene remounts the card. The outgoing card can already have the
  // expected buttons while React is still committing the next scene.
  const previous = await cardContainer(page).elementHandle();
  await page.evaluate(
    (target) => window.__connectorProposalCard?.show(target),
    scene,
  );
  await page.waitForFunction((card) => !card.isConnected, previous);
  await previous.dispose();
}

function cardContainer(page: Page): Locator {
  return page.getByTestId("connector-proposal");
}

function cardFrame(page: Page): Locator {
  return cardContainer(page).locator(":scope > div");
}

/** Asserts card width, column fill at 390 px, button touch height, and zero overflow. */
async function expectCardLayout(
  page: Page,
  width: number,
  scene: ProposalScene,
): Promise<void> {
  await nextFrames(page, 2);
  const frame = cardFrame(page);
  await expect(frame).toBeVisible();
  const column = page.getByTestId("proposal-column");
  const cardBox = await boxOf(frame);
  const columnBox = await boxOf(column);

  expect(cardBox.width, `${scene} max width`).toBeLessThanOrEqual(512.5);
  if (width === 390) {
    expect(
      Math.abs(cardBox.width - columnBox.width),
      `${scene} fills 390px column`,
    ).toBeLessThanOrEqual(0.5);
  }

  const overflow = await frame.evaluate((element, viewportWidth) => {
    const pageOverflow =
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth;
    const cardRect = element.getBoundingClientRect();
    const cardScroll = element.scrollWidth - element.clientWidth;
    const outsideCard = [...element.querySelectorAll("*")]
      .filter((child) => {
        const box = child.getBoundingClientRect();
        return (
          box.width > 0 &&
          (box.left < cardRect.left - 0.5 ||
            box.right > cardRect.right + 0.5 ||
            box.left < -0.5 ||
            box.right > viewportWidth + 0.5)
        );
      })
      .map((child) => child.textContent);
    const menus = [...document.querySelectorAll('[role="menu"]')];
    const outsideMenu = menus
      .filter((menu) => {
        const box = menu.getBoundingClientRect();
        return (
          menu.scrollWidth > menu.clientWidth + 1 ||
          box.left < -0.5 ||
          box.right > viewportWidth + 0.5
        );
      })
      .map((menu) => menu.textContent);
    return { pageOverflow, cardScroll, outsideCard, outsideMenu };
  }, width);

  expect(overflow, `${scene} overflow`).toEqual({
    pageOverflow: 0,
    cardScroll: 0,
    outsideCard: [],
    outsideMenu: [],
  });

  if (width === 390) {
    const buttons = await frame
      .locator('button:not([data-size="inline-xs"])')
      .all();
    if (scene !== "chat-2") {
      expect(buttons.length, `${scene} action buttons`).toBeGreaterThan(0);
    }
    for (const button of buttons) {
      const label = (await button.textContent()) ?? "button";
      const box = await boxOf(button);
      expect(
        box.height,
        `${scene} button "${label}" height at 390px`,
      ).toBeGreaterThanOrEqual(44);
    }
  }
}

/** Both actions stay on the same line, below the identity only in narrow chats. */
async function expectPromptActionsOrder(
  page: Page,
  scene: ProposalScene,
): Promise<void> {
  const frame = cardFrame(page);
  const buttons = frame.getByRole("button");
  await expect(buttons).toHaveText(["Not now", "Connect"]);

  const cardBox = await boxOf(frame);
  const dismiss = frame.getByRole("button", { name: "Not now", exact: true });
  const connect = frame.getByRole("button", { name: "Connect", exact: true });
  const notNowBox = await boxOf(dismiss);
  const connectBox = await boxOf(connect);
  const radius = await dismiss.evaluate(
    (button) => getComputedStyle(button).borderRadius,
  );
  await expect(connect).toHaveCSS("border-radius", radius);
  await expect(frame.locator("[data-request-card]")).toHaveCSS(
    "border-radius",
    radius,
  );

  const mark = await boxOf(frame.locator("img:visible").first());
  expect(notNowBox.x + notNowBox.width).toBeLessThanOrEqual(connectBox.x);
  expect(notNowBox.y + notNowBox.height / 2).toBeCloseTo(
    connectBox.y + connectBox.height / 2,
    0,
  );
  if (cardBox.width < 448) {
    expect(mark.y + mark.height).toBeLessThanOrEqual(connectBox.y);
    await expect(dismiss).toHaveCSS("opacity", "1");
  } else {
    expect(mark.y + mark.height / 2).toBeCloseTo(
      connectBox.y + connectBox.height / 2,
      0,
    );
    await page.mouse.move(0, 0);
    await expect(dismiss).toHaveCSS("opacity", "0");
    await frame.hover();
    await expect(dismiss).toHaveCSS("opacity", "1");
  }
  const rightInset =
    cardBox.x + cardBox.width - (connectBox.x + connectBox.width);
  expect(rightInset, `${scene} right end`).toBeCloseTo(17, 0);
}

async function saveShot(
  page: Page,
  scene: ProposalScene,
  width: number,
  theme: Theme,
): Promise<void> {
  if (SHOTS_DIR === undefined) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({
    path: path.join(SHOTS_DIR, `${scene}-${String(width)}-${theme}.png`),
  });
}

for (const theme of THEMES) {
  for (const viewport of VIEWPORTS) {
    test.describe(`${theme} at ${String(viewport.width)}px`, () => {
      test.use({
        colorScheme: theme,
        viewport,
        hasTouch: viewport.width === 390,
      });

      test("Sentry approval, viewer, connected, phone and Linear need scenes fit without overflow", async ({
        page,
      }) => {
        await openFixture(page, theme);
        const frame = cardFrame(page);

        await expect(
          frame.getByRole("button", { name: "Connect", exact: true }),
        ).toBeEnabled();
        await expectPromptActionsOrder(page, "chat-1");
        await expectCardLayout(page, viewport.width, "chat-1");
        await saveShot(page, "chat-1", viewport.width, theme);

        await showScene(page, "phone-chat");
        await expect(
          frame.getByRole("button", { name: "Connect", exact: true }),
        ).toBeEnabled();
        await expectPromptActionsOrder(page, "phone-chat");
        await expectCardLayout(page, viewport.width, "phone-chat");
        await saveShot(page, "phone-chat", viewport.width, theme);

        const staticScenes: ReadonlyArray<{
          readonly scene: ProposalScene;
          readonly text: string;
        }> = [
          { scene: "chat-role", text: "Waiting for a Sentry admin · Acme" },
          { scene: "chat-role-ended", text: "The link has ended · Acme" },
          { scene: "approved", text: "A Sentry admin approved Acme" },
          {
            scene: "chat-viewer",
            text: "You can't change connectors in Acme Team",
          },
          { scene: "chat-2", text: "Connected · Acme" },
          { scene: "linear-chat-admin", text: "Needs a Linear admin · Acme" },
          {
            scene: "linear-chat-no-teams",
            text: "Connected · Acme · No Linear teams yet",
          },
        ];

        for (const { scene, text } of staticScenes) {
          await showScene(page, scene);
          await expect(frame.getByText(text)).toBeVisible();
          await expectCardLayout(page, viewport.width, scene);
          await saveShot(page, scene, viewport.width, theme);
        }
      });

      test("Sentry connecting, trouble menu and return code focus and fit, with Linear and GitHub", async ({
        page,
      }) => {
        await openFixture(page, theme);
        const frame = cardFrame(page);

        const connect = frame.getByRole("button", {
          name: "Connect",
          exact: true,
        });
        await expect(connect).toBeEnabled();
        const radius = await connect.evaluate(
          (button) => getComputedStyle(button).borderRadius,
        );
        await connect.click();
        await expect(
          frame.getByText("Finish connecting in your browser"),
        ).toBeVisible();
        const reopen = frame.getByRole("button", { name: "Reopen" });
        await expect(reopen).toBeEnabled();
        await expect(reopen).toHaveCSS("border-radius", radius);
        expect((await boxOf(reopen)).height).toBeLessThanOrEqual(45);
        const launches = () =>
          page.evaluate(() => window.__connectorProposalCard?.opened());
        await expect.poll(launches).toHaveLength(1);
        await reopen.click();
        await expect.poll(launches).toHaveLength(2);
        await expectCardLayout(page, viewport.width, "chat-waiting");
        await saveShot(page, "chat-waiting", viewport.width, theme);

        const trouble = frame.getByRole("button", {
          name: "Having trouble?",
          exact: true,
        });
        await trouble.press("Enter");
        const enterCode = page.getByRole("menuitem", {
          name: "Enter return code",
          exact: true,
        });
        await expect(enterCode).toBeVisible();
        await expectCardLayout(page, viewport.width, "chat-trouble");
        await saveShot(page, "chat-trouble", viewport.width, theme);

        await page.evaluate(() =>
          window.__connectorProposalCard?.answer("preview", {
            kind: "result",
            result: { kind: "preview", workspaceLabel: "Acme" },
          }),
        );
        await enterCode.click();
        await page.mouse.move(0, 0);
        const codeField = frame.getByLabel("Return code");
        await expect(codeField).toBeFocused();

        await page.keyboard.type("7K4MQ2XD");
        await expect(codeField).toHaveValue("7K4M-Q2XD");
        await expect(frame.getByText("Sentry · Acme")).toBeVisible();
        await expectCardLayout(page, viewport.width, "chat-code");
        await saveShot(page, "chat-code", viewport.width, theme);

        await frame.getByRole("button", { name: "Back", exact: true }).click();
        await frame
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await expect(
          frame.getByRole("button", { name: "Connect", exact: true }),
        ).toBeEnabled();

        const others: ReadonlyArray<{
          readonly name: string;
          readonly prompt: ProposalScene;
          readonly waiting: ProposalScene;
        }> = [
          {
            name: "Linear",
            prompt: "linear-chat-1",
            waiting: "linear-chat-waiting",
          },
          {
            name: "GitHub",
            prompt: "github-chat-1",
            waiting: "github-chat-waiting",
          },
        ];

        for (const other of others) {
          await showScene(page, other.prompt);
          const otherConnect = frame.getByRole("button", {
            name: "Connect",
            exact: true,
          });
          await expect(otherConnect).toBeEnabled();
          await expectPromptActionsOrder(page, other.prompt);
          await expectCardLayout(page, viewport.width, other.prompt);
          await saveShot(page, other.prompt, viewport.width, theme);

          await otherConnect.click();
          await expect(
            frame.getByText("Finish connecting in your browser"),
          ).toBeVisible();
          await expectCardLayout(page, viewport.width, other.waiting);
          await saveShot(page, other.waiting, viewport.width, theme);

          await frame
            .getByRole("button", { name: "Cancel", exact: true })
            .click();
          await expect(
            frame.getByRole("button", { name: "Connect", exact: true }),
          ).toBeEnabled();
        }
      });
    });
  }
}

// A press meant for "Not now" must never find Connect under it.
for (const viewport of VIEWPORTS) {
  for (const [scene, verb] of [
    ["chat-reading", "Connect"],
    ["chat-reading-ended", "Reconnect"],
  ] as const) {
    test(`${scene} at ${String(viewport.width)}px: ${verb} lands where Connect waited`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await openScene(page, scene);
      const answer = (name: string): Locator =>
        cardFrame(page).getByRole("button", { name, exact: true });
      await expect(answer("Not now")).toBeEnabled();
      await expect(answer("Connect")).toBeDisabled();
      await nextFrames(page, 2);
      const declined = await boxOf(answer("Not now"));
      const waited = await boxOf(answer("Connect"));

      await page.evaluate(() => window.__connectorProposalCard?.release());

      await expect(answer(verb)).toBeEnabled();
      await nextFrames(page, 2);
      const declines = await boxOf(answer("Not now"));
      const connects = await boxOf(answer(verb));
      expect([declines.x, declines.width]).toEqual([
        declined.x,
        declined.width,
      ]);
      expect([connects.x, connects.width]).toEqual([waited.x, waited.width]);
    });
  }

  for (const [scene, names] of [
    ["linear-chat-admin-reading", ["Copy link for an admin", "Cancel"]],
    ["linear-chat-no-teams-reading", ["Open Linear"]],
  ] as const) {
    test(`${scene} at ${String(viewport.width)}px: nothing lands where an answer stood`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await openScene(page, scene);
      const buttons = cardFrame(page).getByRole("button");
      await expect(buttons).toHaveText(["Not now", "Connect"]);
      await nextFrames(page, 2);
      const answersEnd = Math.max(
        ...(await Promise.all((await buttons.all()).map(boxOf))).map(
          (box) => box.y + box.height,
        ),
      );

      await page.evaluate(() => window.__connectorProposalCard?.release());

      await expect(buttons).toHaveText([...names]);
      await nextFrames(page, 2);
      for (const button of await buttons.all())
        expect((await boxOf(button)).y).toBeGreaterThanOrEqual(answersEnd);
    });
  }
}
