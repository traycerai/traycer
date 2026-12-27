import { expect, test, type Page } from "@playwright/test";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";
import { expectAnswersHoldPlaces } from "./support/held-answers.ts";

// What a bot proposes to watch in GitLab, one picture per board, as wide as the
// app's window and as a phone: the card names the service, the place and the
// event, and its answers stay contained at desktop and phone widths.

const FORMS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const;
const GITLAB_STANDING_LABEL = "Allow this bot to set up future GitLab alerts";

const CARDS = [
  {
    board: "c-allow",
    place: "acme/web",
    event: "New merge requests",
    answers: ["Not now", GITLAB_STANDING_LABEL, "Allow"],
    kind: "Trigger",
    person: "Review every new merge request in acme/web.",
    after: "Trigger added",
  },
  {
    board: "c-hello",
    place: "All connected projects",
    event: "New merge requests",
    answers: ["Not now", GITLAB_STANDING_LABEL, "Allow"],
    kind: "Trigger",
    person: "Connect GitLab.",
    after: "Trigger added",
  },
  {
    board: "c-raise",
    place: "acme/infra",
    event: "Failed pipelines",
    answers: ["Not now", "Allow"],
    kind: "Resume trigger",
    person: "The nightly build on acme/infra breaks a lot this week.",
    after: "Trigger resumed",
  },
] as const;

async function open(page: Page, board: string): Promise<void> {
  await page.goto(`${fixture("gitlab-trigger-cards")}?scene=${board}`);
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

for (const { width, height } of FORMS) {
  test.describe(`${String(width)}px`, () => {
    test.use({ viewport: { width, height } });

    for (const { board, place, event, answers, kind, person, after } of CARDS) {
      test(board, async ({ page }, testInfo) => {
        await open(page, board);
        const card = page.getByRole("region", { name: "Proposed trigger" });
        for (const words of ["Needs you", kind, "GitLab", place, event])
          await expect(card).toContainText(words);
        const buttons = card.getByRole("button");
        await expect(buttons).toHaveText([...answers]);
        const outer = await boxOf(card);
        const asked = await boxOf(page.getByText(person));
        expect(asked.y + asked.height).toBeLessThanOrEqual(outer.y);
        const boxes = await Promise.all(
          answers.map((name) =>
            boxOf(card.getByRole("button", { name, exact: true })),
          ),
        );
        for (const box of boxes) {
          expect(box.x).toBeGreaterThanOrEqual(outer.x);
          expect(box.x + box.width).toBeLessThanOrEqual(outer.x + outer.width);
        }
        if (width > 390) {
          for (const box of boxes)
            expect(
              Math.abs(
                box.y + box.height / 2 - (boxes[0].y + boxes[0].height / 2),
              ),
            ).toBeLessThanOrEqual(1);
        } else if (answers.length === 3) {
          const standing = boxes[1];
          const allow = boxes[answers.indexOf("Allow")];
          expect(standing.height).toBeGreaterThan(allow.height);
          for (let left = 0; left < boxes.length; left += 1) {
            for (let right = left + 1; right < boxes.length; right += 1) {
              const a = boxes[left];
              const b = boxes[right];
              const overlaps =
                a.x < b.x + b.width &&
                a.x + a.width > b.x &&
                a.y < b.y + b.height &&
                a.y + a.height > b.y;
              expect(overlaps).toBe(false);
            }
          }
        }
        await nextFrames(page, 2);
        await page.screenshot({
          path: testInfo.outputPath(`${board}-${String(width)}.png`),
        });

        await card.getByRole("button", { name: "Allow", exact: true }).click();
        await expect(page.getByText(after)).toBeVisible();
      });
    }

    for (const { board, op, adding, right } of [
      {
        board: "c-allow",
        op: "mentions.list",
        adding: ["Allow", GITLAB_STANDING_LABEL],
        right: "may",
      },
      {
        board: "c-allow",
        op: "mentions.list",
        adding: ["Allow", GITLAB_STANDING_LABEL],
        right: "may_not",
      },
      {
        board: "c-allow",
        op: "standing.list",
        adding: [GITLAB_STANDING_LABEL, "Allow"],
        right: "may",
      },
      {
        board: "c-raise",
        op: "mentions.list",
        adding: ["Allow"],
        right: "may",
      },
    ] as const) {
      test(`${board}: the answers keep their places once ${op} says ${right}`, async ({
        page,
      }) => {
        await open(page, `${board}&held=${op}&right=${right}`);
        await expectAnswersHoldPlaces({
          page,
          card: page.getByRole("region", { name: "Proposed trigger" }),
          op,
          adding,
          mayAdd: right === "may",
        });
      });
    }

    test("c-hello-on", async ({ page }, testInfo) => {
      await open(page, "c-hello-on");
      const line = page.getByRole("button", {
        name: "All connected projects · New merge requests",
      });
      await expect(line).toBeInViewport({ ratio: 1 });
      const told = await boxOf(page.getByText(/^GitLab is connected\./));
      expect(told.y + told.height).toBeLessThanOrEqual((await boxOf(line)).y);
      await expect(
        page.getByRole("region", { name: "Proposed trigger" }),
      ).toHaveCount(0);
      await nextFrames(page, 2);
      await page.screenshot({
        path: testInfo.outputPath(`c-hello-on-${String(width)}.png`),
      });
    });
  });
}
