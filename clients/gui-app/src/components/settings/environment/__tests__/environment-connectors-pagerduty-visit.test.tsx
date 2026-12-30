import {
  ALL_METHODS,
  handlers,
  openConnectorAuthorization,
} from "./environment-mcp-servers-test-support";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import ConnectorSettingsVisit from "@/components/settings/environment/connector-settings-visit";
import {
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  mountConnectorReturns,
  offerPagerDuty,
  wireEnvelope,
  type ConnectorReturnWireOptions,
  type ConnectorReturnWire,
  type ConnectorRuntimeFixture,
} from "./connector-return-runtime-test-support";
import { negotiateMethods } from "./mcp-skills-test-support";
import { RECEIPT } from "./environment-connectors-github-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
} from "./environment-connectors-support";
import { settled } from "./environment-connectors-plain-row-support";
import {
  mountSignedInTeamPage,
  poolSource,
  teamEnvironmentList,
  type TeamPageHarness,
} from "./team-configuration-test-support";

const INSTALL_URL = "https://app.pagerduty.com/oauth_apps/traycer";

/** The window a press on a service opens, for a bot or from a card. */
async function openWindow(
  catalogueId: "pagerduty" | "slack" | "sentry",
  wire: Partial<ConnectorReturnWireOptions>,
) {
  const service: EnvironmentConnectorSummary = {
    catalogueId,
    tools: null,
    events: { status: "disconnected", installs: [] },
    actionSnapshot: EMPTY_ACTION_SNAPSHOT,
  };
  negotiateMethods(ALL_METHODS);
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...handlers({ servers: () => [], hostServers: [] }),
    "environment.list": () => teamEnvironmentList("editor"),
  });
  let serviceReads = 0;
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => {
    serviceReads += 1;
    return {
      status: 200,
      text: JSON.stringify({ connectors: [service] }),
    };
  });
  const returns = await mountConnectorReturns(harness, wire);
  const onReturn = vi.fn<(connected: boolean) => void>();
  userEvent.setup();
  render(
    <ConnectorSettingsVisit
      intent={{
        catalogueId,
        returnTo: {
          kind: "chat",
          environmentId: "env-a",
          taskId: "task-visit",
          chatId: "bot-visit",
          hostId: "host-visit",
        },
      }}
      onReturn={onReturn}
    />,
    { wrapper: harness.Wrapper, reactStrictMode: true },
  );
  return { harness, onReturn, serviceReads: () => serviceReads, ...returns };
}

/** The same window once the browser came back with `refusal`. */
async function refusedWindow(
  catalogueId: "pagerduty" | "slack" | "sentry",
  refusal: Readonly<Record<string, unknown>>,
) {
  const visit = await openForRefusal(catalogueId, refusal);
  await receiveRefusal(visit);
  return visit;
}

async function openForRefusal(
  catalogueId: "pagerduty" | "slack" | "sentry",
  refusal: Readonly<Record<string, unknown>>,
) {
  const visit = await openWindow(catalogueId, {
    attempt: (call, operation) =>
      operation === "redeem"
        ? wireEnvelope(
            call,
            { kind: "refused", reason: null, ...refusal },
            WIRE_PHASE_ID,
          )
        : null,
  });
  await waitFor(() => expect(visit.runtime.opened).toHaveLength(1));
  return visit;
}

async function receiveRefusal(visit: {
  readonly harness: TeamPageHarness;
  readonly runtime: ConnectorRuntimeFixture;
  readonly wire: ConnectorReturnWire;
  readonly serviceReads: () => number;
}) {
  const before = visit.serviceReads();
  act(() =>
    visit.runtime.receive({
      attemptId: visit.wire.prepares()[0].attemptId ?? "",
      receipt: RECEIPT,
    }),
  );
  await screen.findByRole("alert");
  // The refusal can appear before the services refresh finishes. Other
  // queries on this team page need not finish before the person can retry.
  expect(
    visit.wire.attemptCalls().filter(({ operation }) => operation === "redeem"),
  ).toHaveLength(1);
  await waitFor(() => {
    expect(visit.serviceReads()).toBeGreaterThan(before);
    expect(
      visit.harness.queryClient.isFetching({
        queryKey: connectorServicesEnvironmentKey("env-a"),
      }),
    ).toBe(0);
  });
}

/** What the window offers beside Cancel, leaving out its own Back and Close. */
function waysOn(): string[] {
  const own = ["Back", "Close", "Cancel"];
  return within(screen.getByRole("dialog"))
    .getAllByRole("button")
    .map((item) => item.textContent)
    .filter((name) => !own.includes(name));
}

function button(name: string): HTMLElement {
  return screen.getByRole("button", { name });
}

it("does not start a first connection from a saved PagerDuty visit", async () => {
  const { runtime, harness } = await openWindow("pagerduty", {});
  await screen.findByText("Unavailable");
  await settled(harness);
  expect(runtime.opened).toEqual([]);
  expect(button("Continue in browser")).toHaveProperty("disabled", true);
});

