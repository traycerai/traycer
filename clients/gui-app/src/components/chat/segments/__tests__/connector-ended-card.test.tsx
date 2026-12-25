// The stage comes first: it wraps the card before the shared rigs load it.
import {
  BOT_NAME,
  PROPOSED_BLOCK,
  TEAM_LABEL,
  buttonNames,
  connectedPagerDuty,
  endedBy,
  endedPagerDuty,
  installPagerDutyStage,
  mountMemberCard,
  servicesOf,
  teamDirectory,
  unconnected,
} from "./connector-proposal-live-pagerduty-test-support";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  endedLines,
  endedTime,
} from "@/components/chat/segments/connector-ended";
import { WIRE_LAUNCH_NONCE } from "@/components/settings/environment/__tests__/connector-return-runtime-test-support";
import {
  VIEWER_ID,
  deferred,
  harness,
  installLiveHarness,
} from "./connector-proposal-live-test-support";
import {
  mountCard,
  newReturnsWire,
  returnSteps,
} from "./connector-proposal-live-wire-test-support";

installLiveHarness();
installPagerDutyStage();

const AT = Date.now();
const TIME = endedTime(AT, AT);
const ACCESS_ENDED = {
  reason: "access_ended",
  at: AT,
  byName: null,
} as const;
const DANA = { userId: "user-2", name: "Dana Reed", role: "editor" } as const;
const READER = {
  userId: VIEWER_ID,
  name: "Sam Rivera",
  role: "editor",
} as const;

async function cardReads(title: string, detail: string): Promise<void> {
  const card = within(await screen.findByRole("group", { name: title }));
  expect(card.getByText(title)).toBeTruthy();
  expect(await card.findByText(detail)).toBeTruthy();
}

describe("the card of a service whose events ended", () => {
  it("offers Reconnect, and nothing to turn down, once the access ended", async () => {
    endedBy(ACCESS_ENDED);
    mountMemberCard({
      role: "editor",
      row: endedPagerDuty(),
      members: [DANA],
      connectedBy: null,
    });

    await waitFor(() => expect(buttonNames()).toEqual(["Reconnect"]));
    await cardReads("PagerDuty access ended", `No incidents since ${TIME}`);
  });

  it("offers Connect after somebody disconnected it, and names them", async () => {
    endedBy({ reason: "disconnected", at: AT, byName: "Dana Reed" });
    mountMemberCard({
      role: "editor",
      row: unconnected("pagerduty"),
      members: [DANA],
      connectedBy: null,
    });

    await waitFor(() => expect(buttonNames()).toEqual(["Connect"]));
    await cardReads("PagerDuty disconnected", `By Dana Reed, ${TIME}`);
  });

  it("names who can reconnect it, with what to send them", async () => {
    endedBy(ACCESS_ENDED);
    mountMemberCard({
      role: "viewer",
      row: endedPagerDuty(),
      members: [DANA],
      connectedBy: null,
    });

    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "Dana Reed can reconnect it",
      ),
    );
    expect(buttonNames()).toEqual(["Copy message"]);
    expect(
      screen.getByText(
        `Can you reconnect PagerDuty for ${TEAM_LABEL}? ${BOT_NAME} has seen no incidents since ${TIME}: auth.traycer.invalid/team/Acme%20Team/connectors`,
      ),
    ).toBeTruthy();
    await cardReads("PagerDuty access ended", `No incidents since ${TIME}`);
  });

  it.each([DANA, READER])(
    "says that $name connected it again, whoever reads it",
    async ({ userId, name }) => {
      endedBy(ACCESS_ENDED);
      const card = mountMemberCard({
        role: "editor",
        row: connectedPagerDuty(true),
        members: [DANA, READER],
        connectedBy: userId,
      });

      await card.settled();

      await cardReads("PagerDuty connected", `acme · by ${name}`);
      expect(buttonNames()).toEqual([]);
    },
  );

  it("waits for a list of its own where an older one says connected", async () => {
    const { live } = mountMemberCard({
      role: "editor",
      row: connectedPagerDuty(true),
      members: [DANA],
      connectedBy: DANA.userId,
      peerBlockId: PROPOSED_BLOCK,
    });
    await waitFor(() => expect(screen.getAllByRole("status")).toHaveLength(2));
    live.queryClient.setDefaultOptions({ queries: { staleTime: 60_000 } });
    const answer = deferred<Response>();
    harness.servicesRoute = () => answer.promise;

    endedBy(ACCESS_ENDED);
    live.replacePrimaryBlock("ended-block");

    await cardReads("PagerDuty access ended", `No incidents since ${TIME}`);
    expect(screen.queryByRole("button", { name: "Reconnect" })).toBeNull();
    answer.resolve(servicesOf(endedPagerDuty())());
    expect(
      await screen.findByRole("button", { name: "Reconnect" }),
    ).toBeTruthy();
  });

  it("starts a new attempt from Reconnect", async () => {
    endedBy(ACCESS_ENDED);
    harness.servicesRoute = servicesOf(endedPagerDuty());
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
    const reconnect = await screen.findByRole("button", { name: "Reconnect" });
    await waitFor(() => expect(reconnect).toHaveProperty("disabled", false));

    fireEvent.click(reconnect);

    await waitFor(() =>
      expect(returnSteps(wire)).toEqual([
        "GET capabilities",
        "POST pagerduty/prepare",
        "POST pagerduty/start",
      ]),
    );
  });
});

describe("when a service's events ended", () => {
  const NOW = new Date(2026, 11, 25, 12, 0).getTime();
  const clock = endedTime(new Date(2026, 11, 25, 9, 14).getTime(), NOW);

  it("is the clock today, with the day before it yesterday, then the day", () => {
    expect(clock).toMatch(/9:14/);
    expect(endedTime(new Date(2026, 11, 24, 9, 14).getTime(), NOW)).toBe(
      `yesterday ${clock}`,
    );
    expect(
      endedTime(new Date(2026, 10, 2, 9, 14).getTime(), NOW),
    ).not.toContain("9:14");
  });

  it("is the time alone when nobody is known to have disconnected it", () => {
    expect(
      endedLines(
        "PagerDuty",
        {
          reason: "disconnected",
          at: new Date(2026, 11, 25, 9, 14).getTime(),
          byName: null,
        },
        NOW,
      ),
    ).toEqual({ title: "PagerDuty disconnected", detail: clock });
  });
});
