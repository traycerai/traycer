// The stage comes first: it wraps the card before the shared rigs load it.
import {
  TEAM_LABEL,
  buttonNames,
  installPagerDutyStage,
  servicesOf,
  teamDirectory,
  unconnected,
} from "./connector-proposal-live-pagerduty-test-support";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { markedLine } from "@/components/chat/__tests__/marked-line-matcher";
import { WIRE_LAUNCH_NONCE } from "@/components/settings/environment/__tests__/connector-return-runtime-test-support";
import * as links from "@/lib/links/open-link";
import {
  harness,
  installLiveHarness,
} from "./connector-proposal-live-test-support";
import {
  deliverReturn,
  mountCard,
  newReturnsWire,
  wireCalls,
  type MountedCard,
  type ReturnsWire,
} from "./connector-proposal-live-wire-test-support";

installLiveHarness();
installPagerDutyStage();

afterEach(() => {
  vi.restoreAllMocks();
});

const PAGE = "authn.example.test/dashboard/team/Acme%20Team/connectors";
const INSTALL_PAGE = "acme.pagerduty.com/apps/traycer";

interface Refusal {
  readonly code: string;
  readonly reason: string | null;
  readonly approvalUrl: string | undefined;
  readonly accounts:
    | { readonly signedIn: string; readonly connected: string | undefined }
    | undefined;
}

function providerRefused(reason: string): Refusal {
  return {
    code: "connector_provider_refused",
    reason,
    approvalUrl: undefined,
    accounts: { signedIn: "acme", connected: undefined },
  };
}

async function pressConnect(): Promise<void> {
  const connect = await screen.findByRole("button", { name: "Connect" });
  await waitFor(() => expect(connect).toHaveProperty("disabled", false));
  fireEvent.click(connect);
}

/** An attempt through the real connect flow that PagerDuty sends back refused. */
async function refusedAttempt(refusal: Refusal): Promise<{
  readonly card: MountedCard;
  readonly wire: ReturnsWire;
}> {
  harness.servicesRoute = servicesOf(unconnected("pagerduty"));
  const wire = newReturnsWire(["pagerduty"]);
  wire.teamRole = "editor";
  wire.start = () => ({
    kind: "authorize",
    url: "https://identity.pagerduty.com/oauth/authorize?client_id=1",
    launchNonce: WIRE_LAUNCH_NONCE,
  });
  wire.redeem = () => ({ kind: "refused", ...refusal });
  const card = await mountCard({
    wire,
    catalogueId: "pagerduty",
    directory: teamDirectory("editor"),
  });
  await pressConnect();
  await waitFor(() => expect(card.runner.launchUrls).toHaveLength(1));
  deliverReturn(card, wire);
  await screen.findByRole("alert");
  return { card, wire };
}

async function expectNewAttempt(
  card: MountedCard,
  wire: ReturnsWire,
): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  await waitFor(() => expect(card.runner.launchUrls).toHaveLength(2));
  expect(wireCalls(wire, "start")).toHaveLength(2);
}

describe("a PagerDuty attempt that somebody else has to act on", () => {
  it.each([
    {
      refusal: providerRefused("service_permission"),
      line: "A PagerDuty admin has to connect this",
      message: `Can you connect PagerDuty (acme) to ${TEAM_LABEL} in Traycer? You need to be an admin in PagerDuty and able to change connectors in Traycer:`,
      address: PAGE,
    },
    {
      refusal: {
        ...providerRefused("app_not_installed"),
        approvalUrl: `https://${INSTALL_PAGE}`,
      },
      line: "A PagerDuty admin has to install Traycer first",
      message:
        "Can you install Traycer in our PagerDuty account (acme)? Then I can connect it:",
      address: INSTALL_PAGE,
    },
  ])(
    "says '$line', with the message to send and Try again",
    async ({ refusal, line, message, address }) => {
      userEvent.setup();
      const { card, wire } = await refusedAttempt(refusal);

      expect(screen.getByRole("alert").textContent).toBe(line);
      expect(buttonNames()).toEqual(["Copy message", "Try again"]);
      expect(screen.getByText(`${message} ${address}`)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
      expect(
        await screen.findByRole("button", { name: "Copied" }),
      ).toBeTruthy();
      expect(await navigator.clipboard.readText()).toBe(
        `${message} https://${address}`,
      );
      await expectNewAttempt(card, wire);
    },
  );

  it("opens PagerDuty's site when the account has all the webhooks it may have", async () => {
    const openLink = vi.fn(() => Promise.resolve());
    vi.spyOn(links, "useOpenLink").mockReturnValue(openLink);
    const { card, wire } = await refusedAttempt(
      providerRefused("webhook_limit"),
    );

    expect(screen.getByRole("alert").textContent).toBe(
      "acme already has 10 webhooks, PagerDuty's limit",
    );
    expect(buttonNames()).toEqual(["Open PagerDuty", "Try again"]);
    fireEvent.click(screen.getByRole("button", { name: "Open PagerDuty" }));
    expect(openLink).toHaveBeenCalledExactlyOnceWith(
      "https://identity.pagerduty.com/",
      "account",
      expect.anything(),
    );
    await expectNewAttempt(card, wire);
  });
});

describe("a PagerDuty attempt the person can put right", () => {
  it.each([
    {
      refusal: {
        code: "connector_access_denied",
        reason: null,
        approvalUrl: undefined,
        accounts: undefined,
      },
      line: "You cancelled in PagerDuty",
    },
    {
      refusal: {
        code: "connector_account_mismatch",
        reason: null,
        approvalUrl: undefined,
        accounts: { signedIn: "bravo", connected: "acme" },
      },
      line: "You signed in to bravo. Your bots use acme.",
    },
  ])(
    "says '$line' and keeps the card's own buttons",
    async ({ refusal, line }) => {
      await refusedAttempt(refusal);

      expect(screen.getByRole("alert").textContent).toBe(line);
      expect(buttonNames()).toEqual(["Not now", "Connect"]);
      expect(
        screen.getByText(markedLine(`Connect PagerDuty to ${TEAM_LABEL}`)),
      ).toBeTruthy();
    },
  );
});
