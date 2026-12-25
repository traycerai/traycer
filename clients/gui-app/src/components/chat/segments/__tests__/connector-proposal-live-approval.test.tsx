import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jsonResponse } from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import { markedLine } from "@/components/chat/__tests__/marked-line-matcher";
import {
  githubServices,
  harness,
  installLiveHarness,
  observedServicesQuery,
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

  it.each(SERVICES)(
    "explains it for $name, and Copy message sends the words to pass on",
    async ({ name, catalogueId, first }) => {
      userEvent.setup();
      mountTeamCard({
        catalogueId,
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
