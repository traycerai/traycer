import { expect, test, type Locator, type Page } from "@playwright/test";
import type { HostCommunicationGraphPairPageRequestV21 } from "@traycer/protocol/host/epic/communication-graph";
import {
  chromeLaunchOptions,
  fixture,
  nextFrames,
} from "./support/fixtures.ts";
import { waitForStableBox } from "./support/layout-editor/waits.ts";

declare global {
  interface Window {
    __releaseLinkedPairPage?: () => void;
    __resumeLinkedDirectory?: () => void;
    __releaseLinkedRestore?: () => void;
    __linkedPairRequests?: ReadonlyArray<HostCommunicationGraphPairPageRequestV21>;
    __pairPageReleaseOlder?: () => void;
    __pairPageSelect?: (selected: boolean) => void;
    __pairPageTeamJoins?: () => void;
    __pairPageRequests?: ReadonlyArray<{
      readonly capturedAt: number;
      readonly eventId: string;
    } | null>;
  }
}

/** The selector of the transcript row holding `text`. */
async function rowSelectorOf(text: Locator): Promise<string> {
  const key = await text.evaluate(
    (element) =>
      element.closest("[data-row-key]")?.getAttribute("data-row-key") ?? null,
  );
  if (key === null) throw new Error("the message is in no transcript row");
  return `[data-row-key="${key}"]`;
}

/** Resolves once no row move is waiting and the row has stopped moving. */
async function atRest(page: Page, rowSelector: string): Promise<void> {
  await expect(page.getByTestId("chat-messages-scroll")).not.toHaveAttribute(
    "data-row-slice-rest-wait",
  );
  await waitForStableBox(page, rowSelector, 10);
}

async function scrollTo(scroller: Locator, top: number): Promise<void> {
  await scroller.evaluate((element, to) => {
    element.scrollTop = to;
  }, top);
}

/** Resolves once `count` pages have been asked for. */
async function pagesAsked(page: Page, count: number): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => window.__pairPageRequests?.length))
    .toBe(count);
}

function scrollHeightOf(scroller: Locator): Promise<number> {
  return scroller.evaluate((element) => element.scrollHeight);
}

function lastVisibleRow(scroller: Locator): Promise<string | null> {
  return scroller.evaluate((element) => {
    const viewport = element.getBoundingClientRect();
    let lowest = viewport.top;
    let key = null;
    for (const row of element.querySelectorAll("[data-row-key]")) {
      const box = row.getBoundingClientRect();
      if (box.top < viewport.bottom && box.bottom > lowest) {
        lowest = box.bottom;
        key = row.getAttribute("data-row-key");
      }
    }
    return key;
  });
}

async function resumeLinkedDirectory(page: Page): Promise<void> {
  const directory = page.getByTestId("linked-conversation-directory");
  await expect(directory).toHaveAttribute("data-pending", "true");
  await page.evaluate(() => {
    if (!window.__resumeLinkedDirectory)
      throw new Error("The reopened reader did not hold its directory");
    window.__resumeLinkedDirectory();
  });
  await expect(directory).toHaveAttribute("data-pending", "false");
  await nextFrames(page, 8);
}

async function showNativeScrollbar(page: Page): Promise<void> {
  await page.addStyleTag({
    content: `
      [data-testid="chat-messages-scroll"] { scrollbar-width:auto !important; }
      [data-testid="chat-messages-scroll"]::-webkit-scrollbar { display:block !important; width: 16px !important; }
      [data-testid="chat-messages-scroll"]::-webkit-scrollbar-track { background:white !important; }
      [data-testid="chat-messages-scroll"]::-webkit-scrollbar-thumb { background:black !important; }
    `,
  });
}

async function nativeThumb(scroller: Locator) {
  const thumb = await scroller.evaluate((node) => {
    if (!(node instanceof HTMLElement))
      throw new Error("Expected the conversation's HTML scroll container");
    const box = node.getBoundingClientRect();
    const gutter = node.offsetWidth - node.clientWidth;
    return {
      gutter,
      x: box.right - gutter / 2,
      y:
        box.top +
        (node.clientHeight * (node.scrollTop + node.clientHeight / 2)) /
          node.scrollHeight,
      top: box.top,
      bottom: box.bottom,
    };
  });
  expect(thumb.gutter).toBeGreaterThan(0);
  return thumb;
}