describe("The window a press on PagerDuty opens", () => {
  beforeEach(offerPagerDuty);

  it("opens PagerDuty's page at once and waits behind it, with Open the page again", async () => {
    const { harness, runtime, onReturn } = await openWindow("pagerduty", {});
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

    await screen.findByText("Finish connecting in your browser");
    await settled(harness);
    expect(runtime.opened).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Continue in browser" }),
    ).toBeNull();

    await userEvent.click(button("Open the page again"));
    await waitFor(() => expect(runtime.opened).toHaveLength(2));
    expect(onReturn).not.toHaveBeenCalled();
  });

  it("offers Try again where the browser didn't open", async () => {
    const launch = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("no browser"))
      .mockResolvedValue(undefined);
    await openWindow("pagerduty", { launch });

    await screen.findByText("Couldn't open your browser");
    expect(launch).toHaveBeenCalledTimes(1);
    await userEvent.click(button("Try again"));

    await screen.findByText("Finish connecting in your browser");
    expect(launch).toHaveBeenCalledTimes(2);
  });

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
    "says who has to act, with the message for them and another try ($reason)",
    async ({ reason, approvalUrl, line, message, address }) => {
      const { runtime, onReturn } = await refusedWindow("pagerduty", {
        code: "connector_provider_refused",
        reason,
        approvalUrl,
        accounts: { signedIn: "acme" },
      });

      expect(screen.getByRole("alert").textContent).toBe(line);
      const shown = screen.getByText(message, { exact: false });
      expect(waysOn()).toEqual(["Copy message", "Try again"]);
      await userEvent.click(button("Copy message"));
      const copied = await navigator.clipboard.readText();
      expect(copied.startsWith(`${message}https://`)).toBe(true);
      expect(copied.endsWith(address)).toBe(true);
      expect(shown.textContent).toBe(copied.replace("https://", ""));
      expect(runtime.opened).toHaveLength(1);

      await userEvent.click(button("Try again"));
      await waitFor(() => expect(runtime.opened).toHaveLength(2));
      expect(onReturn).not.toHaveBeenCalled();
    },
  );

  it("leads to PagerDuty when the account has no room for a webhook", async () => {
    const { runtime } = await refusedWindow("pagerduty", {
      code: "connector_provider_refused",
      reason: "webhook_limit",
      accounts: { signedIn: "acme" },
    });

    expect(screen.getByRole("alert").textContent).toBe(
      "acme already has 10 webhooks, PagerDuty's limit",
    );
    expect(waysOn()).toEqual(["Open PagerDuty", "Try again"]);
    await userEvent.click(button("Open PagerDuty"));
    expect(openConnectorAuthorization).toHaveBeenCalledWith(
      "https://identity.pagerduty.com/",
      "account",
      expect.anything(),
    );
    expect(runtime.opened).toHaveLength(1);

    await userEvent.click(button("Try again"));
    await waitFor(() => expect(runtime.opened).toHaveLength(2));
  });

  it("offers Continue while an unrelated fetch is still pending", async () => {
    const queryKey = ["unrelated-team-read"];
    const held = Promise.withResolvers<boolean>();
    const visit = await openForRefusal("pagerduty", {
      code: "connector_access_denied",
    });
    const { queryClient } = visit.harness;
    const pending = queryClient.fetchQuery({
      queryKey,
      queryFn: () => held.promise,
    });
    try {
      await receiveRefusal(visit);
      expect(queryClient.isFetching({ queryKey })).toBe(1);
      expect(screen.getByRole("alert").textContent).toBe(
        "You cancelled in PagerDuty",
      );
      expect(button("Continue in browser")).toHaveProperty("disabled", false);
    } finally {
      held.resolve(true);
      await pending;
    }
  });

  it("keeps its own button where nobody else has to act", async () => {
    const { runtime } = await refusedWindow("pagerduty", {
      code: "connector_access_denied",
    });

    expect(screen.getByRole("alert").textContent).toBe(
      "You cancelled in PagerDuty",
    );
    expect(waysOn()).toEqual(["Continue in browser"]);
    expect(runtime.opened).toHaveLength(1);

    await userEvent.click(button("Continue in browser"));
    await waitFor(() => expect(runtime.opened).toHaveLength(2));
  });
});

describe("The window of a service without words of its own there", () => {
  it.each(["slack", "sentry"] as const)(
    "keeps the plain line and its own button (%s)",
    async (catalogueId) => {
      await refusedWindow(catalogueId, {
        code: "connector_provider_refused",
        reason: "service_permission",
      });

      expect(screen.getByRole("alert").textContent).toBe(
        "The service refused the connection. Check your access there, then try again.",
      );
      expect(waysOn()).toEqual(["Continue in browser"]);
    },
  );
});
