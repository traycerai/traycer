import { expect, test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures";

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 960 },
]) {
  for (const mode of ["split", "complete", "suffix", "resumed", "inline"]) {
    test(`opens around a late reply at ${String(viewport.width)} with index mode ${mode}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      if (mode === "inline")
        await page.route(/\/slack(?:-[^/]*)?\.svg/, (route) => route.abort());
      await page.goto(
        fixture("courier-old-chat-eye") +
          "?shell&history=new&long=1&ahead=64&activity=" +
          mode,
      );
      const rows = page.locator("[data-row-key]");
      if (mode === "split") {
        await page.waitForFunction(() => window.__eyeProbe?.indexPending());
        await nextFrames(page, 4);
        await expect(rows).toHaveCount(0);
        await page.evaluate(() => window.__eyeProbe?.finishIndex());
      }
      if (mode === "inline") {
        await page.waitForFunction(() => window.__eyeProbe?.indexPending());
        await nextFrames(page, 4);
        expect(await page.evaluate(() => window.__eyeProbe?.reads)).toEqual([]);
      } else {
        await page.waitForFunction(
          () => window.__eyeProbe?.gapPending(),
          null,
          {
            timeout: 5000,
          },
        );
        await nextFrames(page, 4);
        await expect(rows).toHaveCount(0);
        const reads = await page.evaluate(() => window.__eyeProbe?.reads);
        expect(reads).toEqual([
          [29, 29],
          [0, 17],
        ]);
      }
      const positions = await page.evaluate(
        async (finish) => {
          window.__eyeProbe?.sendGap();
          const positions = new Map<string, Set<number>>();
          let painted = 0;
          while (painted < 12) {
            await new Promise(requestAnimationFrame);
            for (const row of document.querySelectorAll<HTMLElement>(
              "[data-row-key]",
            )) {
              const key = row.dataset.rowKey;
              const { top, bottom } = row.getBoundingClientRect();
              if (
                !key ||
                top >= window.innerHeight ||
                bottom <= 0 ||
                !row.checkVisibility({
                  checkOpacity: true,
                  checkVisibilityCSS: true,
                })
              )
                continue;
              const line = row.querySelector('[data-testid="outside-fold"]');
              if (line) {
                const logo = line.querySelector("img");
                if (!logo?.naturalWidth)
                  throw new Error("Activity line appeared before its logo");
              }
              const points = positions.get(key) ?? new Set<number>();
              points.add(Math.round(top));
              positions.set(key, points);
            }
            if (positions.size > 0) painted++;
            if (painted === 2 && finish) window.__eyeProbe?.finishIndex();
          }
          return [...positions]
            .filter(([, points]) => points.size > 1)
            .map(([key, points]) => [key, [...points]]);
        },
        mode === "suffix" || mode === "inline",
      );
      if (mode === "inline")
        expect(await page.evaluate(() => window.__eyeProbe?.reads)).toEqual([]);
      expect(positions).toEqual([]);
      await expect(
        page.getByText("Did we finish the review?"),
      ).toBeInViewport();
      await expect(page.getByTestId("outside-fold").last()).toContainText(
        "598",
      );
      if (mode === "inline") {
        const list = page.getByTestId("chat-messages-scroll");
        await list.hover();
        await page.mouse.wheel(0, -10000);
        await expect
          .poll(() => page.evaluate(() => window.__eyeProbe?.reads))
          .toEqual([[0, 0]]);
      }
    });
  }
}

for (const [facts, settled, width] of [
  ["none", "new", 1440],
  ["new&lateKind=missing", "new", 1440],
  ["folded&lateKind=missing", "folded", 1440],
  ["folded&lateKind=updating", "folded", 390],
] as const) {
  test(`events stay grouped while the conversation settles from ${facts}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 930 });
    await page.goto(
      fixture("courier-old-chat-eye") +
        "?shell&uneven=32&activity=events&history=" +
        facts,
    );
    const pane = page.getByTestId("chat-messages-scroll");
    const lines = pane.getByTestId("outside-fold");
    await expect(lines.last()).toContainText("598");
    await nextFrames(page, 8);
    const frames = await pane.evaluate(async (node, state) => {
      window.__eyeProbe?.settleHistory(state, false);
      const samples = [];
      for (let i = 0; i < 24; i++) {
        await new Promise(requestAnimationFrame);
        samples.push({
          grouped:
            node.isConnected &&
            !!node.querySelector('[data-testid="outside-fold"]') &&
            !node.querySelector(
              '[data-row-key^="last-"],[data-row-key^="prior-"]',
            ),
          gap: node.scrollHeight - node.clientHeight - node.scrollTop,
        });
      }
      return samples;
    }, settled);
    expect(frames.every((s) => s.grouped)).toBe(true);
    expect(Math.abs(frames.at(-1)?.gap ?? Infinity)).toBeLessThanOrEqual(1);
    await expect(
      page.getByTestId("courier-detailed-view-toggle"),
    ).toHaveAccessibleName("Detailed view");
    await expect(lines.last()).toContainText("598");
  });
}

for (const [facts, detailed] of [
  ["peer", true],
  ["peer&historyPending", true],
  ["peer&focused", false],
  ["own", false],
] as const) {
  test(`late chat record keeps the selected view for ${facts}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(
      fixture("courier-old-chat-eye") +
        "?shell&uneven=32&activity=events&history=folded&lateRecord=" +
        facts,
    );
    const pane = page.getByTestId("chat-messages-scroll");
    const lines = pane.getByTestId("outside-fold");
    const last = pane.locator('[data-row-key="last-597"]');
    const target = detailed ? last : lines.last();
    await expect(target).toBeInViewport();
    await nextFrames(page, 8);
    const stable = await pane.evaluate(async (node, individual) => {
      const lastTop = () =>
        node.querySelector('[data-row-key="last-597"]')?.getBoundingClientRect()
          .top;
      const top = lastTop();
      window.__eyeProbe?.settleHistory("folded", false);
      for (let i = 0; i < 24; i++) {
        await new Promise(requestAnimationFrame);
        if (!node.isConnected) return false;
        const current = lastTop();
        if (individual) {
          if (
            top === undefined ||
            current === undefined ||
            Math.abs(current - top) > 1
          )
            return false;
        } else if (
          current !== undefined ||
          !node.querySelector('[data-testid="outside-fold"]')
        ) {
          return false;
        }
      }
      return true;
    }, detailed);
    expect(stable).toBe(true);
    await expect(
      page.getByTestId("courier-detailed-view-toggle"),
    ).toHaveAccessibleName(detailed ? "Leave detailed view" : "Detailed view");
    if (detailed) {
      await expect(lines).toHaveCount(0);
      await expect(last).toBeInViewport();
    } else {
      await expect(lines.last()).toContainText("598");
    }
  });
}
