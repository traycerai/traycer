import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { refreshConnectorUsage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";

import { settled } from "./environment-connectors-plain-row-support";
import { connectorNamed, menuOf } from "./connector-list-test-support";
import {
  ADD,
  REVIEWER,
  TRIAGE,
  HELPER,
  openTaskBot,
  openTask,
  SlackServer,
  CONNECTED,
  mountPage,
  slack,
  lineOf,
  button,
  leavePage,
} from "./environment-connectors-slack-page-support";

const navigation = vi.hoisted(() => ({
  refuse: false,
  intents: [] as unknown[],
}));

vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  activateTabIntent: (
    _navigate: unknown,
    intent: unknown,
    options: { readonly onRejected?: (error: Error) => void } | undefined,
  ) => {
    navigation.intents.push(intent);
    if (navigation.refuse) options?.onRejected?.(new Error("Route failed"));
    return true;
  },
}));

// The harness's computer requester is signed in as the fixture's own user; a
// task's name is only read where it and the app name the same person.
vi.mock(
  "@traycer-clients/shared/test-fixtures/request-context",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/test-fixtures/request-context")
      >();
    const { createAuthenticatedUserFixture } =
      await import("@traycer-clients/shared/test-fixtures/authenticated-user");
    return {
      ...actual,
      createRequestContextFixture: (
        overrides: Parameters<typeof actual.createRequestContextFixture>[0],
      ) =>
        actual.createRequestContextFixture({
          ...overrides,
          user: {
            ...createAuthenticatedUserFixture(undefined),
            user: {
              ...createAuthenticatedUserFixture(undefined).user,
              id: "team-test-user",
            },
          },
        }),
    };
  },
);

beforeEach(() => {
  navigation.refuse = false;
  navigation.intents.length = 0;
});

afterEach(leavePage);

/** Presses a row's "3 bots" and returns what it opened, one text for each bot. */
async function openBots(name: string, count: string): Promise<HTMLElement[]> {
  await userEvent.click(
    await within(connectorNamed(name)).findByRole("button", { name: count }),
  );
  return within(within(connectorNamed(name)).getByRole("list")).getAllByRole(
    "listitem",
  );
}

