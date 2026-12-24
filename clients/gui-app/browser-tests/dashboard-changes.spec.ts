import { expect, test, type Page } from "@playwright/test";
import { boxOf } from "./support/fixtures.ts";
import {
  BOOT_AGENT,
  chartOf,
  continueInChat,
  held,
  heldChart,
  loadDashboard,
  openDialog,
  personEdits,
  preview,
  reopenAfter,
  requestState,
  requestedPreview,
  REVIEWS_AGENT,
  sendDraft,
  writes,
} from "./support/task-dashboard.ts";

const NOTE = "Count reviews apart from pull requests";

/** Opens the form on the Work tab and picks its chart of deliveries. */
async function pickDeliveries(page: Page): Promise<void> {
  await loadDashboard(page, "open=work");
  await openDialog(page);
  await page.getByRole("button", { name: "Change dashboard" }).click();
  await page
    .getByRole("button", { name: "Change Deliveries per day by kind" })
    .click();
}

async function chooseAgent(page: Page, title: string): Promise<void> {
  await page.getByRole("button", { name: /^Ask agent:/ }).click();
  await page.getByRole("menuitem", { name: title }).click();
  await expect(
    page.getByRole("button", { name: `Ask agent: ${title}` }),
  ).toBeVisible();
}

/** The deliveries chart renamed, and a new chart of reviews beside it. */
async function deliveriesAndReviews(page: Page) {
  const deliveries = await chartOf(page, "work", "firstDeliveries");
  return [
    {
      op: "putWidget",
      tabId: "work",
      widget: { ...deliveries, title: "Pull requests per day" },
    },
    {
      op: "putWidget",
      tabId: "work",
      widget: {
        ...deliveries,
        widgetId: "reviews",
        title: "Reviews per day",
        layout: { order: 6, span: 4, hidden: false },
      },
    },
  ] as const;
}

test("a change asked for in the form is previewed and saved by Keep", async ({
  page,
}) => {
  await pickDeliveries(page);
  await chooseAgent(page, BOOT_AGENT.title);
  const request = await continueInChat(page, "What should change", NOTE);
  expect(request).toMatchObject({
    note: NOTE,
    agentId: BOOT_AGENT.id,
    about: { kind: "widget", tabId: "work", widgetId: "firstDeliveries" },
  });
  expect(
    await page.evaluate(() => window.__taskDashboard?.openChats()),
  ).toContain(BOOT_AGENT.id);
  const draft = await page.evaluate(
    (id) => window.__taskDashboard?.draft(id),
    BOOT_AGENT.id,
  );
  expect(draft).toContain(`@dashboard-request:${request.requestId}`);
  expect(draft).toContain(NOTE);

  await sendDraft(page, request);
  await preview(page, request.requestId, await deliveriesAndReviews(page));
  await reopenAfter(page);
  const bar = page.getByTestId("dashboard-preview-bar");
  await expect(bar).toContainText("Reviews per day");
  await expect(page.getByTestId("dashboard-chart-mark")).toHaveText([
    "Preview: changed",
    "Preview: new",
  ]);
  expect(await heldChart(page, "work", "reviews")).toBeNull();
  expect(await writes(page)).toEqual(["create"]);

  await bar.getByRole("button", { name: "Keep" }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByTestId("dashboard-chart-mark")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Reviews per day" }),
  ).toBeVisible();
  expect((await chartOf(page, "work", "reviews")).title).toBe(
    "Reviews per day",
  );
  expect(await writes(page)).toEqual(["create", "keep"]);
});

test("a refused request says why, and its edit takes its place", async ({
  page,
}) => {
  await pickDeliveries(page);
  const first = await continueInChat(page, "What should change", NOTE);
  await sendDraft(page, first);
  await page.evaluate(
    (id) =>
      window.__taskDashboard?.task.refuse(id, "Reviews have no kind here."),
    first.requestId,
  );
  await reopenAfter(page);
  const bar = page.getByTestId("dashboard-request-bar-failed");
  await expect(bar).toContainText("Reviews have no kind here.");

  await bar.getByRole("button", { name: "Edit request" }).click();
  const form = page.getByRole("form", { name: "Changing" });
  await expect(
    form.getByRole("textbox", { name: "What should change" }),
  ).toHaveValue(NOTE);
  await expect(form).toContainText("Deliveries per day by kind");
  const second = await continueInChat(
    page,
    "What should change",
    "Count reviews by day",
  );
  expect(second.about).toEqual(first.about);
  await expect
    .poll(() => requestState(page, first.requestId))
    .toBe("cancelled");
  expect((await held(page)).requests.map((one) => one.requestId)).toEqual([
    second.requestId,
  ]);
});

test("a preview the tab moved on from cannot be kept, and can be asked again", async ({
  page,
}) => {
  await loadDashboard(page, "open=work");
  await openDialog(page);
  await requestedPreview(
    page,
    { kind: "tab", tabId: "work" },
    await deliveriesAndReviews(page),
  );
  await page.evaluate(() => window.__taskDashboard?.refresh());
  const bar = page.getByTestId("dashboard-preview-bar");
  await expect(bar.getByRole("button", { name: "Keep" })).toBeVisible();

  const revised = await chartOf(page, "work", "revised");
  await personEdits(page, [
    {
      op: "putWidget",
      tabId: "work",
      widget: { ...revised, layout: { ...revised.layout, hidden: true } },
    },
  ]);
  await page.evaluate(() => window.__taskDashboard?.refresh());
  await expect(bar).toContainText("The dashboard changed");
  await expect(bar.getByRole("button", { name: "Keep" })).toHaveCount(0);

  await bar.getByRole("button", { name: "Ask again" }).click();
  await expect(page.getByRole("form", { name: "Changing" })).toBeVisible();
  const again = await continueInChat(page, "What should change", NOTE);
  await expect.poll(async () => (await held(page)).previews).toEqual([]);
  expect((await held(page)).requests.map((one) => one.requestId)).toEqual([
    again.requestId,
  ]);
});

