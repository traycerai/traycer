import { openConnectorAuthorization } from "./environment-mcp-servers-test-support";
import { renderHook, screen } from "@testing-library/react";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { OpenLink, useOpenLink } from "@/lib/links/open-link";
import { confirmDisconnect } from "./environment-connectors-support";
import type { TeamPageHarness } from "./team-configuration-test-support";
import {
  SERVICES_READ,
  answerWith,
  disconnectRoute,
  holdNext,
  mountHeldServiceRow,
  press,
  requireSingleItem,
  rowActions,
  settled,
} from "./environment-connectors-plain-row-support";

const UNINSTALL_URL = "https://sentry.io/settings/acme/sentry-apps/traycer/";

const SERVICE_NAMES = { discord: "Discord", sentry: "Sentry" } as const;

function disconnected(
  status: number,
  uninstallUrl: string | null,
): EnvironmentTransportAnswer {
  return {
    status,
    text: JSON.stringify({
      status: "disconnected",
      ...(uninstallUrl === null ? {} : { sentryUninstallUrl: uninstallUrl }),
    }),
  };
}

function mountConnected(provider: "discord" | "sentry") {
  return mountHeldServiceRow({
    provider,
    status: "connected",
    teamsAddUrl: null,
    role: "editor",
  });
}

/** Presses the row's Disconnect and leaves the question open. */
async function askToDisconnect(name: string): Promise<void> {
  await screen.findByText(name, { exact: true });
  await press(name, "Disconnect");
}

/** The row offers Connect again and the press has run to its end. */
async function connectOffered(
  name: string,
  harness: TeamPageHarness,
): Promise<void> {
  await screen.findByRole("button", { name: "Connect" });
  await settled(harness);
  expect(rowActions(requireSingleItem(name))).toEqual(["Connect"]);
}

describe("Sentry's uninstall page after a Disconnect", () => {
  it("opens once in the person's browser, only after they confirm", async () => {
    const { harness } = mountConnected("sentry");
    const held = holdNext(harness, disconnectRoute("sentry"));
    await askToDisconnect("Sentry");
    expect(openConnectorAuthorization).not.toHaveBeenCalled();

    confirmDisconnect();
    await held.asked();
    held.release(disconnected(200, UNINSTALL_URL));

    await connectOffered("Sentry", harness);
    expect(openConnectorAuthorization.mock.calls).toEqual([
      [UNINSTALL_URL, "account", null],
    ]);
  });

  it.each(["sentry", "discord"] as const)(
    "opens nothing when the %s answer names no page",
    async (provider) => {
      const { harness } = mountConnected(provider);
      await askToDisconnect(SERVICE_NAMES[provider]);
      confirmDisconnect();

      await connectOffered(SERVICE_NAMES[provider], harness);
      expect(openConnectorAuthorization).not.toHaveBeenCalled();
    },
  );

  it("opens nothing when the Disconnect is refused", async () => {
    const { harness } = mountConnected("sentry");
    answerWith(
      harness,
      disconnectRoute("sentry"),
      disconnected(409, UNINSTALL_URL),
    );
    await askToDisconnect("Sentry");
    confirmDisconnect();

    expect(
      await screen.findByText("Couldn't disconnect. Try again."),
    ).toBeTruthy();
    await settled(harness);
    expect(openConnectorAuthorization).not.toHaveBeenCalled();
  });

  it.each([
    {
      during: "the request is running",
      heldRoute: disconnectRoute("sentry"),
      answer: disconnected(200, UNINSTALL_URL),
    },
    {
      during: "the list is read again after the answer",
      heldRoute: SERVICES_READ,
      answer: null,
    },
  ])(
    "opens nothing when the person leaves while $during",
    async ({ heldRoute, answer }) => {
      const { harness, leave } = mountConnected("sentry");
      holdNext(harness, disconnectRoute("sentry")).release(
        disconnected(200, UNINSTALL_URL),
      );
      await askToDisconnect("Sentry");
      const held = holdNext(harness, heldRoute);
      confirmDisconnect();
      await held.asked();

      leave();
      held.release(answer);

      await settled(harness);
      expect(openConnectorAuthorization).not.toHaveBeenCalled();
    },
  );

  it("keeps the service disconnected when the browser can't be opened", async () => {
    const real = await vi.importActual<{ useOpenLink: typeof useOpenLink }>(
      "@/lib/links/open-link",
    );
    const { harness } = mountConnected("sentry");
    holdNext(harness, disconnectRoute("sentry")).release(
      disconnected(200, UNINSTALL_URL),
    );
    await askToDisconnect("Sentry");
    const { result } = renderHook(() => real.useOpenLink(), {
      wrapper: harness.Wrapper,
    });
    openConnectorAuthorization.mockImplementation(
      (...args: Parameters<OpenLink>) => result.current(...args),
    );
    const open = vi
      .spyOn(harness.runnerHost, "openExternalLink")
      .mockRejectedValue(new Error("The browser did not open."));

    confirmDisconnect();
    await connectOffered("Sentry", harness);
    expect(open.mock.calls).toEqual([[UNINSTALL_URL]]);
    expect(vi.mocked(toast.error).mock.calls).toEqual([
      ["Couldn't open link", expect.anything()],
    ]);
    expect(screen.queryByText("Couldn't disconnect. Try again.")).toBeNull();
  });
});
