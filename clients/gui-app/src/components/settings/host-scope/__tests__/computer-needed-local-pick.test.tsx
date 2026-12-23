// The mocks and fixture this file stands on are the Local-pick suite's, written
// once in its mocks and support modules; only the vi.mock calls are per file.
vi.mock("@/lib/analytics", async () =>
  (
    await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks")
  ).analyticsModule(),
);
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  async (importOriginal) =>
    (
      await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks")
    ).hostsRunningConfigurationModule(
      await importOriginal<
        typeof import("@/components/settings/environment/use-hosts-running-configuration")
      >(),
    ),
);
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) =>
  (
    await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks")
  ).cloudChatQueriesModule(
    await importOriginal<
      typeof import("@/hooks/chats/use-cloud-chat-queries")
    >(),
  ),
);
vi.mock(
  "@/hooks/environment/use-registered-host-environment-statuses",
  async (importOriginal) =>
    (
      await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks")
    ).registeredStatusesModule(
      await importOriginal<
        typeof import("@/hooks/environment/use-registered-host-environment-statuses")
      >(),
    ),
);
vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (importOriginal) =>
    (
      await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks")
    ).minimumHostVersionModule(
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >(),
    ),
);
vi.mock("@/components/settings/host-scope/use-host-options", async () =>
  (
    await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks")
  ).hostOptionsModule(),
);
vi.mock("@/hooks/host/use-host-client-for", async () =>
  (
    await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks")
  ).hostClientForModule(),
);
vi.mock("@/lib/host", async (importOriginal) =>
  (
    await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks")
  ).libHostModule(await importOriginal<typeof import("@/lib/host")>()),
);

import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import {
  AWAY_HOST_ID,
  DEVELOPMENT_MANIFEST,
  AWAY_HOST_NAME,
  RELAY_BASE_URL,
  WINDOW_HOST_ID,
  listItem,
  mountWindowHost,
  personalStatusHandler,
  resetAwayFixture,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";

afterEach(resetAwayFixture);

describe("Environment ▸ Providers on a Local pick of an offline computer, served by Traycer cloud", () => {
  it("names the computer, offers the two computer actions, and has no way back to a computer that is not there", async () => {
    // Cloud serves and no computer is the app's: nothing to go "Back to".
    mountTestSelectionAuthority({ hosts: [], pool: "ready" });
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: AWAY_HOST_ID, hostName: AWAY_HOST_NAME },
    });
    const awayItem = listItem(AWAY_HOST_ID, "offline");
    world.registry = [listItem(WINDOW_HOST_ID, "connectable"), awayItem];
    world.directory = [
      mockLocalHostEntry,
      hostListItemToDirectoryEntry(awayItem, RELAY_BASE_URL),
    ];
    world.activeHostId = null;
    recordNegotiatedHostManifest(WINDOW_HOST_ID, DEVELOPMENT_MANIFEST);
    recordNegotiatedHostManifest(AWAY_HOST_ID, DEVELOPMENT_MANIFEST);
    const harness = mountWindowHost(personalStatusHandler("moved"));

    render(
      <harness.Wrapper>
        <RunnerHostProvider runnerHost={harness.runnerHost}>
          <TooltipProvider>
            <PersonalPageFrame section="providers">
              <ProvidersSettingsPanel />
            </PersonalPageFrame>
          </TooltipProvider>
        </RunnerHostProvider>
      </harness.Wrapper>,
    );

    const notice = await screen.findByTestId("host-scope-unreachable");
    expect(
      within(notice).getByText(`Can't reach ${AWAY_HOST_NAME} from here`),
    ).not.toBeNull();
    expect(
      within(notice).getByRole("button", { name: "Start a sandbox" }),
    ).not.toBeNull();
    expect(
      within(notice).getByRole("button", { name: "Connect a computer" }),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull();
  });
});
