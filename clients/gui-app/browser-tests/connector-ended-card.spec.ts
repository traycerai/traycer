import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

const SHOTS_DIR = process.env.CONNECTOR_PROPOSAL_SHOTS_DIR;

const SCENES = [
  {
    scene: "ended-chat",
    title: "PagerDuty access ended",
    buttons: ["Reconnect"],
  },
  {
    scene: "ended-member",
    title: "PagerDuty access ended",
    buttons: ["Copy message"],
  },
  { scene: "ended-back", title: "PagerDuty connected", buttons: [] },
] as const;

for (const colorScheme of ["dark", "light"] as const) {
  for (const viewport of [
    { width: 1152, height: 700 },
    { width: 390, height: 844 },
  ]) {
    test.describe(`${colorScheme} at ${String(viewport.width)}px`, () => {
      test.use({ colorScheme, viewport });

      for (const { scene, title, buttons } of SCENES) {
        test(`${scene} fits, with buttons a finger can press`, async ({
          page,
        }) => {
          await page.goto(
            `${fixture("connector-proposal-card")}?scene=${scene}`,
          );
          const card = page.getByRole("group", { name: title });
          await expect(card).toBeVisible();
          await expect(card.getByRole("button")).toHaveText([...buttons]);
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
          if (SHOTS_DIR === undefined) return;
          mkdirSync(SHOTS_DIR, { recursive: true });
          await page.screenshot({
            path: path.join(
              SHOTS_DIR,
              `${scene}-${String(viewport.width)}-${colorScheme}.png`,
            ),
          });
        });
      }
    });
  }
}