test("two people see one preview, and the one who answers second is told", async ({
  page,
}) => {
  await loadDashboard(page, "surface=two&open=work");
  const mine = page.getByTestId("dashboard-view-tab");
  const theirs = page.getByTestId("other-person");
  await expect(mine.getByRole("tablist")).toBeVisible();
  await requestedPreview(
    page,
    { kind: "tab", tabId: "work" },
    await deliveriesAndReviews(page),
  );
  await page.evaluate(() => window.__taskDashboard?.refresh());
  const myBar = mine.getByTestId("dashboard-preview-bar");
  const theirBar = theirs.getByTestId("dashboard-preview-bar");
  await expect(myBar).toBeVisible();
  await expect(theirBar).toBeVisible();

  await myBar.getByRole("button", { name: "Keep" }).click();
  await expect(myBar).toHaveCount(0);
  // The other view has not read the dashboard since.
  await theirBar.getByRole("button", { name: "Discard" }).click();
  await expect(
    page.getByText("The dashboard changed since this preview was made."),
  ).toBeVisible();
  await expect(theirBar).toHaveCount(0);
  await expect(
    theirs.getByRole("heading", { name: "Reviews per day" }),
  ).toBeVisible();
  await expect(theirs.getByTestId("dashboard-chart-mark")).toHaveCount(0);
  expect((await chartOf(page, "work", "reviews")).title).toBe(
    "Reviews per day",
  );
});

test("a request not sent yet leads to its chat, and discarding it takes back only its own words", async ({
  page,
}) => {
  const others = "Read the release notes first";
  await pickDeliveries(page);
  await chooseAgent(page, REVIEWS_AGENT.title);
  const { epicId } = await held(page);
  // The person's own words, waiting in that chat's box already.
  await page.evaluate(`import("/src/stores/composer/composer-draft-store.ts").then((m) => {
    m.useComposerDraftStore.getState().replaceDraft(
      ${JSON.stringify({ epicId, chatId: REVIEWS_AGENT.id })},
      { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: ${JSON.stringify(others)} }] }] },
      null,
    );
  })`);
  // Kept, to close the chat again and see that the bar opens it.
  await page.evaluate(`import("/src/stores/epics/canvas/store.ts").then((m) => {
    window.__canvasBefore = m.useEpicCanvasStore.getState().canvasByTabId;
  })`);
  const request = await continueInChat(page, "What should change", NOTE);
  await page.evaluate(`import("/src/stores/epics/canvas/store.ts").then((m) => {
    m.useEpicCanvasStore.setState({ canvasByTabId: window.__canvasBefore });
  })`);
  const openChats = () =>
    page.evaluate(() => window.__taskDashboard?.openChats());
  expect(await openChats()).not.toContain(REVIEWS_AGENT.id);

  await openDialog(page);
  const bar = page.getByTestId("dashboard-request-bar-unsent");
  await expect(bar).toContainText("not sent yet");
  await bar.getByRole("button", { name: "Open chat" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await openChats()).toContain(REVIEWS_AGENT.id);

  await openDialog(page);
  await bar.getByRole("button", { name: "Discard" }).click();
  await expect(bar).toHaveCount(0);
  expect(await requestState(page, request.requestId)).toBe("cancelled");
  expect(
    await page.evaluate(
      (id) => window.__taskDashboard?.draft(id),
      REVIEWS_AGENT.id,
    ),
  ).toBe(others);
});

test("a request whose draft is removed is cancelled", async ({ page }) => {
  await pickDeliveries(page);
  const request = await continueInChat(page, "What should change", NOTE);
  await page.evaluate(
    (id) => window.__taskDashboard?.takeDraft(id, false),
    request.agentId ?? "",
  );
  expect(await requestState(page, request.requestId)).toBe("draft");
  // A draft emptied from outside its box may still be on its way out.
  await page.clock.fastForward(180_000);
  await expect
    .poll(() => requestState(page, request.requestId))
    .toBe("cancelled");
});

for (const width of [1024, 390]) {
  test.describe(`${String(width)} px wide`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: width < 768 });

    test("a preview waits in the bot's chat as people see it by default, and Keep there saves it", async ({
      page,
    }) => {
      await loadDashboard(page, "surface=chat");
      await requestedPreview(
        page,
        { kind: "tab", tabId: "work" },
        await deliveriesAndReviews(page),
      );
      await page.evaluate(() => window.__taskDashboard?.refresh());
      const card = page.getByRole("region", { name: "Dashboard request" });
      await expect(card.getByText("Needs you")).toBeVisible();
      await expect(card.getByText("Preview of Work is ready")).toBeVisible();
      const frame = await boxOf(card);
      for (const name of ["Open preview", "Keep", "Discard"]) {
        const button = await boxOf(card.getByRole("button", { name }));
        expect(button.x).toBeGreaterThanOrEqual(frame.x);
        expect(button.x + button.width).toBeLessThanOrEqual(
          frame.x + frame.width,
        );
        if (width < 768) expect(button.height).toBeGreaterThanOrEqual(44);
      }

      await card.getByRole("button", { name: "Keep" }).click();
      const line = card.getByRole("button", { name: "Kept Dashboard preview" });
      await expect(line).toHaveAttribute("aria-expanded", "false");
      expect((await chartOf(page, "work", "reviews")).title).toBe(
        "Reviews per day",
      );
    });
  });
}