describe("the bots that use Slack", () => {
  it("counts unknown activity only under Any time and ages a never-used bot from when it joined", async () => {
    const server = new SlackServer();
    server.slackBots = [
      { ...REVIEWER, activity: { lastAt: null, addedAt: null } },
      {
        ...TRIAGE,
        activity: { lastAt: null, addedAt: new Date().toISOString() },
      },
      HELPER,
    ];
    await mountPage(server, CONNECTED);
    const rows = await openBots("Slack", "3 bots");
    expect(rows[0].textContent).toContain("Never active");
    expect(rows[1].textContent).toContain("Never active");
    expect(rows[2].textContent).not.toContain("active");
    await userEvent.click(screen.getByRole("button", { name: "Filter" }));
    expect(screen.getByText("Any time").textContent).toContain("3");
    for (const choice of ["2 days", "1 week", "1 month", "3 months"])
      expect(screen.getByText("Over " + choice + " ago").textContent).toContain(
        "1",
      );
    await userEvent.click(screen.getByText("Over 1 month ago"));
    expect(screen.queryByText("Triage")).toBeNull();
    expect(screen.queryByText("Helper")).toBeNull();
    await userEvent.click(screen.getByLabelText("Clear last active filter"));
    expect(screen.getByText("Helper")).toBeTruthy();
  });
  it("selects visible editable bots on an older server, confirms once and leaves only failures ticked", async () => {
    const server = new SlackServer();
    server.slackBots = [REVIEWER, TRIAGE, { ...HELPER, canEdit: false }];
    await mountPage(server, CONNECTED);
    await openBots("Slack", "3 bots");
    expect(screen.queryByText("Filter")).toBeNull();
    expect(screen.queryByLabelText("Select Helper")).toBeNull();
    fireEvent.click(screen.getByLabelText("Select Reviewer"));
    expect(screen.queryByLabelText("More for Triage")).toBeNull();
    const search = screen.getByPlaceholderText("Search bots");
    fireEvent.change(search, { target: { value: "support queue" } });
    expect(screen.queryByText("Reviewer")).toBeNull();
    fireEvent.click(screen.getByTestId("select-visible-bots"));
    expect(screen.getByText("2 selected")).toBeTruthy();
    fireEvent.change(search, { target: { value: "" } });
    fireEvent.click(screen.getByLabelText("Toggle selection for Reviewer"));
    expect(screen.getByText("1 selected")).toBeTruthy();
    fireEvent.click(screen.getByTestId("select-visible-bots"));
    const remove = screen.getByTestId("service-bot-list-delete-selected");
    fireEvent.click(remove);
    expect(screen.getByText("Remove 2 bots from Slack?")).toBeTruthy();
    expect(
      await screen.findByText(
        "They leave Slack. Added again, they start with no channels.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByText("Cancel"));
    expect(server.removed).toEqual([]);
    fireEvent.click(remove);
    await screen.findByText(
      "They leave Slack. Added again, they start with no channels.",
    );
    server.replaced.add(TRIAGE.botChatId);
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("Couldn't remove from Slack.")).toBeTruthy();
    expect(server.removed.sort()).toEqual(["chat-reviewer-install"]);
    await waitFor(() => expect(screen.queryByText("Reviewer")).toBeNull());
    expect(
      screen.getByLabelText("Select Triage").getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(screen.getByText("Clear"));
    expect(
      screen.getByLabelText("Select Triage").getAttribute("aria-checked"),
    ).toBe("false");
  });

  async function askForPair(server: SlackServer) {
    server.slackBots = [REVIEWER, TRIAGE, HELPER];
    const { harness } = await mountPage(server, CONNECTED);
    await openBots("Slack", "3 bots");
    fireEvent.click(screen.getByLabelText("Select Reviewer"));
    fireEvent.click(screen.getByLabelText("Select Triage"));
    fireEvent.click(screen.getByTestId("service-bot-list-delete-selected"));
    await screen.findByText(
      "They leave Slack. Added again, they start with no channels.",
    );
    return { harness, remove: screen.getByRole("button", { name: "Remove" }) };
  }

  it("skips only the bot that moved out of the environment after the question opened", async () => {
    const server = new SlackServer();
    const { remove } = await askForPair(server);
    // The original Slack app still answers under the same install key and rights.
    server.slackBots = [REVIEWER, { ...TRIAGE, taskId: "other-task" }, HELPER];
    const sent = vi.spyOn(server, "send");
    fireEvent.click(remove);
    await waitFor(() =>
      expect(screen.queryByText("Remove 2 bots from Slack?")).toBeNull(),
    );
    expect(server.removed).toEqual(["chat-reviewer-install"]);
    const calls = sent.mock.calls.map(([request]) => request);
    expect(
      calls
        .slice(
          0,
          calls.findIndex((request) => request.op === "slack-app.disconnect"),
        )
        .filter((request) => request.op === "usage.list"),
    ).toEqual([{ op: "usage.list", environmentId: "env-a", part: "others" }]);
  });

  async function loseUsage(server: SlackServer) {
    const { harness, remove } = await askForPair(server);
    fireEvent.click(remove);
    await waitFor(() => expect(server.removed).toHaveLength(2));
    await waitFor(() =>
      expect(screen.queryByLabelText("Select Reviewer")).toBeNull(),
    );
    server.usageUnavailable = true;
    await act(() => refreshConnectorUsage(harness.queryClient));
    await waitFor(() =>
      expect(within(slack()).getByText("Bot count unavailable")).toBeDefined(),
    );
    expect(screen.queryByLabelText("Select Triage")).toBeNull();
    return harness;
  }

  it("keeps removal locked when the list returns before the last answer", async () => {
    const server = new SlackServer();
    const held = Promise.withResolvers<void>();
    server.held = held.promise;
    server.refusedAtOnce = [TRIAGE.botChatId];
    try {
      const harness = await loseUsage(server);
      server.usageUnavailable = false;
      await act(() => refreshConnectorUsage(harness.queryClient));
      await openBots("Slack", "2 bots");
      const remove = screen.getByTestId("service-bot-list-delete-selected");
      expect(
        screen.getByTestId("select-visible-bots").hasAttribute("disabled"),
      ).toBe(true);
      for (const title of ["Triage", "Helper"]) {
        expect(
          screen
            .getByLabelText("Select " + title)
            .getAttribute("aria-disabled"),
        ).toBe("true");
        expect(
          screen.queryByLabelText("Toggle selection for " + title),
        ).toBeNull();
      }
      expect(remove.hasAttribute("disabled")).toBe(true);
      fireEvent.click(remove);
      expect(screen.queryByText("Remove 1 bot from Slack?")).toBeNull();
    } finally {
      held.resolve();
    }
    expect(
      await screen.findByText("Couldn't remove from Slack."),
    ).toBeDefined();
    expect(
      screen
        .getByTestId("service-bot-list-delete-selected")
        .hasAttribute("disabled"),
    ).toBe(false);
    expect(
      screen.getByTestId("select-visible-bots").hasAttribute("disabled"),
    ).toBe(false);
    expect(
      screen.getByLabelText("Select Triage").getAttribute("aria-disabled"),
    ).toBe("false");
    expect(
      screen.getByLabelText("Select Triage").getAttribute("aria-checked"),
    ).toBe("true");
    expect(server.removed).toHaveLength(2);
  });

  it.each(["editable", "read-only"])(
    "recovers a failure after the list goes offline with current %s rights",
    async (rights) => {
      const server = new SlackServer();
      const held = Promise.withResolvers<void>();
      server.held = held.promise;
      server.refusedAtOnce = [TRIAGE.botChatId];
      const harness = await loseUsage(server);
      try {
        const send = vi.spyOn(server, "send");
        held.resolve();
        await waitFor(() =>
          expect(
            send.mock.calls.some(
              ([request]) =>
                request.op === "usage.list" && request.part === "others",
            ),
          ).toBe(true),
        );
        await settled(harness);
      } finally {
        held.resolve();
      }
      server.usageUnavailable = false;
      server.slackBots = [
        { ...TRIAGE, canEdit: rights === "editable" },
        HELPER,
      ];
      await act(() => refreshConnectorUsage(harness.queryClient));
      const [triage, helper] = await openBots("Slack", "2 bots");
      expect(
        within(helper)
          .getByLabelText("Select Helper")
          .getAttribute("aria-checked"),
      ).toBe("false");
      if (rights === "read-only") {
        expect(screen.queryByLabelText("Select Triage")).toBeNull();
        expect(screen.queryByText("Couldn't remove from Slack.")).toBeNull();
        expect(screen.queryByText("1 selected")).toBeNull();
        return;
      }
      expect(
        within(triage)
          .getByLabelText("Select Triage")
          .getAttribute("aria-checked"),
      ).toBe("true");
      expect(
        within(triage).getByText("Couldn't remove from Slack."),
      ).toBeDefined();
      fireEvent.click(screen.getByText("Clear"));
      await userEvent.click(
        within(slack()).getByRole("button", { name: "2 bots" }),
      );
      await openBots("Slack", "2 bots");
      expect(screen.queryByText("1 selected")).toBeNull();
      expect(screen.queryByText("Couldn't remove from Slack.")).toBeNull();
    },
  );

  it("keeps the confirmed list locked when usage refreshes before the last disconnect", async () => {
    const server = new SlackServer();
    const held = Promise.withResolvers<void>();
    server.held = held.promise;
    const { remove } = await askForPair(server);
    fireEvent.click(remove);
    try {
      await waitFor(() =>
        expect(screen.queryByLabelText("Select Reviewer")).toBeNull(),
      );
      expect(screen.getByLabelText("Select Triage")).toBeDefined();
      expect(screen.getByText("Remove 2 bots from Slack?")).toBeDefined();
      expect(screen.getByText("Reviewer")).toBeDefined();
      fireEvent.click(remove);
      expect(server.removed).toHaveLength(2);
    } finally {
      held.resolve();
    }
    await waitFor(() =>
      expect(screen.queryByText("Remove 2 bots from Slack?")).toBeNull(),
    );
    expect(server.removed).toHaveLength(2);
    expect(await screen.findByText("Helper")).toBeDefined();
  });
  it("opens them under the row, each with its task where that has a known name", async () => {
    const server = new SlackServer();
    server.slackBots = [REVIEWER, TRIAGE, HELPER];
    await mountPage(server, CONNECTED);

    const listed = await openBots("Slack", "3 bots");

    expect(lineOf(slack())).toBe("Connected · Acme");
    await waitFor(() =>
      expect(listed.map((bot) => bot.textContent)).toEqual([
        "ReviewerRelease",
        "TriageSupport queue",
        "Helper",
      ]),
    );
  });

  it("opens and closes by the same button as another connector's", async () => {
    const server = new SlackServer();
    server.slackBots = [REVIEWER];
    server.linearBots = [TRIAGE];
    await mountPage(server, CONNECTED);

    for (const name of ["Slack", "Linear"]) {
      await openBots(name, "1 bot");
      const count = within(connectorNamed(name)).getByRole("button", {
        name: "1 bot",
      });
      expect(count.getAttribute("aria-expanded")).toBe("true");
      await userEvent.click(count);
      expect(count.getAttribute("aria-expanded")).toBe("false");
      expect(within(connectorNamed(name)).queryByRole("list")).toBeNull();
    }
  });

  it("leaves Settings for the pressed bot's chat in its task", async () => {
    const server = new SlackServer();
    server.slackBots = [REVIEWER];
    const { closeSettings } = await mountPage(server, CONNECTED);

    const [bot] = await openBots("Slack", "1 bot");
    await userEvent.click(
      within(bot).getByRole("button", { name: "More for Reviewer" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Open chat" }),
    );

    expect(closeSettings).toHaveBeenCalledOnce();
    expect(navigation.intents).toHaveLength(1);
    expect(navigation.intents[0]).toMatchObject({
      epicId: REVIEWER.taskId,
      focus: { focusArtifactId: REVIEWER.botChatId },
    });
    expect(useBotSettingsDialogStore.getState().pendingUsage).toBeNull();
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
  });

  it("lists them for a viewer, with nothing to change or add", async () => {
    const server = new SlackServer();
    server.slackBots = [REVIEWER, TRIAGE, HELPER];
    openTask("editor", [openTaskBot("chat-new", "Newcomer", {})]);
    await mountPage(server, { ...CONNECTED, role: "viewer" });

    expect(await openBots("Slack", "3 bots")).toHaveLength(3);
    expect(button(slack(), "More for Slack")).toBeNull();
    expect(button(slack(), ADD)).toBeNull();
  });

  it("says the bot count is unavailable when bots can't be read", async () => {
    const server = new SlackServer();
    server.slackBots = null;
    openTask("editor", [openTaskBot("chat-new", "Newcomer", {})]);
    await mountPage(server, CONNECTED);

    expect(
      await within(slack()).findByText("Bot count unavailable"),
    ).not.toBeNull();
    expect(lineOf(slack())).toBe("Connected · Acme");
    expect(
      within(slack()).queryByRole("button", { name: /bots?/iu }),
    ).toBeNull();
    expect(menuOf(slack())).toEqual(["Disconnect for Acme"]);
  });

  it("says when both connections have no bots and offers to add one to Slack", async () => {
    openTask("editor", [openTaskBot("chat-new", "Newcomer", {})]);
    await mountPage(new SlackServer(), CONNECTED);

    expect(
      await within(slack()).findByRole("button", { name: ADD }),
    ).not.toBeNull();
    expect(lineOf(slack())).toBe("Connected · Acme · No bots yet");
    expect(button(slack(), "New bot")).toBeNull();
    expect(lineOf(connectorNamed("Linear"))).toBe(
      "Connected · Guild · No bots yet",
    );
    expect(button(connectorNamed("Linear"), ADD)).toBeNull();
  });
});
