import {
  mountShell,
  findSettingsElement,
  members,
  machine,
} from "./hosts-moved-computer-fixture";
import userEvent from "@testing-library/user-event";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  recordNameOf,
  AWAY_HOST_ID,
  AWAY_HOST_NAME,
  OTHER_HOST_ID,
  PERSONAL_ENV,
  TEAM_ID,
  WINDOW_HOST_ID,
  setAccountComputers,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";

import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { browserTabId } from "@/lib/browser-tab-identity";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";

import { settingsOverlayModule } from "@/stores/tabs/overlays/settings";

import { configurationItem } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";

const ITEMS_PATH = `/api/v3/environments/${PERSONAL_ENV}/items`;

function preparePersonalHosts(): void {
  setAccountComputers({ awayListed: true, awayConnectivity: "connectable" });
  members.set(TEAM_ID, []);
  members.set(PERSONAL_ENV, [WINDOW_HOST_ID, OTHER_HOST_ID, AWAY_HOST_ID]);
  machine.place = { kind: "personal" };
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-me", username: "user-me" },
  });
  window.localStorage.setItem(
    recordNameOf(browserTabId()),
    JSON.stringify({
      state: { pick: { kind: "personal" }, host: null },
      version: 1,
    }),
  );
}

describe("visiting host settings", () => {
  afterEach(() => cleanup());

  it("keeps the host picked across Overview, Providers, and Variables and writes the selected host's variable", async () => {
    const shell = mountShell(undefined);
    preparePersonalHosts();
    shell.harness.cloudResponses.set(`GET ${ITEMS_PATH}`, () =>
      jsonEnvironmentAnswer({
        items: [
          configurationItem({
            kind: "variable",
            key: "VISIT_TEST",
            os: "any",
            value: { value: "before" },
            revision: 1,
          }),
        ],
      }),
    );
    const writePath = `/api/v3/environments/${PERSONAL_ENV}/host-overrides/${AWAY_HOST_ID}/variable`;
    shell.harness.cloudResponses.set(`PUT ${writePath}`, () =>
      jsonEnvironmentAnswer({ items: [] }),
    );
    render(shell.tree());

    await findSettingsElement(`hosts-list-row-${WINDOW_HOST_ID}`);
    fireEvent.click(screen.getByTestId(`hosts-list-row-${WINDOW_HOST_ID}`));
    await findSettingsElement("host-settings-source");
    fireEvent.click(await findSettingsElement("host-settings-link-providers"));
    await findSettingsElement("settings-scope-host");

    const hostPicker = screen.getByTestId("settings-scope-host");
    await userEvent.click(hostPicker);
    fireEvent.click(await screen.findByRole("menuitem", { name: /D name/ }));
    await waitFor(() => expect(hostPicker.textContent).toContain("D name"));

    fireEvent.click(await findSettingsElement("settings-sidebar-item-host"));
    expect(
      (
        await findSettingsElement(`hosts-list-row-${OTHER_HOST_ID}`)
      ).getAttribute("aria-current"),
    ).toBe("true");
    const cRow = await findSettingsElement(`hosts-list-row-${AWAY_HOST_ID}`);
    fireEvent.click(cRow);
    expect(
      screen
        .getByTestId(`hosts-list-row-${AWAY_HOST_ID}`)
        .getAttribute("aria-current"),
    ).toBe("true");
    fireEvent.click(await findSettingsElement("settings-sidebar-item-shell"));
    await findSettingsElement("host-variables-tab");
    expect(screen.getByTestId("settings-scope-host").textContent).toContain(
      AWAY_HOST_NAME,
    );

    fireEvent.change(await screen.findByLabelText(/Value for VISIT_TEST/), {
      target: { value: "after" },
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Save for / }));
    await waitFor(() =>
      expect(
        shell.harness.cloudRequests
          .filter((request) => request.method === "PUT")
          .map((request) => new URL(request.url).pathname),
      ).toEqual([writePath]),
    );
  });

  it("promotes a picked Overview into SettingsSurface and reopens Variables without inheriting a host", async () => {
    const shell = mountShell(undefined);
    preparePersonalHosts();
    render(shell.tree());
    await findSettingsElement(`hosts-list-row-${WINDOW_HOST_ID}`);
    fireEvent.click(screen.getByTestId(`hosts-list-row-${WINDOW_HOST_ID}`));
    await findSettingsElement("host-settings-source");

    fireEvent.click(await findSettingsElement("host-settings-link-variables"));
    await findSettingsElement("host-variables-tab");
    fireEvent.click(await findSettingsElement("settings-sidebar-item-host"));
    await findSettingsElement("host-settings-source");
    act(() => settingsOverlayModule.promotion?.prepare());
    cleanup();
    render(shell.tabTree());
    await findSettingsElement("host-settings-source");
    await act(() => Promise.resolve(cleanup()));
    render(shell.tree());
    fireEvent.click(await findSettingsElement("settings-sidebar-item-shell"));
    expect(
      (await screen.findByRole("button", { name: "Environment" })).getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
    expect(screen.queryByTestId("host-variables-tab")).toBeNull();
  });

  it("keeps a legacy Team Variables link unavailable when the team is lost", async () => {
    const shell = mountShell(undefined);
    preparePersonalHosts();
    shell.harness.auth.listEnvironmentInvitations = () =>
      Promise.resolve({
        invitations: [],
      });
    machine.place = { kind: "team", environmentId: TEAM_ID, label: "Team T" };
    members.set(PERSONAL_ENV, [OTHER_HOST_ID]);
    members.set(TEAM_ID, [WINDOW_HOST_ID]);
    render(shell.tree());
    await findSettingsElement(`hosts-list-row-${OTHER_HOST_ID}`);
    act(() =>
      getSystemTabModalApi()?.openSettings({
        section: "host",
        tab: "variables",
        hostId: WINDOW_HOST_ID,
        draft: null,
        resetToGeneral: false,
      }),
    );
    await findSettingsElement("host-variables-tab");
    expect(useSettingsEnvironmentPickStore.getState().pick).toMatchObject({
      kind: "team",
      environmentId: TEAM_ID,
    });

    members.delete(TEAM_ID);
    await act(async () => {
      await shell.harness.queryClient.refetchQueries({
        predicate: (query) => query.queryKey.includes("environment.list"),
      });
    });
    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().pick).toMatchObject({
        kind: "personal",
      }),
    );
    expect(await screen.findByText(/This host isn’t available/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a variable" })).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Environment" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("offers retry and opens Variables for the linked host after the account directory recovers", async () => {
    const shell = mountShell(undefined);
    preparePersonalHosts();
    const view = render(shell.tree());
    await findSettingsElement("host-settings-source");
    const directory = world.options;
    if (directory === null) throw new Error("Host directory did not load");
    world.options = {
      ...directory,
      hosts: [],
      listsFailed: true,
      retryLists: () => {
        world.options = directory;
        view.rerender(shell.tree());
      },
    };
    act(() =>
      getSystemTabModalApi()?.openSettings({
        section: "host",
        tab: "variables",
        hostId: WINDOW_HOST_ID,
        draft: null,
        resetToGeneral: false,
      }),
    );
    expect(await screen.findByText("Can't reach")).toBeTruthy();
    expect(screen.queryByTestId("host-variables-tab")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await findSettingsElement("host-variables-tab");
    expect(screen.queryByText("Can't reach")).toBeNull();
  });
});
