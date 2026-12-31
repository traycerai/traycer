import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

const SHOTS_DIR = process.env.CONNECTOR_PROPOSAL_SHOTS_DIR;

const NO_INCIDENTS = "so I can’t see new incidents.";
const ACCESS_ENDED =
  "I can’t see new incidents until someone reconnects PagerDuty.";
const SWITCHED_OFF = `Someone switched off Traycer’s webhook in PagerDuty, ${NO_INCIDENTS}`;
const DELETED = `Someone deleted Traycer’s webhook in PagerDuty, ${NO_INCIDENTS}`;

const SCENES = [
  {
    scene: "ended-chat",
    words: ACCESS_ENDED,
    title: "PagerDuty access ended",
    buttons: ["Reconnect"],
  },
  {
    scene: "ended-member",
    words: ACCESS_ENDED,
    title: "PagerDuty access ended",
    buttons: ["Copy message"],
  },
  {
    scene: "ended-back",
    words: ACCESS_ENDED,
    title: "PagerDuty connected",
    buttons: [],
  },
  {
    scene: "webhook-off-chat",
    words: SWITCHED_OFF,
    title: "PagerDuty webhook off",
    buttons: ["Switch on"],
  },
  {
    scene: "webhook-gone-chat",
    words: DELETED,
    title: "PagerDuty webhook deleted",
    buttons: ["Switch on"],
  },
  {
    scene: "webhook-member",
    words: SWITCHED_OFF,
    title: "PagerDuty webhook off",
    buttons: ["Copy message"],
  },
  {
    scene: "webhook-back",
    words: SWITCHED_OFF,
    title: "PagerDuty’s webhook is on again",
    buttons: [],
  },
] as const;

/**
 * A note that has no card: a later one has it, the bot asks what to do, or the
 * service isn't offered to anyone who hasn't connected it.
 */
const BARE_SCENES = [
  { scene: "ended-older", words: ACCESS_ENDED },
  {
    scene: "chat-disconnected",
    words: `Dana Reed disconnected PagerDuty, ${NO_INCIDENTS}`,
  },
  {
    scene: "other-account-chat",
    words: "PagerDuty is now connected to globex. I was watching acme.",
  },
] as const;

async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS_DIR === undefined) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) });
}

for (const colorScheme of ["dark", "light"] as const) {
  for (const viewport of [
    { width: 1152, height: 700 },
    { width: 390, height: 844 },
  ]) {
    test.describe(`${colorScheme} at ${String(viewport.width)}px`, () => {
      test.use({ colorScheme, viewport });

      for (const { scene, words, title, buttons } of SCENES) {
        test(`${scene} fits, with buttons a finger can press`, async ({
          page,
        }) => {
          await page.goto(
            `${fixture("connector-proposal-card")}?scene=${scene}`,
          );
          const card = page.getByRole("group", { name: title });
          await expect(card).toBeVisible();
          await expect(card.getByRole("button")).toHaveText([...buttons]);
          await expect(page.getByText(words)).toBeVisible();
          await nextFrames(page, 2);

          const box = await boxOf(card);
          const column = await boxOf(page.getByTestId("proposal-column"));
          expect(box.width).toBeCloseTo(Math.min(560, column.width), 0);
          expect(
            await card.evaluate((element) => {
              const { right } = element.getBoundingClientRect();
              return [...element.querySelectorAll("*")]
                .filter(
                  (child) => child.getBoundingClientRect().right > right + 0.5,
                )
                .map((child) => child.textContent);
            }),
          ).toEqual([]);
          for (const button of await card.getByRole("button").all()) {
            const { height } = await boxOf(button);
            if (viewport.width === 390)
              expect(height).toBeGreaterThanOrEqual(44);
          }
          await shoot(
            page,
            `${scene}-${String(viewport.width)}-${colorScheme}`,
          );
        });
      }

      for (const { scene, words } of BARE_SCENES) {
        test(`${scene} is the bot's words alone`, async ({ page }) => {
          await page.goto(
            `${fixture("connector-proposal-card")}?scene=${scene}`,
          );
          await expect(page.getByText(words)).toBeVisible();
          await nextFrames(page, 2);
          await expect(page.getByTestId("connector-ended")).toHaveCount(0);
          await shoot(
            page,
            `${scene}-${String(viewport.width)}-${colorScheme}`,
          );
        });
      }

      test("a webhook PagerDuty won't switch on says why", async ({ page }) => {
        await page.goto(
          `${fixture("connector-proposal-card")}?scene=webhook-refused`,
        );
        const card = page.getByRole("group", {
          name: "PagerDuty webhook deleted",
        });
        await card.getByRole("button", { name: "Switch on" }).click();
        await expect(card.getByRole("button")).toHaveText([
          "Open PagerDuty",
          "Try again",
        ]);
        await nextFrames(page, 2);
        await shoot(
          page,
          `webhook-refused-${String(viewport.width)}-${colorScheme}`,
        );
      });
    });
  }
}

test("the Detailed view draws the bot's words with no bubble", async ({
  page,
}) => {
  await page.goto(
    `${fixture("connector-proposal-card")}?scene=ended-chat&view=detailed`,
  );
  await expect(
    page.getByRole("group", { name: "PagerDuty access ended" }),
  ).toBeVisible();
  await expect(page.getByText(ACCESS_ENDED)).toBeVisible();
  await expect(page.locator("[data-courier-bubble]")).toHaveCount(0);
  await shoot(page, "ended-chat-detailed");
});
