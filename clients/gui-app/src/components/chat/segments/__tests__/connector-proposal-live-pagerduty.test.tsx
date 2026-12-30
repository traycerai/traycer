// The stage comes first: it wraps the card before the shared rigs load it.
import {
  BOT_NAME,
  TEAM_LABEL,
  buttonNames,
  connectedPagerDuty,
  installPagerDutyStage,
  mountMemberCard,
  proposeFor,
  servicesOf,
  teamDirectory,
  unconnected,
  type Member,
} from "./connector-proposal-live-pagerduty-test-support";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useConnectorUsageQuery } from "@/hooks/bot-connectors/use-connector-usage-query";
import { OwnEnvironmentAuthProvider } from "@/hooks/environment/__tests__/own-environment-auth-provider";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { markedLine } from "@/components/chat/__tests__/marked-line-matcher";
import {
  ENVIRONMENT_ID,
  harness,
  installLiveHarness,
} from "./connector-proposal-live-test-support";
import {
  firstCall,
  mountCard,
  newReturnsWire,
  returnSteps,
} from "./connector-proposal-live-wire-test-support";
import { WIRE_LAUNCH_NONCE } from "@/components/settings/environment/__tests__/connector-return-runtime-test-support";

installLiveHarness();
installPagerDutyStage();

const PAGE = "auth.traycer.invalid/dashboard/team/Acme%20Team/connectors";
const ASK = `Can you connect PagerDuty to ${TEAM_LABEL}? ${BOT_NAME} needs it`;
const ASK_AGAIN = `Can you connect PagerDuty again for ${TEAM_LABEL}? ${BOT_NAME} needs permission to add notes`;
const NOTES_TITLE = "Connect PagerDuty again to add notes";

function person(userId: string, name: string | null): Member {
  return { userId, name, role: "editor" };
}

const DANA = person("user-2", "Dana Reed");
const SAM: Member = { userId: "user-3", name: "Sam Rivera", role: "admin" };

async function statusReads(line: string): Promise<void> {
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe(line),
  );
}

