import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FactoryDashboardRequestAbout } from "@traycer/protocol/host/factory-dashboard";
import {
  createDashboardChangesHost,
  type DashboardChangesHost,
} from "@/components/factory-dashboard/__tests__/dashboard-changes-fixture";
import {
  DASHBOARD_EPIC_ID,
  DASHBOARD_NOW,
} from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import {
  BUILT_IN_TABS,
  DASHBOARD_METHODS,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import { openDashboard } from "@/components/factory-dashboard/__tests__/dashboard-page";
import {
  resetTaskDashboard,
  type RenderedTaskDashboard,
  type RenderTaskDashboardInput,
} from "@/components/factory-dashboard/__tests__/render-task-dashboard";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";

afterEach(() => {
  resetTaskDashboard();
  useComposerDraftStore.setState({ drafts: {} });
  // The next sign-in would bring this person's drafts back.
  window.localStorage.clear();
});

/** The dialog on Work, over a computer whose agents change dashboards. */
async function openWork(
  methods: RenderTaskDashboardInput["methods"],
  before: (task: DashboardChangesHost) => void | Promise<void>,
) {
  vi.useFakeTimers({ toFake: ["Date"], now: DASHBOARD_NOW });
  const task = createDashboardChangesHost({
    tabs: BUILT_IN_TABS,
    overrides: {},
  });
  await before(task);
  const page = await openDashboard({
    surface: { kind: "dialog", initialTabId: "work" },
    overrides: task.handlers,
    methods,
  });
  return { task, page };
}

/** An agent has the request, as if the person had sent it. */
async function sentRequest(
  task: DashboardChangesHost,
  about: FactoryDashboardRequestAbout,
): Promise<string> {
  await task.handlers["host.factory.dashboard.request"]?.({
    action: "create",
    epicId: DASHBOARD_EPIC_ID,
    operationId: crypto.randomUUID(),
    about,
    agentId: "agent-boot",
    note: "Count reviews apart",
  });
  const made = task.dashboard().requests.at(-1);
  if (made === undefined) throw new Error("no request was made");
  task.send(made.requestId);
  return made.requestId;
}

async function continueInChat(
  { user }: RenderedTaskDashboard,
  note: string,
): Promise<void> {
  const field = screen.getByRole("textbox", { name: "What should change" });
  await user.clear(field);
  await user.type(field, note);
  await user.click(screen.getByRole("button", { name: "Continue in chat" }));
  await waitFor(() =>
    expect(screen.queryByTestId("dashboard-change-form")).toBeNull(),
  );
}

describe("what a form takes the place of", () => {
  const answers = [
    {
      kind: "preview",
      give: (task: DashboardChangesHost, requestId: string) =>
        task.preview(requestId, [
          { op: "renameTab", tabId: "work", title: "Work" },
        ]),
      press: "Ask for a change",
      ends: "discard",
    },
    {
      kind: "refusal",
      give: (task: DashboardChangesHost, requestId: string) =>
        task.refuse(requestId, "Reviews have no kind here."),
      press: "Edit request",
      ends: "cancel",
    },
  ];

  it.each(
    answers.flatMap(({ ends, ...answer }) => [
      { ...answer, sentFrom: "Work", writes: ["create", "create", ends] },
      { ...answer, sentFrom: "Usage", writes: ["create", "create"] },
    ]),
  )(
    "the $kind on Work, when it is sent from $sentFrom, writes $writes",
    async ({ give, press, sentFrom, writes }) => {
      const { page, task } = await openWork(DASHBOARD_METHODS, async (host) =>
        give(host, await sentRequest(host, { kind: "tab", tabId: "work" })),
      );
      await page.user.click(await screen.findByRole("button", { name: press }));
      if (sentFrom === "Usage")
        await page.user.click(screen.getByRole("tab", { name: "Usage" }));

      await continueInChat(page, "Count reviews by day");

      await waitFor(() => expect(task.writes()).toEqual(writes));
      // Nothing more follows once the dashboard has been read again.
      await page.agentChanges((current) => current);
      expect(task.writes()).toEqual(writes);
      expect(task.dashboard().requests.at(-1)?.about).toEqual({
        kind: "tab",
        tabId: sentFrom.toLowerCase(),
      });
    },
  );
});

it.each([
  { sentFrom: "Usage", about: { kind: "tab", tabId: "usage" } },
  { sentFrom: "Reviews", about: { kind: "newTab", copyOf: null } },
])(
  "a preview of Work, Usage and a new tab is replaced from $sentFrom too",
  async ({ about, sentFrom }) => {
    const { page, task } = await openWork(DASHBOARD_METHODS, async (host) =>
      host.preview(await sentRequest(host, { kind: "tab", tabId: "work" }), [
        { op: "renameTab", tabId: "work", title: "Work" },
        { op: "renameTab", tabId: "usage", title: "Usage" },
        {
          op: "addTab",
          tabId: "reviews",
          title: "Reviews",
          widgets: [],
          copyOf: "work",
        },
      ]),
    );
    await page.user.click(
      await screen.findByRole("button", { name: "Ask for a change" }),
    );
    await page.user.click(
      screen.getByRole("tab", { name: new RegExp(sentFrom) }),
    );

    await continueInChat(page, "Count reviews by day");

    await waitFor(() =>
      expect(task.writes()).toEqual(["create", "create", "discard"]),
    );
    expect(task.dashboard().requests.at(-1)?.about).toEqual(about);
  },
);

describe("a computer from before requests", () => {
  it("puts what should change about Work into the agent's chat as words", async () => {
    const { page, task } = await openWork("released", () => undefined);
    expect(screen.queryByRole("button", { name: "New tab" })).toBeNull();
    await page.user.click(
      screen.getByRole("button", { name: "Change dashboard" }),
    );
    await page.user.click(
      screen.getByRole("button", { name: "Change Deliveries per day by kind" }),
    );

    await continueInChat(page, "Count reviews apart");

    const drafts = Object.values(useComposerDraftStore.getState().drafts);
    expect(drafts.map((draft) => draft?.content.content)).toEqual([
      [
        {
          type: "blockquote",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: "Task dashboard · Deliveries per day by kind (widget ID: firstDeliveries) · 7 days",
                },
              ],
            },
          ],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "Count reviews apart" }],
        },
      ],
    ]);
    expect(task.writes()).toEqual([]);
  });

  it("asks for no change to another tab, and keeps the words for Work", async () => {
    const { page } = await openWork("released", () => undefined);
    await page.user.click(
      screen.getByRole("button", { name: "Change dashboard" }),
    );
    await page.user.type(
      screen.getByRole("textbox", { name: "What should change" }),
      "Count reviews apart",
    );

    await page.user.click(screen.getByRole("tab", { name: "Overview" }));

    expect(
      screen.queryByRole("button", { name: "Change dashboard" }),
    ).toBeNull();
    expect(screen.queryByTestId("dashboard-change-form")).toBeNull();
    await page.user.click(screen.getByRole("tab", { name: "Work" }));
    expect(
      screen.getByRole("textbox", { name: "What should change" }),
    ).toHaveProperty("value", "Count reviews apart");
  });

  it("closes on the first Escape while another tab hides the form", async () => {
    const { page } = await openWork("released", () => undefined);
    await page.user.click(
      screen.getByRole("button", { name: "Change dashboard" }),
    );
    await page.user.click(screen.getByRole("tab", { name: "Overview" }));

    await page.user.keyboard("{Escape}");

    expect(page.onOpenChange.mock.calls).toEqual([[false]]);
  });
});

