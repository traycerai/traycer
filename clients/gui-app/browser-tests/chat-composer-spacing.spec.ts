import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { QUEUE_CHIP } from "./support/message-queue.ts";
import type { DockState } from "./support/lower-dock-probe.d.ts";

// The space above a chat's message box: from the last message down to the
// first thing under it (a card, the line with the working text and the chips,
// or the box itself), and from each card down to the next of them. A card's
// border may not touch or overlap what stands below it.
//
// COMPOSER_SPACING_SHOTS_DIR=<dir> also writes each picture into <dir>.

const SHOTS_DIR = process.env.COMPOSER_SPACING_SHOTS_DIR;

const LINE = "chat-dock-chip-row";

interface Part {
  readonly name: string;
  readonly top: number;
  readonly bottom: number;
}

/** The cards, the line and the box as they are drawn, from the top down. */
async function partsAboveBox(page: Page): Promise<ReadonlyArray<Part>> {
  return page.evaluate((line) => {
    const selectors: Readonly<Record<string, string>> = {
      "low usage":
        '[data-testid="chat-composer-banner-host"] > div > div > :first-child:not([data-routing-card-state])',
      "switching accounts": '[data-routing-card-state="countdown"]',
      "waiting for the limit": '[data-routing-card-state="waiting"]',
      "switch back": '[data-routing-card-state="return"]',
      approval: '[data-testid="approval-prompt"]',
      "file approval": '[data-testid="file-edit-approval-prompt"]',
      "worker's request": '[data-testid="child-request-slot"]',
      line: `[data-testid="${line}"]`,
      box: "[data-composer-shell]",
    };
    return Object.entries(selectors)
      .flatMap(([name, selector]) =>
        Array.from(document.querySelectorAll(selector), (element) => {
          const { top, bottom } = element.getBoundingClientRect();
          return { name, top, bottom };
        }),
      )
      .filter((part) => part.bottom > part.top)
      .toSorted((a, b) => a.top - b.top);
  }, LINE);
}

/** From each part down to the next: `"low usage > line"`. */
function gapsOf(parts: ReadonlyArray<Part>): Readonly<Record<string, number>> {
  return Object.fromEntries(
    parts
      .slice(1)
      .map((part, index) => [
        `${parts[index].name} > ${part.name}`,
        part.top - parts[index].bottom,
      ]),
  );
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS_DIR === undefined) return;
  await mkdir(SHOTS_DIR, { recursive: true });
  await page.screenshot({
    path: path.join(SHOTS_DIR, `${name.replaceAll(/[^a-z0-9]+/gi, "-")}.png`),
  });
}

// The line with the working text and the chips, at the default 15 px rem.
const LINE_HEIGHT = 26.25;

// Rows end on fractions of a pixel and the list scrolls to whole ones.
const ROUNDING = 1.5;

// Detailed rows end with more room below them.
for (const { width, height, space } of [
  { width: 1000, height: 700, space: { focused: 23.25, detailed: 53 } },
  { width: 390, height: 844, space: { focused: 23.25, detailed: 49.5 } },
]) {
  for (const view of ["focused", "detailed"] as const) {
    for (const chips of [false, true]) {
      for (const card of [false, true]) {
        const extras = `${chips ? "chips" : "no chips"}, ${card ? "a card" : "no card"}`;
        test(`the last message keeps its space at ${width}px in ${view}: ${extras}`, async ({
          page,
        }) => {
          await page.setViewportSize({ width, height });
          await page.goto(
            fixture("courier-old-chat-eye") +
              "?shell&history=new&long=1&theme=dark" +
              (view === "detailed" ? "&detailed" : "") +
              (chips ? "&files" : "") +
              (card ? "&lowUsage" : ""),
          );
          const scroll = page.getByTestId("chat-messages-scroll");
          await expect(scroll.getByText("Checked step 8:")).toBeVisible();
          if (chips) {
            await expect(
              page.getByTestId("chat-dock-compact-strip"),
            ).toBeVisible();
          }
          if (card) {
            await expect(
              page.getByText("is running low on usage"),
            ).toBeVisible();
          }
          const status = page.getByTestId("courier-working-status");
          for (const turn of [null, "running", null]) {
            await page.evaluate(
              (id) => window.__eyeProbe?.setWorking(id),
              turn,
            );
            await expect(status).toHaveCount(turn === null ? 0 : 1);
            await nextFrames(page, 10);
            const end = await scroll
              .locator("[data-row-key]")
              .evaluateAll((rows) =>
                Math.max(
                  ...rows.map(
                    (row) =>
                      row.getBoundingClientRect().bottom -
                      parseFloat(getComputedStyle(row).paddingBottom),
                  ),
                ),
              );
            const parts = await partsAboveBox(page);
            const state = turn === null ? "idle" : "working";
            await shot(page, `${width} ${view} ${extras} ${state}`);
            expect(parts.map((part) => part.name)).toEqual([
              ...(card ? ["low usage"] : []),
              ...(chips || turn !== null ? ["line"] : []),
              "box",
            ]);
            const gap = parts[0].top - end;
            expect(
              Math.abs(gap - space[view]),
              `${String(gap)} px below the last message while ${state}`,
            ).toBeLessThanOrEqual(ROUNDING);
            if (!card) {
              const line = chips || turn !== null ? LINE_HEIGHT : 0;
              const toBox = parts[parts.length - 1].top - end;
              expect(
                Math.abs(toBox - space[view] - line),
                `${String(toBox)} px to the box while ${state}`,
              ).toBeLessThanOrEqual(ROUNDING);
            }
          }
        });
      }
    }
  }
}