describe("PagerDuty's card for a person who can't connect it", () => {
  it.each([
    {
      who: "the one person who can",
      members: [DANA, { ...SAM, role: "viewer" as const }],
      line: "Dana Reed can connect it",
    },
    {
      who: "both of two people",
      members: [DANA, SAM],
      line: "Dana Reed or Sam Rivera can connect it",
    },
    {
      who: "an admin when more than two can",
      members: [DANA, SAM, person("user-4", "Lee Park")],
      line: "An admin can connect it",
    },
    {
      who: "an admin, never the address, when a name is an email address",
      members: [person("user-2", "dana@example.com")],
      line: "An admin can connect it",
    },
    {
      who: "an admin when nobody has a name",
      members: [person("user-2", null)],
      line: "An admin can connect it",
    },
  ])("names $who, with no Connect", async ({ members, line }) => {
    mountMemberCard({
      role: "viewer",
      row: unconnected("pagerduty"),
      members,
      connectedBy: null,
    });

    await statusReads(line);

    expect(buttonNames()).toEqual(["Copy message"]);
    expect(
      screen.getByText(markedLine(`Connect PagerDuty to ${TEAM_LABEL}`)),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("@");
  });

  it("shows the message with a short address and copies it with the full one", async () => {
    userEvent.setup();
    mountMemberCard({
      role: "viewer",
      row: unconnected("pagerduty"),
      members: [DANA],
      connectedBy: null,
    });
    await statusReads("Dana Reed can connect it");

    expect(screen.getByText(`${ASK}: ${PAGE}`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy message" }));

    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
    expect(await navigator.clipboard.readText()).toBe(
      `${ASK}: https://${PAGE}`,
    );
  });

  it("leaves another service's card as it was", async () => {
    mountMemberCard({
      role: "viewer",
      row: unconnected("slack"),
      members: [DANA],
      connectedBy: null,
    });

    expect(
      await screen.findByText(`You can't change connectors in ${TEAM_LABEL}`),
    ).toBeTruthy();
    expect(screen.queryByText(/can connect it/)).toBeNull();
  });
});

describe("a connected PagerDuty card", () => {
  it("keeps the name and its usage answer when GitHub is refused", async () => {
    const card = mountMemberCard({
      role: "viewer",
      row: connectedPagerDuty(true),
      members: [DANA],
      connectedBy: DANA.userId,
    });
    await card.settled();
    await statusReads("Connected by Dana Reed");
    const { runtime } = harness;
    if (runtime === null) throw new Error("auth runtime was not started");
    const { queryClient } = card.live;
    const { result } = renderHook(
      () => ({
        viewer: useBotConnectorViewer(),
        github: useConnectorUsageQuery(ENVIRONMENT_ID, false, "github"),
      }),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={queryClient}>
            <OwnEnvironmentAuthProvider binding={runtime.binding}>
              {children}
            </OwnEnvironmentAuthProvider>
          </QueryClientProvider>
        ),
      },
    );
    await waitFor(() => expect(result.current.github).toBeNull());
    expect(card.usageParts()).toEqual(["others", "github"]);
    expect(
      queryClient.getQueryData(
        botConnectorQueryKeys.usagePart(
          result.current.viewer,
          ENVIRONMENT_ID,
          "others",
        ),
      ),
    ).toMatchObject({ installs: [{ connectedBy: DANA.userId }] });
    await statusReads("Connected by Dana Reed");
  });

  it.each([
    {
      reader: "somebody else than the person who connected it",
      role: "editor" as const,
      connectedBy: "user-2",
      members: [DANA],
      line: "Connected by Dana Reed",
    },
    {
      reader: "a person who can't change connectors",
      role: "viewer" as const,
      connectedBy: "user-2",
      members: [DANA],
      line: "Connected by Dana Reed",
    },
    {
      reader: "the person who connected it",
      role: "editor" as const,
      connectedBy: "user-1",
      members: [person("user-1", "Test User")],
      line: "Connected · acme",
    },
    {
      reader: "somebody else, when that name is an email address",
      role: "editor" as const,
      connectedBy: "user-2",
      members: [person("user-2", "dana@example.com")],
      line: "Connected · acme",
    },
    {
      reader: "somebody else, once that person has left",
      role: "editor" as const,
      connectedBy: "user-9",
      members: [DANA],
      line: "Connected · acme",
    },
  ])("reads $line to $reader", async ({ role, connectedBy, members, line }) => {
    const card = mountMemberCard({
      role,
      row: connectedPagerDuty(true),
      members,
      connectedBy,
    });

    await card.settled();

    expect(card.usageParts()).toEqual(["others"]);
    await statusReads(line);
    expect(buttonNames()).toEqual([]);
  });
});

describe("a proposal to add notes in PagerDuty", () => {
  it("offers to connect again while the connection may not add notes", async () => {
    proposeFor("notes");
    mountMemberCard({
      role: "editor",
      row: connectedPagerDuty(false),
      members: [],
      connectedBy: null,
    });

    expect(await screen.findByText(markedLine(NOTES_TITLE))).toBeTruthy();
    expect(buttonNames()).toEqual(["Not now", "Connect"]);
  });

  it.each([
    {
      card: "once the connection may add notes",
      purpose: "notes" as const,
      addsNotes: true,
    },
    {
      card: "where an older server doesn't say whether it may",
      purpose: "notes" as const,
      addsNotes: undefined,
    },
    {
      card: "for a proposal that isn't about notes",
      purpose: undefined,
      addsNotes: false,
    },
  ])("is simply connected $card", async ({ purpose, addsNotes }) => {
    proposeFor(purpose);
    const card = mountMemberCard({
      role: "editor",
      row: connectedPagerDuty(addsNotes),
      members: [],
      connectedBy: "user-1",
    });

    await card.settled();

    await statusReads("Connected · acme");
    expect(buttonNames()).toEqual([]);
  });

  it("asks a person who can't connect it to send for someone who can", async () => {
    proposeFor("notes");
    mountMemberCard({
      role: "viewer",
      row: connectedPagerDuty(false),
      members: [DANA],
      connectedBy: null,
    });

    await statusReads("Dana Reed can connect it");

    expect(screen.getByText(`${ASK_AGAIN}: ${PAGE}`)).toBeTruthy();
    expect(buttonNames()).toEqual(["Copy message"]);
  });

  it("starts a new attempt from Connect although PagerDuty is connected", async () => {
    proposeFor("notes");
    harness.servicesRoute = servicesOf(connectedPagerDuty(false));
    const wire = newReturnsWire(["pagerduty"]);
    wire.teamRole = "editor";
    wire.start = () => ({
      kind: "authorize",
      url: "https://identity.pagerduty.com/oauth/authorize?client_id=1",
      launchNonce: WIRE_LAUNCH_NONCE,
    });
    await mountCard({
      wire,
      catalogueId: "pagerduty",
      directory: teamDirectory("editor"),
    });
    const connect = await screen.findByRole("button", { name: "Connect" });
    await waitFor(() => expect(connect).toHaveProperty("disabled", false));

    fireEvent.click(connect);

    await waitFor(() =>
      expect(returnSteps(wire)).toEqual([
        "GET capabilities",
        "POST pagerduty/prepare",
        "POST pagerduty/start",
      ]),
    );
    expect(firstCall(wire, "prepare").body).toMatchObject({
      selection: { catalogueId: "pagerduty" },
    });
  });
});
