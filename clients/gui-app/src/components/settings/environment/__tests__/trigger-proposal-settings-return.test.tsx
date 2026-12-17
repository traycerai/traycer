import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import ConnectorSettingsVisit from "@/components/settings/environment/connector-settings-visit";
import type { ConnectorSettingsIntent } from "@/stores/tabs/settings-open-intent-store";
import { ALL_METHODS, handlers } from "./environment-mcp-servers-test-support";
import { negotiateMethods } from "./mcp-skills-test-support";
import {
  mountSignedInTeamPage,
  poolSource,
} from "./team-configuration-test-support";
import { CONNECTOR_SERVICES_PATH } from "./environment-connectors-support";

const EVENTS_INSTALL_KEY = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const REPLACEMENT_INSTALL_KEY = "cccccccc-dddd-4eee-8fff-111111111111";

function visitIntent(catalogueId: string): ConnectorSettingsIntent {
  return {
    catalogueId,
    returnTo: {
      kind: "chat",
      environmentId: "env-a",
      taskId: "task-proposal-settings",
      chatId: "bot-proposal-settings",
      hostId: "host-proposal-settings",
    },
  };
}

function connectedSentryServices(installKey: string) {
  return {
    connectors: [
      {
        catalogueId: "sentry",
        tools: null,
        events: {
          status: "connected",
          installs: [
            {
              id: installKey,
              environmentId: "env-a",
              provider: "sentry",
              vendorAccountId: "sentry-account-1",
              vendorAccountLabel: "Checkout",
              botAddress: null,
              status: "connected",
              statusReason: null,
            },
          ],
        },
        actionSnapshot: {
          tools: null,
          install: {
            installKey,
            ownershipGeneration: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
            credentialRevision: 1,
          },
        },
      },
    ],
  };
}

function disconnectedSentryServices() {
  return {
    connectors: [
      {
        catalogueId: "sentry",
        tools: null,
        events: { status: "disconnected", installs: [] },
        actionSnapshot: { tools: null, install: null },
      },
    ],
  };
}

function connectedManagedGithubServices() {
  return {
    connectors: [
      {
        catalogueId: "github",
        tools: {
          status: "connected",
          serverId: "550e8400-e29b-41d4-a716-446655440000",
        },
        events: {
          kind: "managed_elsewhere",
          status: "connected",
          installs: [],
        },
        actionSnapshot: {
          tools: {
            serverId: "550e8400-e29b-41d4-a716-446655440000",
            updatedAt: "2026-12-12T08:30:00.000Z",
          },
          install: null,
        },
      },
    ],
  };
}

function mountSettingsVisit(catalogueId: string, services: () => unknown) {
  negotiateMethods(ALL_METHODS);
  const harness = mountSignedInTeamPage(
    poolSource("editor"),
    handlers({ servers: () => [], hostServers: [] }),
  );
  const onConnected = vi.fn<(eventsInstallKey: string | null) => void>();
  const onReturn = vi.fn<(connected: boolean) => void>();
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, async () => ({
    status: 200,
    text: JSON.stringify(await services()),
  }));
  render(
    <ConnectorSettingsVisit
      intent={visitIntent(catalogueId)}
      onConnected={onConnected}
      onReturn={onReturn}
    />,
    { wrapper: harness.Wrapper },
  );
  return { harness, onConnected, onReturn };
}

describe("Settings return evidence for a trigger proposal", () => {
  it("returns only the connected Sentry events installation through the real Settings visit", async () => {
    const { onConnected, onReturn } = mountSettingsVisit("sentry", () =>
      connectedSentryServices(EVENTS_INSTALL_KEY),
    );

    await screen.findByRole("button", { name: "Continue in browser" });
    await waitFor(() =>
      expect(onConnected).toHaveBeenCalledExactlyOnceWith(EVENTS_INSTALL_KEY),
    );
    expect(onReturn).not.toHaveBeenCalled();
  });

  it("returns no account key for managed GitHub and preserves cancel", async () => {
    const { onConnected, onReturn } = mountSettingsVisit("github", () =>
      connectedManagedGithubServices(),
    );

    await screen.findByRole("button", { name: "Continue in browser" });
    await waitFor(() =>
      expect(onConnected).toHaveBeenCalledExactlyOnceWith(null),
    );
    expect(onReturn).not.toHaveBeenCalled();
  });

  it("keeps the legacy non-chat completion callback", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    const onReturn = vi.fn<(connected: boolean) => void>();
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify(connectedSentryServices(EVENTS_INSTALL_KEY)),
    }));
    render(
      <EnvironmentMcpServersPage
        visit={{
          environmentId: "env-a",
          catalogueId: "sentry",
          onReturn,
        }}
      />,
      { wrapper: harness.Wrapper },
    );

    await screen.findByRole("button", { name: "Continue in browser" });
    await waitFor(() => expect(onReturn).toHaveBeenCalledExactlyOnceWith(true));
  });

  it("returns false when the person goes Back during a Settings visit", async () => {
    const { onReturn } = mountSettingsVisit("sentry", () =>
      disconnectedSentryServices(),
    );

    await screen.findByRole("button", { name: "Cancel" });
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onReturn).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("reports A then replacement B across a second Refresh while the service read is pending", async () => {
    let serviceAnswer: unknown = disconnectedSentryServices();
    let releaseServiceRefresh = (): void => undefined;
    let serviceRefresh: Promise<void> | null = null;
    let blockedReadStarted = false;
    const { harness, onConnected } = mountSettingsVisit("sentry", async () => {
      if (serviceRefresh !== null) {
        blockedReadStarted = true;
        await serviceRefresh;
      }
      return serviceAnswer;
    });

    await screen.findByRole("button", { name: "Continue in browser" });
    serviceAnswer = connectedSentryServices(EVENTS_INSTALL_KEY);
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: ["environment", "connector-services"],
      });
    });
    await waitFor(() =>
      expect(onConnected).toHaveBeenLastCalledWith(EVENTS_INSTALL_KEY),
    );

    serviceAnswer = connectedSentryServices(REPLACEMENT_INSTALL_KEY);
    serviceRefresh = new Promise<void>((resolve) => {
      releaseServiceRefresh = resolve;
    });
    void harness.queryClient.invalidateQueries({
      queryKey: ["environment", "connector-services"],
    });
    await waitFor(() => expect(blockedReadStarted).toBe(true));
    await screen.findByRole("button", { name: "Refresh" });
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    act(() => {
      releaseServiceRefresh();
    });

    await waitFor(() =>
      expect(onConnected).toHaveBeenLastCalledWith(REPLACEMENT_INSTALL_KEY),
    );
    expect(onConnected.mock.calls[0]).toEqual([EVENTS_INSTALL_KEY]);
    serviceRefresh = null;
  });
});
