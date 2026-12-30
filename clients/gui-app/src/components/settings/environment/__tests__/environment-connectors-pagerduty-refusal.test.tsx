import { openConnectorAuthorization } from "./environment-mcp-servers-test-support";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  CONNECTOR_ACCESS_ENDED,
  type EnvironmentConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  WIRE_PHASE_ID,
  mountConnectorReturns,
  offerPagerDuty,
  wireEnvelope,
} from "./connector-return-runtime-test-support";
import {
  choose,
  connectorNamed,
  listedConnectors,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";
import { RECEIPT } from "./environment-connectors-github-test-support";
import { EMPTY_ACTION_SNAPSHOT } from "./environment-connectors-support";
import {
  mountServiceRows,
  pagerDutyServiceRow,
  press,
  slackServiceRow,
} from "./environment-connectors-plain-row-support";

const PROVIDER_REFUSED = "connector_provider_refused";
const INSTALL_URL = "https://app.pagerduty.com/oauth_apps/traycer";

const accessEnded = pagerDutyServiceRow({
  status: "disconnected",
  statusReason: CONNECTOR_ACCESS_ENDED,
  tools: null,
});

const notConnected: EnvironmentConnectorSummary = {
  ...accessEnded,
  events: { status: "disconnected", installs: [] },
  actionSnapshot: EMPTY_ACTION_SNAPSHOT,
};

/** The page after the browser came back to PagerDuty's row with `refusal`. */
async function refusedPage(
  services: readonly EnvironmentConnectorSummary[],
  button: "Connect" | "Reconnect",
  refusal: Readonly<Record<string, unknown>>,
): Promise<{ readonly openAgain: () => void }> {
  if (button === "Connect") offerPagerDuty();
  const harness = mountServiceRows("editor", () => services);
  const { runtime, wire } = await mountConnectorReturns(harness, {
    attempt: (call, operation) =>
      operation === "redeem"
        ? wireEnvelope(
            call,
            { kind: "refused", reason: null, ...refusal },
            WIRE_PHASE_ID,
          )
        : null,
  });
  userEvent.setup();
  const page = render(<EnvironmentMcpServersPage />, {
    wrapper: harness.Wrapper,
  });
  await press("PagerDuty", button);
  await waitFor(() => expect(runtime.opened).toHaveLength(1));
  act(() =>
    runtime.receive({
      attemptId: wire.prepares()[0].attemptId ?? "",
      receipt: RECEIPT,
    }),
  );
  await waitForOffer(() =>
    expect(offeredBy(connectorNamed("PagerDuty"))).toContain("Dismiss"),
  );
  return {
    openAgain: () => {
      page.unmount();
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    },
  };
}

/** PagerDuty's row after the browser came back with `refusal`. */
async function refusedRow(
  service: EnvironmentConnectorSummary,
  button: "Connect" | "Reconnect",
  refusal: Readonly<Record<string, unknown>>,
): Promise<HTMLElement> {
  await refusedPage([service], button, refusal);
  return connectorNamed("PagerDuty");
}

/** The switch's two tabs, the open one marked. */
function switchTabs(): string[] {
  return screen
    .getAllByRole("tab")
    .map(
      (tab) =>
        `${tab.getAttribute("aria-selected") === "true" ? "> " : ""}${tab.textContent}`,
    );
}

describe("PagerDuty's row after a refusal", () => {
  it.each([
    {
      reason: "service_permission",
      approvalUrl: undefined,
      line: "A PagerDuty admin has to connect this",
      message:
        "Can you connect PagerDuty (acme) to Acme in Traycer? You need to be an admin in PagerDuty and able to change connectors in Traycer: ",
      address: "/team/Acme/connectors",
    },
    {
      reason: "app_not_installed",
      approvalUrl: INSTALL_URL,
      line: "A PagerDuty admin has to install Traycer first",
      message:
        "Can you install Traycer in our PagerDuty account (acme)? Then I can connect it: ",
      address: INSTALL_URL,
    },
  ])(
    "shows the message for the admin and copies it with its link ($reason)",
    async ({ reason, approvalUrl, line, message, address }) => {
      const row = await refusedRow(notConnected, "Connect", {
        code: PROVIDER_REFUSED,
        reason,
        approvalUrl,
        accounts: { signedIn: "acme" },
      });

      expect(standingOf(row)).toBe(line);
      const shown = within(row).getByText(message, { exact: false });
      choose(row, "Copy message");

      await waitFor(async () => {
        const copied = await navigator.clipboard.readText();
        expect(copied.startsWith(`${message}https://`)).toBe(true);
        expect(copied.endsWith(address)).toBe(true);
        expect(shown.textContent).toBe(copied.replace("https://", ""));
      });
      expect(offeredBy(row)).toEqual(["Copied", "Try again", "Dismiss"]);
    },
  );

  it("leads to PagerDuty when the account has no room for a webhook", async () => {
    const row = await refusedRow(notConnected, "Connect", {
      code: PROVIDER_REFUSED,
      reason: "webhook_limit",
      accounts: { signedIn: "acme" },
    });

    expect(standingOf(row)).toBe(
      "acme already has 10 webhooks, PagerDuty's limit",
    );
    expect(offeredBy(row)).toEqual(["Open PagerDuty", "Try again", "Dismiss"]);
    choose(row, "Open PagerDuty");

    expect(openConnectorAuthorization).toHaveBeenCalledWith(
      "https://identity.pagerduty.com/",
      "account",
      expect.anything(),
    );
  });

  it("names both accounts when a Reconnect signed in to another one", async () => {
    const row = await refusedRow(accessEnded, "Reconnect", {
      code: "connector_account_mismatch",
      accounts: { signedIn: "globex", connected: "acme" },
    });

    expect(standingOf(row)).toBe(
      "You signed in to globex. Your bots use acme.",
    );
    expect(offeredBy(row)).toEqual(["Try again", "Dismiss"]);
  });

  it("counts as one of your connectors, on the tab the page opens on", async () => {
    const { openAgain } = await refusedPage(
      [notConnected, { ...slackServiceRow(null, true), tools: null }],
      "Connect",
      {
        code: PROVIDER_REFUSED,
        reason: "service_permission",
        accounts: { signedIn: "acme" },
      },
    );
    const open = [
      "> Your connectors 2",
      expect.stringMatching(/^Add a connector \d+$/u),
    ];
    expect(switchTabs()).toEqual(open);
    expect(listedConnectors().rows).toEqual(["PagerDuty", "Slack"]);

    openAgain();

    await waitFor(() => expect(switchTabs()).toEqual(open));
    const row = connectorNamed("PagerDuty");
    expect(standingOf(row)).toBe("A PagerDuty admin has to connect this");

    choose(row, "Dismiss");

    await waitFor(() =>
      expect(switchTabs()).toEqual([
        "Your connectors 1",
        expect.stringMatching(/^> Add a connector \d+$/u),
      ]),
    );
  });
});
