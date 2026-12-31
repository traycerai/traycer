import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ASKED,
  SLACK_OFF,
  WAITING,
} from "./environment-connectors-slack-support";
import { press, settled } from "./environment-connectors-plain-row-support";
import { menuOf, waitForOffer } from "./connector-list-test-support";
import {
  waitingBot,
  SlackServer,
  type Setup,
  CONNECTED,
  mountPage,
  slack,
  slackSays,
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

const TURNED_DOWN = "It was turned down";
const REFUSED = "Couldn't update Slack. Try again.";

beforeEach(() => {
  navigation.refuse = false;
  navigation.intents.length = 0;
});

afterEach(leavePage);

describe("Slack's row while bots wait for the workspace", () => {
  const ASKING: Setup = { ...CONNECTED, slack: SLACK_OFF, read: ASKED };

  /**
   * Two bots that wait for the workspace, in tasks that aren't open; one that
   * waits for itself, and one whose wait the person can't end.
   */
  function waitingBots(server: SlackServer): void {
    server.waiting = [
      waitingBot("task-a", "chat-one", "One", "workspace"),
      waitingBot("task-b", "chat-two", "Two", "workspace"),
      waitingBot("task-a", "chat-other", "Other", "bot"),
      {
        ...waitingBot("task-b", "chat-theirs", "Theirs", "workspace"),
        canEdit: false,
      },
    ];
  }

  it.each([
    [TURNED_DOWN, "turned_down"],
    ["Cancel", "dismiss"],
  ])(
    "%s sends one write for each bot that waits, and reads Slack again",
    async (entry, action) => {
      const server = new SlackServer();
      waitingBots(server);
      const { harness } = await mountPage(server, ASKING);
      await slackSays(WAITING);
      await waitForOffer(() => expect(menuOf(slack())).toContain(entry));
      const reads = () =>
        harness.cloudRequests.filter((request) =>
          request.url.endsWith("/connector-services/slack"),
        ).length;
      const before = reads();
      const held = Promise.withResolvers<void>();
      server.held = held.promise;

      await userEvent.click(
        within(slack()).getByRole("button", { name: "More for Slack" }),
      );
      const item = screen.getByRole("menuitem", { name: entry });
      // Twice before the menu has drawn again.
      act(() => {
        fireEvent.click(item);
        fireEvent.click(item);
      });
      await waitFor(() => expect(server.writes).toHaveLength(2));
      held.resolve();
      await settled(harness);

      expect(server.writes).toEqual(
        ["chat-one", "chat-two"].map((botChatId) => ({
          botChatId,
          provider: "slack",
          action,
        })),
      );
      await waitFor(() => expect(reads()).toBeGreaterThan(before));
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it("ends the wait from the row's own Cancel", async () => {
    const server = new SlackServer();
    waitingBots(server);
    const { harness } = await mountPage(server, ASKING);
    await slackSays(WAITING);

    await userEvent.click(
      await within(slack()).findByRole("button", { name: "Cancel" }),
    );
    await settled(harness);

    expect(server.writes).toEqual(
      ["chat-one", "chat-two"].map((botChatId) => ({
        botChatId,
        provider: "slack",
        action: "dismiss",
      })),
    );
  });

  it("says so when the write is refused", async () => {
    const server = new SlackServer();
    server.refuseWrites = true;
    waitingBots(server);
    await mountPage(server, ASKING);
    await slackSays(WAITING);

    await press("Slack", TURNED_DOWN);

    expect(await screen.findByText(REFUSED)).toBeTruthy();
  });

  it("takes the refusal back once a second press is accepted", async () => {
    const server = new SlackServer();
    server.refuseWrites = true;
    waitingBots(server);
    const { harness } = await mountPage(server, ASKING);
    await slackSays(WAITING);
    await press("Slack", TURNED_DOWN);
    await screen.findByText(REFUSED);
    await settled(harness);

    server.refuseWrites = false;
    await press("Slack", TURNED_DOWN);

    await waitFor(() => expect(screen.queryByText(REFUSED)).toBeNull());
    expect(server.writes).toHaveLength(4);
  });

  it("sends nothing more until every write of the last press has answered", async () => {
    const server = new SlackServer();
    server.refusedAtOnce = ["chat-one"];
    const held = Promise.withResolvers<void>();
    server.held = held.promise;
    waitingBots(server);
    const { harness } = await mountPage(server, ASKING);
    await slackSays(WAITING);
    await waitForOffer(() => expect(menuOf(slack())).toContain(TURNED_DOWN));
    const more = () =>
      within(slack()).getByRole("button", { name: "More for Slack" });
    await press("Slack", TURNED_DOWN);
    await waitFor(() => expect(server.writes).toHaveLength(2));
    // A macrotask: past everything the refused write has left to do.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

    await userEvent.click(more());

    expect(screen.queryByRole("menu")).toBeNull();
    expect(server.writes.map(({ botChatId }) => botChatId)).toEqual([
      "chat-one",
      "chat-two",
    ]);
    held.resolve();
    await screen.findByText(REFUSED);
    await settled(harness);
    await press("Slack", TURNED_DOWN);
    await waitFor(() => expect(server.writes).toHaveLength(4));
  });

  it("has no ⋯ where no waiting bot is known", async () => {
    await mountPage(new SlackServer(), ASKING);
    await slackSays(WAITING);

    expect(button(slack(), "More for Slack")).toBeNull();
  });

  it("has no ⋯ when the only waiting bot is one the person can't end", async () => {
    const server = new SlackServer();
    server.waiting = [
      {
        ...waitingBot("task-a", "chat-theirs", "Theirs", "workspace"),
        canEdit: false,
      },
    ];
    await mountPage(server, ASKING);
    await slackSays(WAITING);

    expect(button(slack(), "More for Slack")).toBeNull();
  });

  it("has no ⋯ on a server without the waiting read", async () => {
    const server = new SlackServer();
    server.waiting = null;
    await mountPage(server, ASKING);
    await slackSays(WAITING);

    expect(button(slack(), "More for Slack")).toBeNull();
  });

  it("has no ⋯ for a viewer", async () => {
    const server = new SlackServer();
    waitingBots(server);
    await mountPage(server, { ...ASKING, role: "viewer" });
    await slackSays(WAITING);

    expect(button(slack(), "More for Slack")).toBeNull();
  });
});
