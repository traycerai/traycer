// The stage comes first: it wraps the card before the shared rigs load it.
import {
  BOT_NAME,
  INSTALL_KEY,
  PROPOSED_BLOCK,
  SWITCH_ON_PATH,
  TEAM_LABEL,
  answerSwitchOn,
  buttonNames,
  connectedPagerDuty,
  endedBy,
  endedPagerDuty,
  installPagerDutyStage,
  mountMemberCard,
  servicesOf,
  stoppedPagerDuty,
  teamDirectory,
  unconnected,
} from "./connector-proposal-live-pagerduty-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  endedLines,
  endedTime,
} from "@/components/chat/segments/connector-ended";
import { WIRE_LAUNCH_NONCE } from "@/components/settings/environment/__tests__/connector-return-runtime-test-support";
import { jsonResponse } from "@/hooks/environment/__tests__/own-environment-authn-test-support";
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
        `Can you reconnect PagerDuty for ${TEAM_LABEL}? ${BOT_NAME} has seen no incidents since ${TIME}: auth.traycer.invalid/dashboard/team/Acme%20Team/connectors`,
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

function switchOnBodies(): ReadonlyArray<unknown> {
  const requests = harness.transport?.requests ?? [];
  return requests
    .filter((request) => request.url.pathname === SWITCH_ON_PATH)
    .map((request): unknown =>
      typeof request.body === "string" ? JSON.parse(request.body) : null,
    );
}

function mountStopped(
  role: "editor" | "viewer",
  reason: "webhook_off" | "webhook_deleted",
) {
  endedBy({ reason, at: AT, byName: null });
  return mountMemberCard({
    role,
    row: stoppedPagerDuty(reason),
    members: [DANA],
    connectedBy: null,
  });
}

/** PagerDuty takes the switch, and the next list says the webhook is on. */
function switchesOn(): Response {
  harness.servicesRoute = servicesOf(connectedPagerDuty(true));
  return jsonResponse(200, { state: "on" });
}

const SWITCH_BODY = {
  installKey: INSTALL_KEY,
  ownershipGeneration: "88888888-8888-4888-8888-888888888888",
};

describe("the card of a service whose webhook sends nothing", () => {
  it.each([
    { reason: "webhook_off" as const, title: "PagerDuty webhook off" },
    { reason: "webhook_deleted" as const, title: "PagerDuty webhook deleted" },
  ])(
    "offers an editor Switch on alone ($reason)",
    async ({ reason, title }) => {
      mountStopped("editor", reason);

      await waitFor(() => expect(buttonNames()).toEqual(["Switch on"]));
      await cardReads(title, "No incidents arrive");
    },
  );

  it("switches the webhook on once, and then says it is on again", async () => {
    mountStopped("editor", "webhook_off");
    const held = deferred<Response>();
    answerSwitchOn(() => held.promise);
    const button = await screen.findByRole("button", { name: "Switch on" });

    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });

    await waitFor(() => expect(button).toHaveProperty("disabled", true));
    await waitFor(() => expect(switchOnBodies()).toEqual([SWITCH_BODY]));
    held.resolve(switchesOn());
    await cardReads("PagerDuty’s webhook is on again", "acme");
    expect(buttonNames()).toEqual([]);
    expect(switchOnBodies()).toEqual([SWITCH_BODY]);
  });

  it("says why PagerDuty refused, with its page and Try again for Switch on", async () => {
    mountStopped("editor", "webhook_deleted");
    answerSwitchOn(() =>
      jsonResponse(403, {
        code: "connector_provider_refused",
        reason: "webhook_limit",
      }),
    );

    fireEvent.click(await screen.findByRole("button", { name: "Switch on" }));

    expect(
      await screen.findByText(
        "acme already has 10 webhooks, PagerDuty's limit",
      ),
    ).toBeTruthy();
    expect(buttonNames()).toEqual(["Open PagerDuty", "Try again"]);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(switchOnBodies()).toHaveLength(2));
  });

  it("keeps Switch on after a failure, and says so", async () => {
    mountStopped("editor", "webhook_off");
    answerSwitchOn(() => jsonResponse(503, { code: "connector_unavailable" }));

    fireEvent.click(await screen.findByRole("button", { name: "Switch on" }));

    expect(
      await screen.findByText("Couldn't switch the webhook on. Try again."),
    ).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Switch on" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
  });

  it("names to a viewer who can switch it on, with what to send them", async () => {
    mountStopped("viewer", "webhook_off");

    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "Dana Reed can switch it on",
      ),
    );
    expect(buttonNames()).toEqual(["Copy message"]);
    expect(
      screen.getByText(
        `Can you switch on PagerDuty’s webhook for ${TEAM_LABEL}? ${BOT_NAME} gets no incidents: auth.traycer.invalid/dashboard/team/Acme%20Team/connectors`,
      ),
    ).toBeTruthy();
  });

  it("offers no button once nobody has the service connected", async () => {
    endedBy({ reason: "webhook_off", at: AT, byName: null });
    const { live } = mountMemberCard({
      role: "editor",
      row: unconnected("pagerduty"),
      members: [DANA],
      connectedBy: null,
    });

    await waitFor(() => {
      expect(harness.servicesCalls.length).toBeGreaterThan(0);
      expect(live.queryClient.isFetching()).toBe(0);
    });

    await cardReads("PagerDuty webhook off", "No incidents arrive");
    expect(buttonNames()).toEqual([]);
  });

  it.each([
    { webhook: "stopped", row: stoppedPagerDuty("webhook_off"), reads: true },
    { webhook: "on", row: connectedPagerDuty(true), reads: false },
  ])(
    "reads the list again while the webhook is $webhook: $reads",
    async ({ row, reads }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
      try {
        endedBy({ reason: "webhook_off", at: AT, byName: null });
        const { live } = mountMemberCard({
          role: "editor",
          row,
          members: [DANA],
          connectedBy: null,
        });
        await waitFor(() => {
          expect(harness.servicesCalls.length).toBeGreaterThan(0);
          expect(live.queryClient.isFetching()).toBe(0);
        });
        const before = harness.servicesCalls.length;

        await act(async () => {
          await vi.advanceTimersByTimeAsync(15_000);
        });

        expect(harness.servicesCalls.length > before).toBe(reads);
      } finally {
        focus.mockRestore();
        vi.useRealTimers();
      }
    },
  );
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
