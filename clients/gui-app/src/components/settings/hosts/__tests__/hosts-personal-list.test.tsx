import {
  findSettingsElement,
  machine,
  members,
  mountShell,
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
} from "@testing-library/react";

import { describe, expect, it } from "vitest";
import {
  OTHER_HOST_ID,
  PERSONAL_ENV,
  recordNameOf,
  shownHostName,
  TEAM_ID,
  WINDOW_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { browserTabId } from "@/lib/browser-tab-identity";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { armSettingsOpenIntent } from "@/stores/tabs/settings-open-intent-store";

describe("Settings after the window's computer moved out of a team", () => {
  it("keeps the failed Personal host-list error and Retry visible instead of auto-selecting Still local, then returns D on Retry", async () => {
    machine.place = { kind: "local" };
    let failing = true;
    machine.failPersonalHostList = () => failing;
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
          host: null,
        },
        version: 1,
      }),
    );
    render(tree());

    await findSettingsElement("host-scope-lists-failed");
    const retry = await findSettingsElement("host-scope-retry-lists");
    const macRow = await findSettingsElement(
      `hosts-list-row-${WINDOW_HOST_ID}`,
    );
    expect(macRow.hasAttribute("aria-current")).toBe(false);
    expect(screen.queryByTestId("host-open-own-settings")).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });

    failing = false;
    fireEvent.click(retry);
    await waitFor(() =>
      expect(screen.queryByTestId("host-scope-lists-failed")).toBeNull(),
    );
    await waitFor(() =>
      expect(
        screen
          .queryByTestId(`hosts-list-row-${OTHER_HOST_ID}`)
          ?.getAttribute("aria-current"),
      ).toBe("true"),
    );
    expect(shownHostName()).toBe("D name");
    expect(
      screen
        .getByTestId(`hosts-list-row-${WINDOW_HOST_ID}`)
        .hasAttribute("aria-current"),
    ).toBe(false);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
  });

  it("still allows explicitly selecting a Still local computer while the Personal host-list read has failed", async () => {
    machine.place = { kind: "local" };
    machine.failPersonalHostList = () => true;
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
          host: null,
        },
        version: 1,
      }),
    );
    render(tree());

    await findSettingsElement("host-scope-lists-failed");
    const macRow = await findSettingsElement(
      `hosts-list-row-${WINDOW_HOST_ID}`,
    );
    fireEvent.click(macRow);
    await showsMac("explicit Still local choice during failed Personal list");
    expect(await findSettingsElement("host-open-own-settings")).not.toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
  });

  it("opens a requested host tab from the phone list and lets Back return to both computers", async () => {
    setPhoneLayoutOnly(true);
    machine.place = { kind: "personal" };
    renderSavedPersonal(SAVED_MAC, [WINDOW_HOST_ID, OTHER_HOST_ID], false);
    await findSettingsElement(`hosts-list-row-${WINDOW_HOST_ID}`);

    act(() => {
      armSettingsOpenIntent({
        section: "host",
        resetToGeneral: false,
        tab: "diagnostics",
        draft: null,
        hostId: null,
      });
    });
    const panel = await findSettingsElement(
      "host-overview-tab-panel-diagnostics",
    );
    expect(panel.getAttribute("data-state")).toBe("active");
    fireEvent.click(screen.getByTestId("hosts-mobile-back"));
    await findSettingsElement(`hosts-list-row-${WINDOW_HOST_ID}`);
    expect(screen.getByTestId(`hosts-list-row-${OTHER_HOST_ID}`)).toBeTruthy();
  });

  it("exposes Personal host-list Retry on the phone list with detail closed while keeping Still local selectable, then loads D on Retry", async () => {
    setPhoneLayoutOnly(true);
    machine.place = { kind: "local" };
    let failing = true;
    machine.failPersonalHostList = () => failing;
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
          host: null,
        },
        version: 1,
      }),
    );
    render(tree());

    expect(useHostsPageStore.getState().mobileDetailOpen).toBe(false);
    await findSettingsElement("host-scope-lists-failed");
    const retry = await findSettingsElement("host-scope-retry-lists");
    const macRow = await findSettingsElement(
      `hosts-list-row-${WINDOW_HOST_ID}`,
    );
    expect(macRow.hasAttribute("aria-current")).toBe(false);

    fireEvent.click(macRow);
    expect(useHostsPageStore.getState().mobileDetailOpen).toBe(true);
    await showsMac("explicit phone Still local choice during failed list");
    expect(await findSettingsElement("host-open-own-settings")).not.toBeNull();

    expect(useHostsPageStore.getState().reveal?.hostId).toBe(WINDOW_HOST_ID);
    fireEvent.click(await findSettingsElement("hosts-mobile-back"));
    expect(useHostsPageStore.getState().mobileDetailOpen).toBe(false);
    const retryOnList = await findSettingsElement("host-scope-retry-lists");
    expect(useHostsPageStore.getState().reveal).toBeNull();
    failing = false;
    fireEvent.click(retryOnList);
    expect(retry).not.toBeNull();
    await waitFor(() =>
      expect(screen.queryByTestId("host-scope-lists-failed")).toBeNull(),
    );
    const otherOnList = await findSettingsElement(
      `hosts-list-row-${OTHER_HOST_ID}`,
    );
    fireEvent.click(otherOnList);
    await waitFor(() => expect(shownHostName()).toBe("D name"));
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
  });

  it("keeps Forget visible for a vanished saved Personal host when Personal answers empty with one Still local Mac, while allowing explicit Still local click", async () => {
    machine.place = { kind: "local" };
    const { tree } = mountShell(undefined);
    members.set(TEAM_ID, []);
    members.set(PERSONAL_ENV, []);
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

    const vanished = await findSettingsElement("host-scope-vanished");
    expect(vanished.textContent).toContain("D name");
    await findSettingsElement("host-scope-forget-vanished");
    const macRow = await findSettingsElement(
      `hosts-list-row-${WINDOW_HOST_ID}`,
    );
    expect(macRow.hasAttribute("aria-current")).toBe(false);
    expect(screen.queryByTestId("host-open-own-settings")).toBeNull();

    fireEvent.click(macRow);
    await showsMac(
      "explicit Still local choice while saved Personal D vanished",
    );
    expect(await findSettingsElement("host-open-own-settings")).not.toBeNull();

    view.unmount();
    render(tree());
    const forget = await findSettingsElement("host-scope-forget-vanished");
    fireEvent.click(forget);
    await waitFor(() =>
      expect(screen.queryByTestId("host-scope-vanished")).toBeNull(),
    );
    await showsMac("Still local fallback after forgetting vanished Personal D");
    expect(await findSettingsElement("host-open-own-settings")).not.toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
  });
});
