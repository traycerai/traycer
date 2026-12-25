import { ALL_METHODS, handlers } from "./environment-mcp-servers-test-support";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import ConnectorSettingsVisit from "@/components/settings/environment/connector-settings-visit";
import {
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  mountConnectorReturns,
  wireEnvelope,
  type ConnectorReturnWireOptions,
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
} from "./team-configuration-test-support";

const NOT_CONNECTED: EnvironmentConnectorSummary = {
  catalogueId: "pagerduty",
  tools: null,
  events: { status: "disconnected", installs: [] },
  actionSnapshot: EMPTY_ACTION_SNAPSHOT,
};

/** The window a press on PagerDuty opens, for a bot or from a card. */
async function openWindow(wire: Partial<ConnectorReturnWireOptions>) {
  negotiateMethods(ALL_METHODS);
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...handlers({ servers: () => [], hostServers: [] }),
    "environment.list": () => teamEnvironmentList("editor"),
  });
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
    status: 200,
    text: JSON.stringify({ connectors: [NOT_CONNECTED] }),
  }));
  const returns = await mountConnectorReturns(harness, wire);
  const onReturn = vi.fn<(connected: boolean) => void>();
  userEvent.setup();
  render(
    <ConnectorSettingsVisit
      intent={{
        catalogueId: "pagerduty",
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
  return { harness, onReturn, ...returns };
}

function button(name: string): HTMLElement {
  return screen.getByRole("button", { name });
}

describe("The window a press on PagerDuty opens", () => {
  it("opens PagerDuty's page at once and waits behind it, with Open again", async () => {
    const { harness, runtime, onReturn } = await openWindow({});
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

    await screen.findByText("Waiting for PagerDuty");
    await settled(harness);
    expect(runtime.opened).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Continue in browser" }),
    ).toBeNull();

    await userEvent.click(button("Having trouble?"));
    await userEvent.click(screen.getByRole("menuitem", { name: "Open again" }));
    await waitFor(() => expect(runtime.opened).toHaveLength(2));
    expect(onReturn).not.toHaveBeenCalled();
  });

  it("offers Try again where the browser didn't open", async () => {
    const launch = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("no browser"))
      .mockResolvedValue(undefined);
    await openWindow({ launch });

    await screen.findByText("Couldn't open your browser");
    expect(launch).toHaveBeenCalledTimes(1);
    await userEvent.click(button("Try again"));

    await screen.findByText("Waiting for PagerDuty");
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it("opens nothing more by itself once PagerDuty refused, only from its button", async () => {
    const { harness, runtime, wire, onReturn } = await openWindow({
      attempt: (call, operation) =>
        operation === "redeem"
          ? wireEnvelope(
              call,
              {
                kind: "refused",
                code: "connector_provider_refused",
                reason: "service_permission",
                accounts: { signedIn: "acme" },
              },
              WIRE_PHASE_ID,
            )
          : null,
    });
    await waitFor(() => expect(runtime.opened).toHaveLength(1));
    act(() =>
      runtime.receive({
        attemptId: wire.prepares()[0].attemptId ?? "",
        receipt: RECEIPT,
      }),
    );

    const again = await screen.findByRole("button", {
      name: "Continue in browser",
    });
    await settled(harness);
    expect(runtime.opened).toHaveLength(1);
    expect(onReturn).not.toHaveBeenCalled();

    await userEvent.click(again);
    await waitFor(() => expect(runtime.opened).toHaveLength(2));
  });
});
