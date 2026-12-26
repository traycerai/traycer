import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { notifyManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settingsEnvironmentListKey } from "@/hooks/environment/use-environment-list-query";
import { useAuthStore } from "@/stores/auth/auth-store";
import { jsonResponse } from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import { markedLine } from "@/components/chat/__tests__/marked-line-matcher";
import {
  githubServices,
  harness,
  installLiveHarness,
  observedServicesQuery,
  VIEWER_ID,
} from "./connector-proposal-live-test-support";
import {
  APPROVAL_LINK,
  SENTRY_APPROVAL_GONE,
  SENTRY_CONNECTED,
  SENTRY_UNCONNECTED,
  TEAM_LABEL,
  approvalFor,
  mountTeamCard,
  sentryRead,
  sentryWaiting,
  type TeamCardWorld,
  type TeamRole,
} from "./connector-proposal-live-approval-test-support";

installLiveHarness();

const CANCELLED = () => new Response(null, { status: 204 });

let focused = true;

beforeEach(() => {
  focused = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function buttonNames(): string[] {
  return screen.queryAllByRole("button").map((button) => button.textContent);
}

async function cardShows(line: string): Promise<void> {
  expect(await screen.findByText(line)).toBeTruthy();
}

/** The person leaves the window and comes back, which reads at once. */
function leaveAndReturn(): void {
  act(() => {
    focused = false;
    window.dispatchEvent(new Event("blur"));
  });
  act(() => {
    focused = true;
    window.dispatchEvent(new Event("focus"));
  });
}

/** Reads the environments again, and with them the person's right. */
async function rereadRight(card: TeamCardWorld): Promise<string | undefined> {
  const { queryClient } = card.live;
  const lists = {
    queryKey: settingsEnvironmentListKey(
      VIEWER_ID,
      useAuthStore.getState().shareableTeams,
    ),
  };
  await act(async () => {
    await queryClient.refetchQueries(lists);
    // Runs behind what the read told the card.
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
  });
  return queryClient.getQueryCache().find(lists)?.state.status;
}

/** The admin's wait as a person finds it, by who is looking. */
const APPROVAL_STATES = [
  {
    state: "waiting",
    reason: "sentry_admin_requested",
    line: `Waiting for a Sentry admin · Acme`,
    asked: ["Copy message", "Cancel"],
  },
  {
    state: "link ended",
    reason: "sentry_admin_link_ended",
    line: `The link has ended · Acme`,
    asked: ["Copy new message", "Cancel"],
  },
  {
    state: "approved",
    reason: "sentry_admin_approved",
    line: `A Sentry admin approved Acme`,
    asked: ["Connect", "Cancel"],
  },
] as const;

describe("ConnectorProposalLive while a Sentry admin has to approve", () => {
  it.each(APPROVAL_STATES)(
    "tells the person who asked that it is $state",
    async ({ reason, line, asked }) => {
      mountTeamCard({
        catalogueId: "sentry",
        role: "editor",
        first: sentryRead(sentryWaiting(reason, approvalFor(reason, true))),
        cancel: CANCELLED,
      });

      await cardShows(line);

      expect(buttonNames()).toEqual(asked);
      expect(
        screen.getByText(markedLine(`Connect Sentry to ${TEAM_LABEL}`)),
      ).toBeTruthy();
    },
  );

  it.each(APPROVAL_STATES)(
    "gives a teammate who may change connectors only Cancel while it is $state",
    async ({ reason, line }) => {
      mountTeamCard({
        catalogueId: "sentry",
        role: "editor",
        first: sentryRead(sentryWaiting(reason, approvalFor(reason, false))),
        cancel: CANCELLED,
      });

      await cardShows(line);

      expect(buttonNames()).toEqual(["Cancel"]);
    },
  );

  it.each(APPROVAL_STATES)(
    "shows a viewer how it stands while it is $state, with no button and never the link",
    async ({ reason, line }) => {
      // Even if a link reached the browser, a viewer gets no button and no link.
      mountTeamCard({
        catalogueId: "sentry",
        role: "viewer",
        first: sentryRead(sentryWaiting(reason, approvalFor(reason, true))),
        cancel: CANCELLED,
      });

      await cardShows(line);

      expect(buttonNames()).toEqual([]);
      expect(document.body.textContent).not.toContain(APPROVAL_LINK);
    },
  );

  it("puts the admin's message with the link on the clipboard from Copy message", async () => {
    userEvent.setup();
    mountTeamCard({
      catalogueId: "sentry",
      role: "editor",
      first: sentryRead(
        sentryWaiting(
          "sentry_admin_requested",
          approvalFor("sentry_admin_requested", true),
        ),
      ),
      cancel: CANCELLED,
    });
    await cardShows("Waiting for a Sentry admin · Acme");

    fireEvent.click(screen.getByRole("button", { name: "Copy message" }));

    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
    expect(await navigator.clipboard.readText()).toContain(APPROVAL_LINK);
  });

  it("starts connecting from Connect once the admin approved", async () => {
    const card = mountTeamCard({
      catalogueId: "sentry",
      role: "editor",
      first: sentryRead(
        sentryWaiting(
          "sentry_admin_approved",
          approvalFor("sentry_admin_approved", true),
        ),
      ),
      cancel: CANCELLED,
    });
    await cardShows("A Sentry admin approved Acme");

    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    await waitFor(() => expect(card.connect).toHaveBeenCalledTimes(1));
    expect(card.connect.mock.calls[0][0].catalogueId).toBe("sentry");
  });

  it("withdraws the request once from Cancel, however often it is pressed", async () => {
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const card = mountTeamCard({
      catalogueId: "sentry",
      role: "editor",
      first: sentryRead(
        sentryWaiting(
          "sentry_admin_requested",
          approvalFor("sentry_admin_requested", true),
        ),
      ),
      cancel: () => held.then(CANCELLED),
    });
    await cardShows("Waiting for a Sentry admin · Acme");

    const cancel = screen.getByRole("button", { name: "Cancel" });
    fireEvent.click(cancel);
    fireEvent.click(cancel);
    await waitFor(() => expect(card.cancels()).toBe(1));
    card.show(sentryRead(SENTRY_UNCONNECTED));
    act(() => release?.());

    await waitFor(() =>
      expect(
        screen.queryByText("Waiting for a Sentry admin · Acme"),
      ).toBeNull(),
    );
    expect(card.cancels()).toBe(1);
  });

  it("says Cancel failed and keeps the focus on Cancel to press it again", async () => {
    const answers: Array<(answer: Response) => void> = [];
    const card = mountTeamCard({
      catalogueId: "sentry",
      role: "editor",
      first: sentryRead(
        sentryWaiting(
          "sentry_admin_requested",
          approvalFor("sentry_admin_requested", true),
        ),
      ),
      cancel: () =>
        new Promise<Response>((resolve) => {
          answers.push(resolve);
        }),
    });
    await cardShows("Waiting for a Sentry admin · Acme");

    const cancel = screen.getByRole("button", { name: "Cancel" });
    cancel.focus();
    fireEvent.click(cancel);

    await waitFor(() => expect(answers).toHaveLength(1));
    expect(cancel.getAttribute("aria-disabled")).toBe("true");
    expect(cancel.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(cancel);

    await act(async () => {
      answers[0](jsonResponse(500, { code: "server_error" }));
      await Promise.resolve();
    });

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't cancel. Try again.",
    );
    expect(buttonNames()).toEqual(["Copy message", "Cancel"]);
    await waitFor(() =>
      expect(cancel.getAttribute("aria-disabled")).toBe("false"),
    );
    expect(cancel.getAttribute("aria-busy")).toBe("false");
    expect(document.activeElement).toBe(cancel);
    expect(card.cancels()).toBe(1);

    fireEvent.click(cancel);
    await waitFor(() => expect(card.cancels()).toBe(2));
  });

  it("offers Reconnect once its approval ended on a connected Sentry", async () => {
    mountTeamCard({
      catalogueId: "sentry",
      role: "editor",
      first: sentryRead(SENTRY_APPROVAL_GONE),
      cancel: CANCELLED,
    });

    expect(
      await screen.findByText(markedLine(`Reconnect Sentry to ${TEAM_LABEL}`)),
    ).toBeTruthy();
    expect(buttonNames()).toEqual(["Not now", "Reconnect"]);
  });
});

describe("ConnectorProposalLive while an admin is waited for, by the right that was read", () => {
  const LINE = "Waiting for a Sentry admin · Acme";
  const first = () =>
    sentryRead(
      sentryWaiting(
        "sentry_admin_requested",
        approvalFor("sentry_admin_requested", true),
      ),
    );

  it("shows the line alone until the right is read, and the buttons then", async () => {
    const right = Promise.withResolvers<void>();
    mountTeamCard({
      catalogueId: "sentry",
      role: "editor",
      untilRight: right.promise,
      first: first(),
      cancel: CANCELLED,
    });

    await cardShows(LINE);
    expect(buttonNames()).toEqual([]);

    right.resolve();

    await waitFor(() =>
      expect(buttonNames()).toEqual(["Copy message", "Cancel"]),
    );
    expect(screen.getByText(LINE)).toBeTruthy();
  });

  it("offers a viewer nothing while their right can't be read, nor once it is", async () => {
    const right = Promise.withResolvers<void>();
    const card = mountTeamCard({
      catalogueId: "sentry",
      role: "viewer",
      untilRight: right.promise,
      first: first(),
      cancel: CANCELLED,
    });
    card.failEnvironments();
    right.resolve();
    await cardShows(
      "Connecting is temporarily unavailable. Try again in a few minutes.",
    );
    expect(screen.getByText(LINE)).toBeTruthy();
    expect(buttonNames()).toEqual([]);

    card.serveEnvironments();
    expect(await rereadRight(card)).toBe("success");

    expect(
      screen.getByText(markedLine(`Connect Sentry to ${TEAM_LABEL}`)),
    ).toBeTruthy();
    expect(screen.getByText(LINE)).toBeTruthy();
    expect(buttonNames()).toEqual([]);
  });

  it("keeps an editor's buttons, and the environment's name, when a refresh of the right fails", async () => {
    const card = mountTeamCard({
      catalogueId: "sentry",
      role: "editor",
      first: first(),
      cancel: CANCELLED,
    });
    await waitFor(() =>
      expect(buttonNames()).toEqual(["Copy message", "Cancel"]),
    );

    card.failEnvironments();
    expect(await rereadRight(card)).toBe("error");

    expect(buttonNames()).toEqual(["Copy message", "Cancel"]);
    expect(
      screen.getByText(markedLine(`Connect Sentry to ${TEAM_LABEL}`)),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("ConnectorProposalLive when a later read of the connectors fails", () => {
  it.each([
    {
      state: "waiting for a Sentry admin",
      first: sentryWaiting(
        "sentry_admin_requested",
        approvalFor("sentry_admin_requested", true),
      ),
      status: "Waiting for a Sentry admin · Acme",
      buttons: ["Copy message", "Cancel"],
    },
    {
      state: "not connected",
      first: SENTRY_UNCONNECTED,
      status: markedLine(`Connect Sentry to ${TEAM_LABEL}`),
      buttons: ["Not now", "Connect"],
    },
  ])(
    "keeps the card $state, and the next good read updates it",
    async ({ first, status, buttons }) => {
      const card = mountTeamCard({
        catalogueId: "sentry",
        role: "editor",
        first: sentryRead(first),
        cancel: CANCELLED,
      });
      await waitFor(() => expect(buttonNames()).toEqual(buttons));
      await waitFor(() => expect(card.live.queryClient.isFetching()).toBe(0));

      card.show(() => jsonResponse(503, { code: "server_error" }));
      leaveAndReturn();
      await waitFor(() =>
        expect(observedServicesQuery(card.live.queryClient).state.status).toBe(
          "error",
        ),
      );
      await waitFor(() => expect(card.live.queryClient.isFetching()).toBe(0));

      expect(buttonNames()).toEqual(buttons);
      expect(screen.getByText(status)).toBeTruthy();

      card.show(sentryRead(SENTRY_CONNECTED));
      leaveAndReturn();

      expect(await screen.findByText("Connected · Acme")).toBeTruthy();
      expect(buttonNames()).toEqual([]);
    },
  );
});

describe("ConnectorProposalLive for a person who may not change connectors", () => {
  const SERVICES = [
    {
      name: "Sentry",
      catalogueId: "sentry",
      first: sentryRead(SENTRY_UNCONNECTED),
    },
    { name: "GitHub", catalogueId: "github", first: () => githubServices([]) },
  ] as const;
  const CHATS = ["own", "team"] as const;

  it.each(
    CHATS.flatMap((chat) => SERVICES.map((service) => ({ ...service, chat }))),
  )(
    "explains it for $name in a chat of the $chat kind, and Copy message sends the words to pass on",
    async ({ name, catalogueId, first, chat }) => {
      userEvent.setup();
      mountTeamCard({
        catalogueId,
        chat,
        role: "viewer" satisfies TeamRole,
        first,
        cancel: CANCELLED,
      });
      const message = `Can you connect ${name} to ${TEAM_LABEL} in Traycer?`;

      expect(
        await screen.findByText(
          `You can't change connectors in ${TEAM_LABEL}`,
          {
            exact: false,
          },
        ),
      ).toBeTruthy();
      expect(screen.getByText(message)).toBeTruthy();
      expect(
        screen.getByText(markedLine(`Connect ${name} to ${TEAM_LABEL}`)),
      ).toBeTruthy();
      expect(buttonNames()).toEqual(["Copy message"]);

      fireEvent.click(screen.getByRole("button", { name: "Copy message" }));

      expect(
        await screen.findByRole("button", { name: "Copied" }),
      ).toBeTruthy();
      expect(await navigator.clipboard.readText()).toBe(message);
    },
  );
});

describe("ConnectorProposalLive in a team bot's chat", () => {
  it("lets a teammate who may change connectors connect, and not answer for the bot's owner", async () => {
    const card = mountTeamCard({
      catalogueId: "sentry",
      role: "editor",
      chat: "team",
      first: sentryRead(SENTRY_UNCONNECTED),
      cancel: CANCELLED,
    });
    const connect = await screen.findByRole("button", { name: "Connect" });
    await waitFor(() => expect(connect).toHaveProperty("disabled", false));
    expect(buttonNames()).toEqual(["Connect"]);

    fireEvent.click(connect);

    await waitFor(() => expect(card.connect).toHaveBeenCalledTimes(1));
    expect(card.connect.mock.calls[0][0].catalogueId).toBe("sentry");
  });

  it.each([
    { noDismiss: false, buttons: ["Not now", "Connect"] },
    { noDismiss: true, buttons: ["Connect"] },
  ])(
    "offers a teammate $buttons in a chat their window's computer holds as another's",
    async ({ noDismiss, buttons }) => {
      mountTeamCard({
        catalogueId: "sentry",
        role: "editor",
        chat: "foreign",
        noDismiss,
        first: sentryRead(SENTRY_UNCONNECTED),
        cancel: CANCELLED,
      });
      const connect = await screen.findByRole("button", { name: "Connect" });
      await waitFor(() => expect(connect).toHaveProperty("disabled", false));
      expect(buttonNames()).toEqual(buttons);
      for (const button of screen.getAllByRole("button"))
        expect(button).toHaveProperty("disabled", false);
    },
  );

  it("keeps a teammate's card, and the press on it, when a refresh of the environments fails", async () => {
    const card = mountTeamCard({
      catalogueId: "sentry",
      role: "editor",
      chat: "team",
      first: sentryRead(SENTRY_UNCONNECTED),
      cancel: CANCELLED,
    });
    const connect = await screen.findByRole("button", { name: "Connect" });
    await waitFor(() => expect(connect).toHaveProperty("disabled", false));
    fireEvent.click(connect);
    await waitFor(() => expect(card.connect).toHaveBeenCalledTimes(1));
    const press = card.connect.mock.calls[0][0];

    card.failEnvironments();
    expect(await rereadRight(card)).toBe("error");
    expect(
      screen.getByText(markedLine(`Connect Sentry to ${TEAM_LABEL}`)),
    ).toBeTruthy();
    expect(buttonNames()).toEqual(["Connect"]);
    expect(press.lifetime()).toBe(true);
  });

  it.each(["editor", "viewer"] as const)(
    "only names the service to a person with the role $0 who can only read the chat",
    async (role) => {
      const card = mountTeamCard({
        catalogueId: "sentry",
        role,
        chat: "read",
        first: sentryRead(SENTRY_UNCONNECTED),
        cancel: CANCELLED,
      });
      await waitFor(() => expect(harness.servicesCalls).not.toHaveLength(0));
      await waitFor(() => expect(card.live.queryClient.isFetching()).toBe(0));

      expect(screen.getByTestId("connector-proposal").textContent).toBe(
        "Sentry",
      );
    },
  );
});

describe("ConnectorProposalLive when a teammate connects the service", () => {
  it("reads Connected · Acme at the next read, then stops watching", async () => {
    const card = mountTeamCard({
      catalogueId: "sentry",
      role: "editor",
      first: sentryRead(
        sentryWaiting(
          "sentry_admin_requested",
          approvalFor("sentry_admin_requested", false),
        ),
      ),
      cancel: CANCELLED,
    });
    await cardShows("Waiting for a Sentry admin · Acme");
    await waitFor(() => expect(card.live.queryClient.isFetching()).toBe(0));

    card.show(sentryRead(SENTRY_CONNECTED));
    leaveAndReturn();

    expect(await screen.findByText("Connected · Acme")).toBeTruthy();
    expect(buttonNames()).toEqual([]);
    await waitFor(() => expect(card.live.queryClient.isFetching()).toBe(0));
    const settledReads = harness.servicesCalls.length;

    leaveAndReturn();
    expect(harness.servicesCalls).toHaveLength(settledReads);
  });
});