type Stand = Pick<DockState, "cards" | "childRequests">;

const ACCOUNT_CARDS = {
  "low usage": "low-usage",
  "switching accounts": "switching",
  "waiting for the limit": "waiting",
  "switch back": "switch-back",
} as const;

/** The cards of each stand, from the top down. */
const STANDS: ReadonlyArray<readonly [ReadonlyArray<string>, Stand]> = [
  ...Object.entries(ACCOUNT_CARDS).map(
    ([name, card]) => [[name], { cards: [card], childRequests: 0 }] as const,
  ),
  [["approval"], { cards: ["approval"], childRequests: 0 }],
  [["file approval"], { cards: ["file-approval"], childRequests: 0 }],
  [["worker's request"], { cards: [], childRequests: 1 }],
  [
    ["low usage", "approval"],
    { cards: ["low-usage", "approval"], childRequests: 0 },
  ],
  [
    ["low usage", "worker's request"],
    { cards: ["low-usage"], childRequests: 1 },
  ],
];

interface Layout {
  readonly query: string;
  /** What only this layout shows. */
  readonly shows: string | null;
  /** The default is 15 px. */
  readonly rem?: number;
  readonly phone?: true;
}

const WAITING = "working=waiting&agents=6&chips=many";
const LAYOUTS: Readonly<Record<string, Layout>> = {
  chips: { query: WAITING, shows: null },
  "no chips": { query: "working=plain&agents=0&chips=none", shows: null },
  "an open list": {
    query: `${WAITING}&list=working`,
    shows: '[data-worker-list="working"]',
  },
  "open requests": {
    query: `${WAITING}&requests=2`,
    shows: '[data-testid="chat-dock-requests-chip"]',
  },
  "a queue": { query: `${WAITING}&queue=1`, shows: QUEUE_CHIP },
  "rows in Detailed": {
    query: `${WAITING}&queue=1&view=detailed&preset=detailed`,
    shows: '[data-testid="queued-message-row"]',
  },
  "small text": { query: `${WAITING}&root=10`, shows: null, rem: 10 },
  "large text": { query: `${WAITING}&root=20`, shows: null, rem: 20 },
  "a phone": { query: WAITING, shows: null, phone: true },
};

for (const [name, layout] of Object.entries(LAYOUTS)) {
  test(`every card stands clear of what is below it with ${name}`, async ({
    page,
  }) => {
    await page.setViewportSize(
      layout.phone ? { width: 390, height: 844 } : { width: 1000, height: 900 },
    );
    await page.goto(
      `${fixture("chat-lower-dock-row")}?theme=dark&${layout.query}`,
    );
    await page.waitForFunction(() => window.__lowerDock?.ready === true);
    await page.evaluate(() => window.__lowerDock?.scrollTo("bottom"));
    const rem = layout.rem ?? 15;
    for (const [cards, stand] of STANDS) {
      // A phone shows a worker's request only after the person opens it.
      if (layout.phone && stand.childRequests > 0) continue;
      const label = cards.join(" and ");
      await page.evaluate((patch) => window.__lowerDock?.set(patch), stand);
      // An approval takes the place of the working text, so without chips
      // nothing is left on the line.
      const line =
        name !== "no chips" || !cards.some((card) => card.endsWith("approval"));
      await expect
        .poll(
          async () => (await partsAboveBox(page)).map((part) => part.name),
          label,
        )
        .toEqual([...cards, ...(line ? ["line"] : []), "box"]);
      if (layout.shows !== null) {
        await expect(page.locator(layout.shows).first()).toBeVisible();
      }
      await nextFrames(page, 4);
      await shot(page, `${name} ${label}`);
      const gaps = gapsOf(await partsAboveBox(page));
      for (const [index, card] of cards.entries()) {
        const below = cards[index + 1] ?? (line ? "line" : "box");
        // An account card keeps a full line of space, the others half.
        const least = card in ACCOUNT_CARDS ? rem : rem / 2;
        expect(
          gaps[`${card} > ${below}`],
          `${label}: below ${card}, ${JSON.stringify(gaps)}`,
        ).toBeGreaterThanOrEqual(least - 0.5);
      }
    }
  });
}
