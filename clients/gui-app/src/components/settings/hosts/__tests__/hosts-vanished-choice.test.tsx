// A saved computer that leaves the configuration it was chosen in keeps its
// choice, and the detail's "no longer here" notice, until the person forgets
// it. The Hosts page runs as the app has it, with the REAL scope hooks, pick
// store and host-list projection; only the host lists' inputs and the host
// clients are stood in, as local-pick-computer-away.test.tsx stands them in.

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

import { act, render, screen, waitFor, within } from "@testing-library/react";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostQueryKeys } from "@/lib/query-keys";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import {
  AWAY_HOST_ID,
  AWAY_HOST_NAME,
  CHOICE,
  OTHER_HOST_ID,
  RELAY_BASE_URL,
  answerPersonalMembers,
  chosenInside,
  listItem,
  mountHostPage,
  recordRegionManifests,
  resetAwayFixture,
  setAccountComputers,
  shownHostName,
  showsHost,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import { installListLayout } from "./hosts-list-layout";

/** A row's own test id; its name inside is `hosts-list-row-name-…`. */
const ROW_TEST_ID = /^hosts-list-row-(?!name-)/;
const THIRD_HOST_ID = "host-e";
const THIRD_HOST_NAME = "E name";

let restoreListLayout: (() => void) | null = null;

beforeEach(() => {
  restoreListLayout = installListLayout();
});

afterEach(() => {
  restoreListLayout?.();
  restoreListLayout = null;
  resetAwayFixture();
});

function rowHostId(row: HTMLElement): string {
  return (row.getAttribute("data-testid") ?? "").replace(ROW_TEST_ID, "");
}

/** The host ids of the list rows drawn as the open one. */
function openRows(): string[] {
  return screen
    .queryAllByTestId(ROW_TEST_ID)
    .filter((row) => row.getAttribute("aria-current") === "true")
    .map(rowHostId);
}

describe("A saved computer that leaves Personal: Hosts page", () => {
  it("shows the notice and Forget with no other row open, and Forget opens the first row", async () => {
    const user = userEvent.setup();
    recordRegionManifests();
    answerPersonalMembers(AWAY_HOST_ID, OTHER_HOST_ID, THIRD_HOST_ID);
    setAccountComputers({ awayListed: true, awayConnectivity: "connectable" });
    // A third computer, so Personal still lists two once G leaves it and the
    // page keeps its list.
    const third = {
      ...listItem(THIRD_HOST_ID, "connectable"),
      displayName: THIRD_HOST_NAME,
    };
    world.registry = [...world.registry, third];
    world.directory = [
      ...world.directory,
      hostListItemToDirectoryEntry(third, RELAY_BASE_URL),
    ];
    useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
    useSettingsHostScopeStore.setState({
      hostByEnvironment: { personal: CHOICE },
    });
    const { harness, tree } = mountHostPage(false);
    render(tree());
    await showsHost(AWAY_HOST_NAME);
    expect(openRows()).toEqual([AWAY_HOST_ID]);

    // Personal's next host list no longer runs G; the account still lists it.
    answerPersonalMembers(OTHER_HOST_ID, THIRD_HOST_ID);
    await act(() =>
      harness.queryClient.refetchQueries({
        predicate: (query) =>
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "environment.host.list",
          ),
      }),
    );

    const notice = await screen.findByTestId("host-scope-vanished");
    expect(
      within(notice).getByText(`${AWAY_HOST_NAME} is no longer here.`),
    ).not.toBeNull();
    expect(screen.getByTestId("host-scope-forget-vanished")).not.toBeNull();
    expect(screen.queryByTestId(`hosts-list-row-${AWAY_HOST_ID}`)).toBeNull();
    expect(screen.getAllByTestId(ROW_TEST_ID).map(rowHostId).sort()).toEqual(
      [OTHER_HOST_ID, THIRD_HOST_ID].sort(),
    );
    expect(openRows()).toEqual([]);
    expect(shownHostName()).toBeNull();
    expect(chosenInside()).toEqual({ personal: CHOICE });

    await user.click(screen.getByTestId("host-scope-forget-vanished"));
    const first = rowHostId(screen.getAllByTestId(ROW_TEST_ID)[0]);
    await waitFor(() => {
      expect(openRows()).toEqual([first]);
    });
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
    // Forget drops the choice, and the page opens its first row by default.
    expect(chosenInside().personal).toBeUndefined();
    await showsHost(
      screen.getByTestId(`hosts-list-row-name-${first}`).textContent,
    );
  });
});
