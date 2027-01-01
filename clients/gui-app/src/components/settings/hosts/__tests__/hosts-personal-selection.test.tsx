import {
  MAC_NAME,
  expectNoDeadEnd,
  findSettingsElement,
  finishRestart,
  machine,
  members,
  mountShell,
  refuseInitialStatusReads,
  renderSavedPersonal,
  SAVED_MAC,
  showsMac,
} from "./hosts-moved-computer-fixture";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

import { describe, expect, it } from "vitest";
import {
  AWAY_HOST_ID,
  OTHER_HOST_ID,
  PERSONAL_ENV,
  recordNameOf,
  savedHost,
  shownHostName,
  TEAM_ID,
  watchPage,
  WINDOW_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import { browserTabId } from "@/lib/browser-tab-identity";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

describe("Settings after the window's computer moved out of a team", () => {
  it("selects a Still local computer under Personal › Hosts without leaving Personal until Open, and reopens Personal without bouncing back", async () => {
    machine.place = { kind: "local" };
    const { tree } = mountShell(undefined);
    members.set(TEAM_ID, []);
    members.set(PERSONAL_ENV, [OTHER_HOST_ID]);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "user-me" },
    });
    window.localStorage.setItem(
      recordNameOf(browserTabId()),
      JSON.stringify({
        state: {
          pick: { kind: "personal" },
          host: {
            environment: "personal",
            hostId: OTHER_HOST_ID,
            name: "D name",
          },
        },
        version: 1,
      }),
    );
    const view = render(tree());
    const otherRow = await findSettingsElement(
      `hosts-list-row-${OTHER_HOST_ID}`,
    );
    const macRow = await findSettingsElement(
      `hosts-list-row-${WINDOW_HOST_ID}`,
    );
    await waitFor(() =>
      expect(otherRow.getAttribute("aria-current")).toBe("true"),
    );
    expect(macRow.hasAttribute("aria-current")).toBe(false);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });

    const acts = useSettingsEnvironmentPickStore.getState().acts;
    fireEvent.click(macRow);
    await showsMac("Still local selected in Personal › Hosts");
    expect(
      screen
        .getByTestId(`hosts-list-row-${WINDOW_HOST_ID}`)
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
    expect(useSettingsEnvironmentPickStore.getState().acts).toBe(acts);
    expect(savedHost()).toMatchObject({ hostId: OTHER_HOST_ID });
    expect(
      within(screen.getByTestId("host-identity-name-row")).getByText("Local"),
    ).not.toBeNull();
    const open = await findSettingsElement("host-open-own-settings");
    expect(open.textContent).toBe("Open this host’s settings");
    expect(
      await findSettingsElement("host-environment-move-personal"),
    ).not.toBeNull();
    expect(screen.queryByTestId("host-overview-tab-providers")).toBeNull();
    expect(screen.queryByTestId("host-overview-tab-variables")).toBeNull();

    fireEvent.click(open);
    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "local",
        hostId: WINDOW_HOST_ID,
        hostName: MAC_NAME,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("hosts-list-pane")).toBeNull(),
    );
    expect(screen.queryByTestId("host-open-own-settings")).toBeNull();

    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick({ kind: "personal" });
    });
    await findSettingsElement("hosts-list-pane");
    await waitFor(() =>
      expect(
        screen
          .queryByTestId(`hosts-list-row-${OTHER_HOST_ID}`)
          ?.getAttribute("aria-current"),
      ).toBe("true"),
    );
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
    expect(
      screen
        .getByTestId(`hosts-list-row-${WINDOW_HOST_ID}`)
        .hasAttribute("aria-current"),
    ).toBe(false);
    expect(screen.queryByTestId("host-open-own-settings")).toBeNull();

    fireEvent.click(screen.getByTestId(`hosts-list-row-${WINDOW_HOST_ID}`));
    await findSettingsElement("host-open-own-settings");
    view.unmount();
    render(tree());
    await findSettingsElement("hosts-list-pane");
    await waitFor(() =>
      expect(
        screen
          .queryByTestId(`hosts-list-row-${OTHER_HOST_ID}`)
          ?.getAttribute("aria-current"),
      ).toBe("true"),
    );
    expect(
      screen
        .getByTestId(`hosts-list-row-${WINDOW_HOST_ID}`)
        .hasAttribute("aria-current"),
    ).toBe(false);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
  });

  it("keeps a duplicate identity in a direct Local Overview without a list", async () => {
    machine.place = { kind: "local" };
    const { tree } = mountShell(undefined);
    members.set(TEAM_ID, []);
    world.registry = world.registry.map((item) => ({
      ...item,
      displayName: MAC_NAME,
    }));
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "user-me" },
    });
    window.localStorage.setItem(
      recordNameOf(browserTabId()),
      JSON.stringify({
        state: {
          pick: { kind: "local", hostId: WINDOW_HOST_ID, hostName: MAC_NAME },
          host: null,
        },
        version: 1,
      }),
    );
    render(tree());
    await showsMac("direct Local");
    expect(screen.queryByTestId("hosts-list-pane")).toBeNull();
    expect(
      screen.getByTestId("host-identity-short-id").textContent,
    ).toHaveLength(4);
    expect(screen.getByText("2 hosts share this name")).toBeTruthy();
  });

  it("does not call Personal empty while this computer’s first status is pending", async () => {
    machine.place = { kind: "personal" };
    renderSavedPersonal(null, [], true);

    const subtitle = await screen.findByText(/^in Personal/);
    expect(subtitle.textContent).not.toContain("no hosts yet");

    await finishRestart();
    await showsMac("after this computer answers");
  });

  it("keeps the other Personal computers selectable while the saved Mac is unread", async () => {
    machine.place = { kind: "personal" };
    renderSavedPersonal(
      SAVED_MAC,
      [WINDOW_HOST_ID, OTHER_HOST_ID, AWAY_HOST_ID],
      true,
    );
    const other = await findSettingsElement(`hosts-list-row-${OTHER_HOST_ID}`);
    const chosen = await findSettingsElement(`hosts-list-row-${AWAY_HOST_ID}`);
    expect(screen.queryByTestId(`hosts-list-row-${WINDOW_HOST_ID}`)).toBeNull();
    expect(other.hasAttribute("aria-current")).toBe(false);
    expect(chosen.hasAttribute("aria-current")).toBe(false);
    expect(savedHost()).toMatchObject({ hostId: WINDOW_HOST_ID });
    fireEvent.click(chosen);
    await waitFor(() =>
      expect(
        screen
          .queryByTestId(`hosts-list-row-${AWAY_HOST_ID}`)
          ?.getAttribute("aria-current"),
      ).toBe("true"),
    );
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment.personal?.hostId,
    ).toBe(AWAY_HOST_ID);
    expect(savedHost()).toMatchObject({ hostId: AWAY_HOST_ID });
    await act(async () => {
      machine.restart?.resolve();
      await machine.restart?.promise;
    });
    const mac = await findSettingsElement(`hosts-list-row-${WINDOW_HOST_ID}`);
    expect(mac.hasAttribute("aria-current")).toBe(false);
    expect(
      screen
        .getByTestId(`hosts-list-row-${AWAY_HOST_ID}`)
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(savedHost()).toMatchObject({ hostId: AWAY_HOST_ID });
    expectNoDeadEnd();
  });

  it("keeps the saved Personal Mac and offers Retry when its first status read fails, then restores it", async () => {
    machine.place = { kind: "personal" };
    refuseInitialStatusReads();
    const frames = watchPage();
    renderSavedPersonal(SAVED_MAC, [WINDOW_HOST_ID, OTHER_HOST_ID], false);
    const retry = await findSettingsElement("host-overview-offline-retry");
    const macRow = screen.getByTestId(`hosts-list-row-${WINDOW_HOST_ID}`);
    expect(macRow.textContent).toContain("Can't reach");
    expect(
      macRow.compareDocumentPosition(
        within(screen.getByTestId("hosts-list-pane")).getByText("Still local"),
      ),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(shownHostName()).toBe(MAC_NAME);
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment.personal?.hostId,
    ).toBe(WINDOW_HOST_ID);
    expect(savedHost()).toMatchObject({ hostId: WINDOW_HOST_ID });
    expectNoDeadEnd();
    machine.failStatus = () => false;
    fireEvent.click(retry);
    await waitFor(() =>
      expect(screen.queryByTestId("host-overview-offline-retry")).toBeNull(),
    );
    await showsMac("restored after retrying the failed first status");
    await findSettingsElement("host-settings-source");
    expect(frames.notices()).toEqual([]);
    expect(frames.beforeDrop().mentionsOfOther).toEqual([]);
    expect(frames.beforeDrop().openRowsNamingOther).toEqual([]);
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment.personal?.hostId,
    ).toBe(WINDOW_HOST_ID);
    expect(savedHost()).toMatchObject({ hostId: WINDOW_HOST_ID });
    expectNoDeadEnd();
  });
});