function linkedEdgeReads(
  page: Page,
  older: boolean,
): Promise<number | undefined> {
  return page.evaluate(
    (before) =>
      window.__linkedPairRequests?.filter((read) =>
        before ? read.before?.eventId.endsWith("000000000010") : read.after,
      ).length,
    older,
  );
}

async function reachFailedEdge(page: Page, older: boolean, native: boolean) {
  const mode = older ? "fail-older-edge" : "fail-edge";
  await page.goto(`${fixture("agent-conversation-tab")}?link&${mode}`);
  if (native) await showNativeScrollbar(page);
  await page
    .getByRole("button", { name: "Read these messages" })
    .press("Enter");
  const middle = page.getByText("Pair browser row 32", { exact: true });
  const edge = page.getByText(`Pair browser row ${older ? 10 : 59}`, {
    exact: true,
  });
  await expect(middle).toBeInViewport();
  const scroller = page.getByTestId("chat-messages-scroll");
  await scroller.hover();
  await page.mouse.wheel(0, older ? -12_000 : 12_000);
  await expect(edge).toBeInViewport();
  const requests = () => linkedEdgeReads(page, older);
  await expect.poll(requests).toBe(1);
  await atRest(page, await rowSelectorOf(edge));
  return { scroller, edge, requests };
}

async function askForNewest(
  page: Page,
  action: "End" | "button",
): Promise<void> {
  if (action === "End") {
    await page.getByTestId("chat-messages-scroll").evaluate((node) => {
      if (!(node instanceof HTMLElement))
        throw new Error("Expected a scroll container");
      node.tabIndex = -1;
      node.focus({ preventScroll: true });
    });
    await page.keyboard.press("End");
  } else await page.getByRole("button", { name: "Jump to latest" }).click();
}

function linkedHeadReads(page: Page): Promise<number | undefined> {
  return page.evaluate(
    () =>
      window.__linkedPairRequests?.filter(
        (read) => read.before === null && !read.around && !read.after,
      ).length,
  );
}

