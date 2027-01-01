import {
  MAC_NAME,
  findSettingsElement,
  machine,
  members,
  mountShell,
  refuseInitialStatusReads,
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
  savedHost,
  shownHostName,
  TEAM_ID,
  WINDOW_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { browserTabId } from "@/lib/browser-tab-identity";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

describe("Settings after the window's computer moved out of a team", () => {
  async function renderPersonalWithLocalMac(): Promise<void> {
    machine.place = { kind: "local" };
    const { tree } = mountShell(undefined);
    members.set(TEAM_ID, []);
    members.set(PERSONAL_ENV, [
      OTHER_HOST_ID,
      ...Array.from({ length: 8 }, (_, index) => `extra-${index}`),
    ]);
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
    render(tree());
    await findSettingsElement(`hosts-list-row-${WINDOW_HOST_ID}`);
  }

  async function searchForLocalMac(): Promise<number> {
    await renderPersonalWithLocalMac();
    const search = await findSettingsElement("hosts-search-input");
    const acts = useSettingsEnvironmentPickStore.getState().acts;
    fireEvent.change(search, { target: { value: MAC_NAME } });
    return acts;
  }

  it("keeps an explicit open pending when the requested computer only has an account row", async () => {
    refuseInitialStatusReads();
    await renderPersonalWithLocalMac();
    await findSettingsElement(`hosts-list-row-${OTHER_HOST_ID}`);
    act(() => {
      useSettingsHostScopeStore.getState().requestHost(WINDOW_HOST_ID);
    });
    await findSettingsElement("host-overview-offline-retry");
    expect(shownHostName()).toBe(MAC_NAME);
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
      WINDOW_HOST_ID,
    );
  });

  it("keeps a failed Local preview offline until Retry without replacing the saved Personal computer", async () => {
    refuseInitialStatusReads();
    await searchForLocalMac();
    expect(screen.queryByTestId("host-overview-offline-retry")).toBeNull();
    fireEvent.click(
      await findSettingsElement(`hosts-list-row-${WINDOW_HOST_ID}`),
    );
    const retry = await findSettingsElement("host-overview-offline-retry");
    expect(shownHostName()).toBe(MAC_NAME);
    expect(savedHost()).toMatchObject({ hostId: OTHER_HOST_ID });
    machine.failStatus = () => false;
    fireEvent.click(retry);
    await findSettingsElement("host-open-own-settings");
    expect(savedHost()).toMatchObject({ hostId: OTHER_HOST_ID });
  });

  it("previews a reachable Local computer without leaving Personal until Open", async () => {
    const acts = await searchForLocalMac();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
    expect(screen.queryByTestId("host-open-own-settings")).toBeNull();
    fireEvent.click(
      await findSettingsElement(`hosts-list-row-${WINDOW_HOST_ID}`),
    );
    await showsMac("Still local preview");
    const open = await findSettingsElement("host-open-own-settings");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
    expect(useSettingsEnvironmentPickStore.getState().acts).toBe(acts);
    expect(savedHost()).toMatchObject({ hostId: OTHER_HOST_ID });
    fireEvent.click(open);
    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().pick).toMatchObject({
        kind: "local",
        hostId: WINDOW_HOST_ID,
      }),
    );

    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick({ kind: "personal" });
    });
    const reopenedSearch =
      await findSettingsElement<HTMLInputElement>("hosts-search-input");
    expect(reopenedSearch.value).toBe("");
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
    expect(screen.queryByTestId("host-open-own-settings")).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
  });
});