describe("a layout copied here from another task", () => {
  it("is announced as that, with one Undo, and never as an agent's work", async () => {
    const revised = BUILT_IN_TABS.flatMap((tab) => tab.effective).find(
      (widget) => widget.widgetId === "revised",
    );
    if (revised === undefined) throw new Error("Work has no such chart");
    const { page, task } = await openWork(DASHBOARD_METHODS, (host) =>
      host.layoutCopied(
        [
          {
            op: "putWidget",
            tabId: "work",
            widget: { ...revised, title: "Sent back" },
          },
          { op: "removeTab", tabId: "usage" },
        ],
        [
          {
            action: "changed",
            tabId: "work",
            tabTitle: "Work",
            widgetId: "revised",
            widgetTitle: "Sent back",
          },
          {
            action: "removed",
            tabId: "usage",
            tabTitle: "Usage",
            widgetId: null,
            widgetTitle: null,
          },
        ],
      ),
    );
    const notice = await screen.findByTestId("dashboard-change-notice");
    expect(within(notice).getByRole("paragraph").textContent).toBe(
      "A layout was copied here from another task.",
    );
    await page.user.click(
      screen.getByRole("button", { name: "Menu of Sent back" }),
    );
    expect(
      screen.getByText("Changed with a copied layout, Dec 21"),
    ).toBeDefined();
    await page.user.keyboard("{Escape}");

    await page.user.click(within(notice).getByRole("button", { name: "Undo" }));

    expect(await screen.findByRole("tab", { name: "Usage" })).toBeDefined();
    expect(task.writes()).toEqual(["undo"]);
  });
});
