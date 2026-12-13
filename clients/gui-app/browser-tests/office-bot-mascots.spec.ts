import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    __updateOfficeBotAppearance?: (
      chatId: string,
      appearance: {
        readonly mark: { readonly kind: "mascot"; readonly shape: string };
        readonly color: string;
        readonly eyewear: string;
        readonly accessory: string;
      },
    ) => void;
    __officeBotBodyColor?: (chatId: string) => string | null;
  }
}

async function readBotBodyColor(page: Page, chatId: string): Promise<string> {
  const color = await page.evaluate(
    (id) => window.__officeBotBodyColor?.(id) ?? null,
    chatId,
  );
  if (color === null) throw new Error(`no body color for ${chatId}`);
  return color;
}

async function countCanvasPixelsMatchingColor(
  page: Page,
  cssColor: string,
  tolerance: number,
): Promise<{ readonly totalOpaque: number; readonly matching: number }> {
  return page.evaluate(
    ({ color, tol }) => {
      const canvas = document.querySelector(
        '[data-testid="comm-graph-office-canvas"] canvas',
      );
      if (!(canvas instanceof HTMLCanvasElement)) {
        throw new Error("expected office canvas element");
      }
      const ctx = canvas.getContext("2d");
      if (ctx === null) throw new Error("expected 2d context on office canvas");

      const probe = document.createElement("canvas");
      probe.width = 1;
      probe.height = 1;
      const probeCtx = probe.getContext("2d");
      if (probeCtx === null) throw new Error("expected 2d context on probe");
      probeCtx.fillStyle = color;
      probeCtx.fillRect(0, 0, 1, 1);
      const target = probeCtx.getImageData(0, 0, 1, 1).data;

      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let totalOpaque = 0;
      let matching = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] <= 200) continue;
        totalOpaque += 1;
        if (
          Math.abs(data[i] - target[0]) <= tol &&
          Math.abs(data[i + 1] - target[1]) <= tol &&
          Math.abs(data[i + 2] - target[2]) <= tol
        ) {
          matching += 1;
        }
      }
      return { totalOpaque, matching };
    },
    { color: cssColor, tol: tolerance },
  );
}

test("paints bots in their saved mascot colors, repaints live on appearance updates, and shows the matching mascot in the detail panel", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(message.text());
    }
  });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(fixture("office-bot-mascots"));
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(
    page.locator('[data-testid="comm-graph-office-canvas"] canvas').first(),
  ).toBeVisible();
  await nextFrames(page, 6);

  const blueColor = await readBotBodyColor(page, "bot-blue");
  const pinkColor = await readBotBodyColor(page, "bot-pink");
  const amberColor = await readBotBodyColor(page, "bot-amber");

  const blueBefore = await countCanvasPixelsMatchingColor(page, blueColor, 12);
  const pinkBefore = await countCanvasPixelsMatchingColor(page, pinkColor, 12);
  const amberBefore = await countCanvasPixelsMatchingColor(
    page,
    amberColor,
    12,
  );
  expect(blueBefore.totalOpaque).toBeGreaterThan(0);
  expect(blueBefore.matching).toBeGreaterThan(0);
  expect(pinkBefore.matching).toBeGreaterThan(0);
  expect(amberBefore.matching).toBeGreaterThan(0);

  await page.evaluate(() => {
    window.__updateOfficeBotAppearance?.("bot-blue", {
      mark: { kind: "mascot", shape: "cat" },
      color: "#63c58e",
      eyewear: "glasses",
      accessory: "sprout",
    });
  });
  await nextFrames(page, 6);

  const greenColor = await readBotBodyColor(page, "bot-blue");
  const greenAfter = await countCanvasPixelsMatchingColor(page, greenColor, 12);
  const blueAfter = await countCanvasPixelsMatchingColor(page, blueColor, 12);
  expect(greenAfter.matching).toBeGreaterThan(0);
  expect(blueAfter.matching).toBe(0);

  const agentButton = page.getByTestId("comm-graph-office-agent-bot-blue");
  await agentButton.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByTestId("comm-graph-agent-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("bot-mascot-bot-blue")).toBeVisible();

  expect(errors).toEqual([]);
});