test.use({
  launchOptions: {
    ...chromeLaunchOptions(["--disable-features=OverlayScrollbar"]),
    ignoreDefaultArgs: ["--hide-scrollbars"],
  },
});
test.describe("read-only agent conversation tab paging", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  // The reader is mid-list here. A reader exactly at the top still sees the
  // first bubble move when the arriving page ends on its day: the day divider
  // sits inside that bubble's row, and the list keeps the row's top in place.
  // That is the shared list's position keeping, not this tab's.
  test("Newest drops the stretch without another head read and the next link still lands", async ({
    page,
  }) => {
    await page.goto(`${fixture("agent-conversation-tab")}?link&second-link`);
    await page
      .getByRole("button", { name: "Read these messages" })
      .press("Enter");
    await expect(
      page.getByText("Pair browser row 32", { exact: true }),
    ).toBeInViewport();
    await page.getByRole("button", { name: "Jump to latest" }).click();
    await expect(
      page.getByText("Pair browser row 109", { exact: true }),
    ).toBeInViewport();
    const target = page.getByText("Pair browser row 70", { exact: true });
    await expect(target).not.toBeInViewport();
    await page
      .getByRole("button", { name: "Open another old message" })
      .click();
    await expect(target).toBeInViewport();
    await atRest(page, await rowSelectorOf(target));
    expect(
      await page.evaluate(
        () =>
          window.__linkedPairRequests?.filter(
            (request) =>
              request.before === null && !request.around && !request.after,
          ).length,
      ),
    ).toBe(1);
  });

  test("an unqualified message link leaves the window for ordinary history", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("agent-conversation-tab")}?link&second-link&legacy-link`,
    );
    await page
      .getByRole("button", { name: "Read these messages" })
      .press("Enter");
    await expect(
      page.getByText("Pair browser row 32", { exact: true }),
    ).toBeInViewport();
    const target = page.getByText("Pair browser row 70", { exact: true });
    await expect(target).not.toBeInViewport();
    await page
      .getByRole("button", { name: "Open another old message" })
      .click();
    await expect(target).toBeInViewport();
    await atRest(page, await rowSelectorOf(target));
    expect(await linkedHeadReads(page)).toBe(1);
  });

  test("restores the saved row and offset in a fresh stretch", async ({
    page,
  }) => {
    await page.goto(`${fixture("agent-conversation-tab")}?link=received`);
    await page
      .getByRole("button", { name: "Read these messages" })
      .press("Enter");
    const target = page.getByText("Pair browser row 32", { exact: true });
    await expect(target).toBeInViewport();
    const selector = await rowSelectorOf(target);
    await atRest(page, selector);
    const landedY = await target.evaluate(
      (row) => row.getBoundingClientRect().y,
    );
    const scroller = page.getByTestId("chat-messages-scroll");
    await scroller.hover();
    await page.mouse.wheel(0, -45);
    await expect
      .poll(() => target.evaluate((row) => row.getBoundingClientRect().y))
      .toBeGreaterThan(landedY + 25);
    await atRest(page, selector);
    const savedY = await target.evaluate(
      (row) => row.getBoundingClientRect().y,
    );

    await page.getByRole("button", { name: "Reopen conversation" }).click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.__linkedPairRequests?.some(
            (request) => request.around?.kind === "position",
          ),
        ),
      )
      .toBe(true);
    await expect(target).toBeInViewport();
    await atRest(page, selector);
    expect((await target.boundingBox())?.y).toBeCloseTo(savedY, 0);
    const requests = await page.evaluate(
      () => window.__linkedPairRequests?.length,
    );
    await page.getByRole("button", { name: "Jump to latest" }).click();
    const newest = page.getByText("Pair browser row 109", { exact: true });
    await expect(newest).toBeInViewport();
    await atRest(page, await rowSelectorOf(newest));
    expect(await page.evaluate(() => window.__linkedPairRequests?.length)).toBe(
      requests,
    );
  });

  test("joins the main list when the newer edge reaches its head page", async ({
    page,
  }) => {
    await page.goto(`${fixture("agent-conversation-tab")}?link`);
    await page
      .getByRole("button", { name: "Read these messages" })
      .press("Enter");
    const row = page.getByText("Pair browser row 32", { exact: true });
    await expect(row).toBeInViewport();
    await atRest(page, await rowSelectorOf(row));
    const scroller = page.getByTestId("chat-messages-scroll");
    await scroller.hover();
    await page.mouse.wheel(0, 12_000);
    await page.waitForFunction(
      () => window.__releaseLinkedPairPage !== undefined,
    );
    const edge = page.getByText("Pair browser row 59", { exact: true });
    await expect(edge).toBeInViewport();
    const selector = await rowSelectorOf(edge);
    await atRest(page, selector);
    const oldY = await edge.evaluate(
      (element) => element.getBoundingClientRect().y,
    );
    await page.evaluate(() => window.__releaseLinkedPairPage?.());
    await expect(
      page.getByText("Pair browser row 60", { exact: true }),
    ).toBeAttached();
    await atRest(page, selector);
    expect((await edge.boundingBox())?.y).toBeCloseTo(oldY, 0);
  });

  for (const direction of ["older", "newer"] as const) {
    test(`resizing does not retry a failed ${direction} edge`, async ({
      page,
    }) => {
      await page.clock.install();
      const older = direction === "older";
      const { scroller, edge, requests } = await reachFailedEdge(
        page,
        older,
        false,
      );
      await page.clock.runFor(6_000);
      expect(await requests()).toBe(1);

      const bottom = await lastVisibleRow(scroller);
      expect(bottom).toBeTruthy();
      await page.setViewportSize({ width: 1280, height: 550 });
      await expect
        .poll(async () => {
          const visible = await lastVisibleRow(scroller);
          return visible !== null && visible !== bottom;
        })
        .toBe(true);
      await nextFrames(page, 8);
      await page.setViewportSize({ width: 1280, height: 790 });
      await expect(edge).toBeInViewport();
      await expect.poll(() => lastVisibleRow(scroller)).toBe(bottom);
      await nextFrames(page, 8);
      expect(await requests()).toBe(1);

      await scroller.hover();
      await page.mouse.wheel(0, older ? -1_000 : 1_000);
      await expect.poll(requests).toBe(2);
      await nextFrames(page, 4);
      expect(await requests()).toBe(2);
    });
  }

  test("abandons an unstarted saved place when the reader scrolls", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("agent-conversation-tab")}?link&hold-directory&hold-older`,
    );
    await page
      .getByRole("button", { name: "Read these messages" })
      .press("Enter");
    await expect(
      page.getByText("Pair browser row 32", { exact: true }),
    ).toBeInViewport();
    await page.getByRole("button", { name: "Reopen conversation" }).click();
    const head = page.getByText("Pair browser row 109", { exact: true });
    const scroller = page.getByTestId("chat-messages-scroll");
    await expect(head).toBeInViewport();
    await atRest(page, await rowSelectorOf(head));
    await scroller.hover();
    await page.mouse.wheel(0, -100);
    await expect
      .poll(() =>
        scroller.evaluate(
          (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
        ),
      )
      .toBeGreaterThan(50);
    await resumeLinkedDirectory(page);
    await expect(
      page.getByRole("button", { name: "Jump to latest" }),
    ).toBeVisible();
    await expect(
      page.getByText("Pair browser row 32", { exact: true }),
    ).not.toBeInViewport();
    expect(
      await page.evaluate(() =>
        window.__linkedPairRequests?.some(
          (read) => read.around?.kind === "position",
        ),
      ),
    ).toBe(false);
  });

  for (const action of ["End", "button"] as const) {
    test(`${action} reaches the real head while a handoff keeps older rows`, async ({
      page,
    }) => {
      await page.goto(
        `${fixture("agent-conversation-tab")}?link&unserved-edge&hold-older`,
      );
      await page
        .getByRole("button", { name: "Read these messages" })
        .press("Enter");
      const middle = page.getByText("Pair browser row 32", { exact: true });
      await expect(middle).toBeInViewport();
      await atRest(page, await rowSelectorOf(middle));
      const scroller = page.getByTestId("chat-messages-scroll");
      await scroller.hover();
      await page.mouse.wheel(0, 12_000);
      await page.waitForFunction(
        () => window.__releaseLinkedPairPage !== undefined,
      );
      const edge = page.getByText("Pair browser row 59", { exact: true });
      await expect(edge).toBeInViewport();
      await atRest(page, await rowSelectorOf(edge));
      const head = page.getByText("Pair browser row 109", { exact: true });
      await expect(head).not.toBeInViewport();
      const headReads = await linkedHeadReads(page);
      await askForNewest(page, action);
      await expect(head).toBeInViewport();
      await atRest(page, await rowSelectorOf(head));
      const height = await scrollHeightOf(scroller);
      await page.evaluate(() => window.__releaseLinkedPairPage?.());
      await expect.poll(() => scrollHeightOf(scroller)).toBeGreaterThan(height);
      await atRest(page, await rowSelectorOf(head));
      await expect(head).toBeInViewport();
      expect(await linkedHeadReads(page)).toBe(headReads);
    });

    test(`${action} cancels a saved ask before the window draws`, async ({
      page,
    }) => {
      await page.clock.install();
      await page.goto(
        `${fixture("agent-conversation-tab")}?link&hold-directory&hold-older&hold-restore`,
      );
      await page
        .getByRole("button", { name: "Read these messages" })
        .press("Enter");
      const saved = page.getByText("Pair browser row 32", { exact: true });
      await expect(saved).toBeInViewport();
      await atRest(page, await rowSelectorOf(saved));
      await page.getByRole("button", { name: "Reopen conversation" }).click();
      const head = page.getByText("Pair browser row 109", { exact: true });
      await expect(head).toBeInViewport();
      await atRest(page, await rowSelectorOf(head));
      await page.waitForFunction(
        () => window.__releaseLinkedPairPage !== undefined,
      );
      const scroller = page.getByTestId("chat-messages-scroll");
      if (action === "button") {
        // Reveal the ordinary pill without the reader gesture that would
        // already retire the saved ask.
        await scrollTo(scroller, (await scrollHeightOf(scroller)) - 950);
        await expect(
          page.getByRole("button", { name: "Jump to latest" }),
        ).toBeVisible();
      }
      const headReads = await linkedHeadReads(page);
      await askForNewest(page, action);
      await expect(head).toBeInViewport();
      await atRest(page, await rowSelectorOf(head));
      await resumeLinkedDirectory(page);
      await page.evaluate(() => window.__releaseLinkedRestore?.());
      await nextFrames(page, 8);
      await expect(head).toBeInViewport();
      expect(
        await page.evaluate(() =>
          window.__linkedPairRequests?.some(
            (read) => read.around?.kind === "position",
          ),
        ),
      ).toBe(false);
      const height = await scrollHeightOf(scroller);
      await page.evaluate(() => window.__releaseLinkedPairPage?.());
      await expect.poll(() => scrollHeightOf(scroller)).toBeGreaterThan(height);
      await atRest(page, await rowSelectorOf(head));
      await expect(head).toBeInViewport();
      expect(await linkedHeadReads(page)).toBe(headReads);
    });
  }

  test("a scrollbar thumb drag asks for the newer edge (6)", async ({
    page,
  }) => {
    await page.goto(`${fixture("agent-conversation-tab")}?link`);
    await showNativeScrollbar(page);
    await page
      .getByRole("button", { name: "Read these messages" })
      .press("Enter");
    const row = page.getByText("Pair browser row 32", { exact: true });
    await expect(row).toBeInViewport();
    await atRest(page, await rowSelectorOf(row));
    const scroller = page.getByTestId("chat-messages-scroll");
    const thumb = await nativeThumb(scroller);
    await page.mouse.move(thumb.x, thumb.y);
    await page.mouse.down();
    await page.mouse.move(thumb.x, thumb.bottom - 1, { steps: 12 });
    await page.mouse.up();
    await expect(
      page.getByText("Pair browser row 59", { exact: true }),
    ).toBeInViewport();
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.__linkedPairRequests?.some((request) => request.after),
        ),
      )
      .toBe(true);
  });
  for (const direction of ["older", "newer"] as const) {
    test(`a native thumb can reverse back to a failed ${direction} edge`, async ({
      page,
    }) => {
      const older = direction === "older";
      const { scroller, edge, requests } = await reachFailedEdge(
        page,
        older,
        true,
      );

      const thumb = await nativeThumb(scroller);
      await page.mouse.move(thumb.x, thumb.y);
      await page.mouse.down();
      const awayY = older
        ? Math.min((thumb.top + thumb.bottom) / 2, thumb.y + 120)
        : Math.max((thumb.top + thumb.bottom) / 2, thumb.y - 120);
      await page.mouse.move(thumb.x, awayY, {
        steps: 8,
      });
      await expect(edge).not.toBeInViewport();
      await nextFrames(page, 2);
      // A move is consumed after a height change, and quick moves can fall into
      // one frame.
      const edgeY = older ? thumb.top + 1 : thumb.bottom - 1;
      for (let step = 1; step <= 8; step += 1) {
        await page.mouse.move(thumb.x, awayY + ((edgeY - awayY) * step) / 8);
        await nextFrames(page, 1);
      }
      await expect(edge).toBeInViewport();
      await expect.poll(requests).toBeGreaterThan(1);
      await page.mouse.up();
    });
  }

  test("a track press retries when the scroller moves before release", async ({
    page,
  }) => {
    const { scroller, edge, requests } = await reachFailedEdge(
      page,
      false,
      true,
    );
    await scroller.hover();
    await page.mouse.wheel(0, -530);
    await expect(edge).not.toBeInViewport();
    const thumb = await nativeThumb(scroller);
    await page.mouse.move(thumb.x, thumb.bottom - 1);
    await page.mouse.down();
    await expect(edge).toBeInViewport();
    await expect.poll(requests).toBeGreaterThan(1);
    await page.mouse.up();
  });

  test("a motionless thumb press leaves a failed edge quiet on programmatic scroll", async ({
    page,
  }) => {
    const { scroller, edge, requests } = await reachFailedEdge(
      page,
      false,
      true,
    );
    await scroller.hover();
    await page.mouse.wheel(0, -700);
    await expect(edge).not.toBeInViewport();
    await nextFrames(page, 8);
    const originalTop = await scroller.evaluate((node) => node.scrollTop);
    const thumb = await nativeThumb(scroller);
    await page.mouse.move(thumb.x, thumb.y);
    await page.mouse.down();
    await page.mouse.up();
    await nextFrames(page, 4);
    expect(await scroller.evaluate((node) => node.scrollTop)).toBe(originalTop);

    await scrollTo(scroller, await scrollHeightOf(scroller));
    await expect(edge).toBeInViewport();
    await atRest(page, await rowSelectorOf(edge));
    expect(await requests()).toBe(1);

    await scroller.hover();
    await page.mouse.wheel(0, 1_000);
    await expect.poll(requests).toBe(2);
    await nextFrames(page, 4);
    expect(await requests()).toBe(2);
  });

  test("restores the same row and offset after the window’s chats change", async ({
    page,
  }) => {
    await page.goto(`${fixture("agent-conversation-tab")}?link&hold-head`);
    await page
      .getByRole("button", { name: "Read these messages" })
      .press("Enter");
    await page.waitForFunction(
      () => window.__releaseLinkedPairPage !== undefined,
    );
    await page.evaluate(() => window.__releaseLinkedPairPage?.());
    const row = page.getByText("Pair browser row 32", { exact: true });
    await expect(row).toBeInViewport();
    const selector = await rowSelectorOf(row);
    await atRest(page, selector);
    const scroller = page.getByTestId("chat-messages-scroll");
    await scroller.hover();
    const oldY = await row.evaluate(
      (element) => element.getBoundingClientRect().y,
    );
    await page.mouse.wheel(0, -45);
    await expect
      .poll(() => row.evaluate((element) => element.getBoundingClientRect().y))
      .toBeGreaterThan(oldY + 25);
    await atRest(page, selector);
    const wantedY = await row.evaluate(
      (element) => element.getBoundingClientRect().y,
    );
    await page
      .getByRole("button", { name: "Add a conversation thread" })
      .click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.__linkedPairRequests?.some((request) =>
            request.before?.eventId.endsWith("000000000060"),
          ),
        ),
      )
      .toBe(true);
    await expect(row).toBeInViewport();
    await atRest(page, selector);
    expect((await row.boundingBox())?.y).toBeCloseTo(wantedY, 0);
  });

  test("keeps a message bubble anchored through the real older-page read", async ({
    page,
  }) => {
    const initialScrollTop = 200;
    const anchorText = "Pair browser row 58";
    await page.goto(`${fixture("agent-conversation-tab")}?pair`);
    await expect(page.getByTestId("pair-fixture-row-count")).toHaveText(
      "50 rows",
    );
    const scroller = page.getByTestId("chat-messages-scroll");
    // Reaching the first message asks for the page. The reader moves on.
    await scrollTo(scroller, 0);
    await pagesAsked(page, 2);
    expect(
      await page.evaluate(() => window.__pairPageRequests?.[1] ?? null),
    ).toEqual({
      capturedAt: expect.any(Number),
      eventId: "018f2e34-1234-7abc-8def-000000000051",
    });
    await scrollTo(scroller, initialScrollTop);
    const anchor = page
      .getByText(anchorText, { exact: true })
      .locator("xpath=ancestor::*[@data-courier-bubble][1]");
    await expect(anchor).toBeVisible();
    const anchorRow = await rowSelectorOf(anchor);
    await atRest(page, anchorRow);
    const newestHeight = await scrollHeightOf(scroller);
    const initialBox = await anchor.boundingBox();
    if (initialBox === null)
      throw new Error("visible anchor has no browser box");

    await expect(page.getByTestId("agent-conversation-older")).toBeVisible();
    await page.evaluate(() => window.__pairPageReleaseOlder?.());
    await expect(page.getByTestId("pair-fixture-row-count")).toHaveText(
      "100 rows",
    );
    await expect(page.getByTestId("agent-conversation-older")).toHaveCount(0);
    await expect
      .poll(() => scrollHeightOf(scroller))
      .toBeGreaterThan(newestHeight);
    await atRest(page, anchorRow);
    const settledBox = await anchor.boundingBox();
    if (settledBox === null)
      throw new Error("anchor moved outside the viewport after loading");
    const settledDelta = Math.abs(settledBox.y - initialBox.y);
    expect(settledDelta).toBeLessThanOrEqual(2);
  });

  test("keeps the first message in view in place when a team's come in above and below it", async ({
    page,
  }) => {
    await page.goto(`${fixture("agent-conversation-tab")}?pair`);
    const rowCount = page.getByTestId("pair-fixture-row-count");
    await expect(rowCount).toHaveText("50 rows");
    const scroller = page.getByTestId("chat-messages-scroll");
    await scrollTo(scroller, 500);
    const text = page.getByText("Pair browser row 56", { exact: true });
    await expect(text).toBeInViewport();
    await expect(
      page.getByText("Pair browser row 55", { exact: true }),
    ).not.toBeInViewport();
    const textRow = await rowSelectorOf(text);
    await atRest(page, textRow);
    const before = await text.boundingBox();
    if (before === null) throw new Error("the message is not in view");

    await page.evaluate(() => window.__pairPageTeamJoins?.());
    await expect(rowCount).toHaveText("71 rows");
    await expect(
      page.getByText("Team browser row 56", { exact: true }),
    ).toBeInViewport();
    await atRest(page, textRow);

    const after = await text.boundingBox();
    if (after === null) throw new Error("the message left the view");
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(2);
  });

  // The list draws rows ahead of the view, so the first one can be there well
  // before the reader reaches it.
  test("asks for an older page once the first message is in view, not while it is drawn above", async ({
    page,
  }) => {
    await page.goto(`${fixture("agent-conversation-tab")}?pair`);
    await expect(page.getByTestId("pair-fixture-row-count")).toHaveText(
      "50 rows",
    );
    const scroller = page.getByTestId("chat-messages-scroll");
    // The rows ahead come later in a scroll longer than the view, so the reader
    // gets near in one and goes on in a shorter one.
    await scrollTo(scroller, 500);
    const second = page.getByText("Pair browser row 52", { exact: true });
    await expect(second).toBeAttached();
    await atRest(page, await rowSelectorOf(second));
    const first = page.getByText("Pair browser row 51", { exact: true });
    await scrollTo(scroller, 300);
    await expect(first).toBeAttached();
    await atRest(page, await rowSelectorOf(first));
    await expect(first).not.toBeInViewport();
    expect(await page.evaluate(() => window.__pairPageRequests?.length)).toBe(
      1,
    );

    await scrollTo(scroller, 0);

    await pagesAsked(page, 2);
    await expect(first).toBeInViewport();
  });

  // The arriving page ends on the first bubble's day, so its row loses the day
  // divider while the tab is `display:none` and no list can keep its place.
  test("keeps the text still when older messages arrive behind another tab", async ({
    page,
  }) => {
    await page.goto(`${fixture("agent-conversation-tab")}?pair`);
    const rowCount = page.getByTestId("pair-fixture-row-count");
    await expect(rowCount).toHaveText("50 rows");
    const scroller = page.getByTestId("chat-messages-scroll");
    await scrollTo(scroller, 12);
    const text = page.getByText("Pair browser row 51", { exact: true });
    const textRow = await rowSelectorOf(text);
    await atRest(page, textRow);
    const newestHeight = await scrollHeightOf(scroller);
    const left = await text.boundingBox();
    if (left === null) throw new Error("the first message is not in view");

    await expect(page.getByTestId("agent-conversation-older")).toBeVisible();
    await page.evaluate(() => window.__pairPageSelect?.(false));
    await expect(scroller).toBeHidden();
    await page.evaluate(() => window.__pairPageReleaseOlder?.());
    await expect(rowCount).toHaveText("100 rows");
    await page.evaluate(() => window.__pairPageSelect?.(true));
    await expect(scroller).toBeVisible();
    await expect
      .poll(() => scrollHeightOf(scroller))
      .toBeGreaterThan(newestHeight);
    await atRest(page, textRow);

    const returned = await text.boundingBox();
    if (returned === null) throw new Error("the first message left the view");
    expect(Math.abs(returned.y - left.y)).toBeLessThanOrEqual(2);
  });
});
