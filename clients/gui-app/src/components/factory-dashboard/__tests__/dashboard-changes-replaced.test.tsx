import { screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { DashboardChangesHost } from "@/components/factory-dashboard/__tests__/dashboard-changes-fixture";
import { DASHBOARD_METHODS } from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import {
  continueInChat,
  openWork,
  resetWork,
  sentRequest,
} from "@/components/factory-dashboard/__tests__/dashboard-work-page";

afterEach(resetWork);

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
