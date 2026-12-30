import {
  MAC_NAME,
  expectNoDeadEnd,
  findSettingsElement,
  machine,
  members,
  mountShell,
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
  deferred,
  OTHER_HOST_ID,
  PERSONAL_ENV,
  recordNameOf,
  savedHost,
  setAccountComputers,
  shownHostName,
  TEAM_ID,
  watchPage,
  WINDOW_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import { followMovedComputer } from "@/components/settings/move/one-plan/follow-moved-computer";
import { browserTabId } from "@/lib/browser-tab-identity";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { armSettingsOpenIntent } from "@/stores/tabs/settings-open-intent-store";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";

const SAVED_MAC = { hostId: WINDOW_HOST_ID, name: MAC_NAME };
const SAVED_OTHER = { hostId: OTHER_HOST_ID, name: "D name" };

function renderSavedPersonal(
  saved: { readonly hostId: string; readonly name: string } | null,
  computers: readonly string[],
  holdStatus: boolean,
): () => Promise<void> {
  const { tree, refresh } = mountShell(undefined);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-me", username: "user-me" },
  });
  machine.restart = holdStatus ? deferred() : null;
  setAccountComputers({ awayListed: true, awayConnectivity: "connectable" });
  world.registry = world.registry.map((item) =>
    item.hostId === WINDOW_HOST_ID ? { ...item, displayName: MAC_NAME } : item,
  );
  members.set(TEAM_ID, []);
  members.set(PERSONAL_ENV, computers);
  window.localStorage.setItem(
    recordNameOf(browserTabId()),
    JSON.stringify({
      state: {
        pick: { kind: "personal" },
        host: saved === null ? null : { environment: "personal", ...saved },
      },
      version: 1,
    }),
  );
  render(tree());
  return refresh;
}

describe("Settings after the window's computer moved out of a team", () => {
  it("shows a Personal computer after moving the Mac to Local and returning via Variables & shells", async () => {
    machine.place = { kind: "personal" };
    const refresh = renderSavedPersonal(
      SAVED_MAC,
      [WINDOW_HOST_ID, OTHER_HOST_ID],
      false,
    );
    await showsMac("before the move");

    act(() => {
      followMovedComputer({
        commitGeneration: 2,
        act: useSettingsEnvironmentPickStore
          .getState()
          .startMove(WINDOW_HOST_ID),
        hostId: WINDOW_HOST_ID,
        hostName: MAC_NAME,
        destination: { kind: "local" },
        targetEnvironmentId: null,
      });
    });
    machine.place = { kind: "local" };
    members.set(PERSONAL_ENV, [OTHER_HOST_ID]);
    await refresh();

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: WINDOW_HOST_ID,
      hostName: MAC_NAME,
    });
    await showsMac("after the move to Local");
    fireEvent.click(await findSettingsElement("environment-picker-trigger"));
    fireEvent.click(await screen.findByRole("option", { name: /^Personal/u }));
    fireEvent.click(await findSettingsElement("settings-sidebar-item-shell"));
    await screen.findByRole("button", { name: "Environment" });
    fireEvent.click(await findSettingsElement("settings-sidebar-item-host"));

    await waitFor(() => expect(shownHostName()).toBe(SAVED_OTHER.name));
    const macRow = await findSettingsElement(
      `hosts-list-row-${WINDOW_HOST_ID}`,
    );
    expect(
      within(screen.getByTestId("hosts-list-pane"))
        .getByText("Still local")
        .compareDocumentPosition(macRow),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.queryByTestId("host-scope-forget-vanished")).toBeNull();
  });

  function refuseInitialStatusReads(): void {
    // Bound the outage so repeatedly mounting a live preview fails the Retry
    // assertion instead of exhausting the worker.
    let failures = 0;
    machine.failStatus = () => ++failures <= 2;
  }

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
    await findSettingsElement("host-identity-open-local-settings");
    expect(savedHost()).toMatchObject({ hostId: OTHER_HOST_ID });
  });

  it("previews a reachable Local computer without leaving Personal until Open", async () => {
    const acts = await searchForLocalMac();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
    expect(
      screen.queryByTestId("host-identity-open-local-settings"),
    ).toBeNull();
    fireEvent.click(
      await findSettingsElement(`hosts-list-row-${WINDOW_HOST_ID}`),
    );
    await showsMac("Still local preview");
    const open = await findSettingsElement("host-identity-open-local-settings");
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
    expect(
      screen.queryByTestId("host-identity-open-local-settings"),
    ).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
  });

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
    expect(
      screen.queryByTestId("host-identity-open-local-settings"),
    ).toBeNull();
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
    expect(
      await findSettingsElement("host-identity-open-local-settings"),
    ).not.toBeNull();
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
    expect(
      await findSettingsElement("host-identity-open-local-settings"),
    ).not.toBeNull();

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
    expect(
      screen.queryByTestId("host-identity-open-local-settings"),
    ).toBeNull();

    fireEvent.click(macRow);
    await showsMac(
      "explicit Still local choice while saved Personal D vanished",
    );
    expect(
      await findSettingsElement("host-identity-open-local-settings"),
    ).not.toBeNull();

    view.unmount();
    render(tree());
    const forget = await findSettingsElement("host-scope-forget-vanished");
    fireEvent.click(forget);
    await waitFor(() =>
      expect(screen.queryByTestId("host-scope-vanished")).toBeNull(),
    );
    await showsMac("Still local fallback after forgetting vanished Personal D");
    expect(
      await findSettingsElement("host-identity-open-local-settings"),
    ).not.toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
  });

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
    const open = await findSettingsElement("host-identity-open-local-settings");
    expect(open.textContent).toBe(`Open ${MAC_NAME}'s settings`);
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
    expect(
      screen.queryByTestId("host-identity-open-local-settings"),
    ).toBeNull();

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
    expect(
      screen.queryByTestId("host-identity-open-local-settings"),
    ).toBeNull();

    fireEvent.click(screen.getByTestId(`hosts-list-row-${WINDOW_HOST_ID}`));
    await findSettingsElement("host-identity-open-local-settings");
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

  it("keeps Personal cloud Variables usable when its host status read fails", async () => {
    machine.place = { kind: "personal" };
    machine.failStatus = () => true;
    renderSavedPersonal(SAVED_MAC, [WINDOW_HOST_ID, OTHER_HOST_ID], false);
    await findSettingsElement("host-overview-offline-retry");
    fireEvent.click(await findSettingsElement("host-settings-link-variables"));
    await findSettingsElement("settings-scope-host");
    const retry = await screen.findByRole("button", { name: "Try again" });
    await screen.findByRole("heading", { name: "Variables & shells" });
    expect(
      await screen.findByRole("button", { name: "Add a variable" }),
    ).toHaveProperty("disabled", false);
    expect(screen.getByText("Can't reach")).toBeTruthy();
    expect(retry).toHaveProperty("disabled", false);
    machine.failStatus = () => false;
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByText("Can't reach")).toBeNull());
  });

  it.each([WINDOW_HOST_ID, "removed-host"])(
    "opens a legacy Variables link on %s without exposing shared controls",
    async (hostId) => {
      machine.place = { kind: "personal" };
      renderSavedPersonal(SAVED_MAC, [WINDOW_HOST_ID, OTHER_HOST_ID], false);
      await showsMac("source");
      act(() =>
        getSystemTabModalApi()?.openSettings({
          section: "host",
          tab: "variables",
          hostId,
          draft: null,
          resetToGeneral: false,
        }),
      );
      if (hostId === "removed-host") {
        expect(
          await screen.findByText(/This host isn’t available/),
        ).toBeTruthy();
      } else {
        await findSettingsElement("host-variables-tab");
        expect(
          await screen.findByRole("button", { name: "Add a variable" }),
        ).toHaveProperty("disabled", false);
        expect(
          screen.getByRole("button", { name: new RegExp(MAC_NAME) }),
        ).toBeTruthy();
      }
    },
  );
  it.each(["local", "team"] as const)(
    "places a legacy link on a computer in %s before mounting Variables",
    async (kind) => {
      machine.place =
        kind === "team"
          ? { kind, environmentId: TEAM_ID, label: "Team T" }
          : { kind };
      renderSavedPersonal(SAVED_OTHER, [OTHER_HOST_ID], false);
      if (kind === "team") members.set(TEAM_ID, [WINDOW_HOST_ID]);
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
      await waitFor(() =>
        expect(useSettingsEnvironmentPickStore.getState().pick).toMatchObject(
          kind === "local"
            ? { kind, hostId: WINDOW_HOST_ID }
            : { kind, environmentId: TEAM_ID },
        ),
      );
      if (kind === "team") await findSettingsElement("host-variables-tab");
      else
        expect(
          await screen.findByRole("heading", { name: "Variables & shells" }),
        ).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Choose host" })).toBeNull();
    },
  );

  it.each([
    {
      name: "is removed before it reaches Personal",
      personalHosts: [OTHER_HOST_ID],
    },
    {
      name: "moves to Personal",
      personalHosts: [WINDOW_HOST_ID, OTHER_HOST_ID],
    },
  ])(
    "keeps a legacy Local Variables link host scoped when it $name",
    async ({ personalHosts }) => {
      machine.place = { kind: "local" };
      const refresh = renderSavedPersonal(SAVED_OTHER, [OTHER_HOST_ID], false);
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
      await screen.findByRole("heading", { name: "Variables & shells" });
      expect(useSettingsEnvironmentPickStore.getState().pick).toMatchObject({
        kind: "local",
        hostId: WINDOW_HOST_ID,
      });

      machine.place = { kind: "personal" };
      members.set(PERSONAL_ENV, personalHosts);
      await refresh();

      if (personalHosts.includes(WINDOW_HOST_ID)) {
        await findSettingsElement("host-variables-tab");
        expect(screen.getByTestId("settings-scope-host").textContent).toContain(
          MAC_NAME,
        );
        expect(
          await screen.findByRole("button", { name: "Add a variable" }),
        ).toHaveProperty("disabled", false);
        expect(
          screen
            .getByRole("button", { name: "Environment" })
            .getAttribute("aria-pressed"),
        ).toBe("false");
      } else {
        expect(
          await screen.findByText(/This host isn’t available/),
        ).toBeTruthy();
        expect(screen.queryByTestId("host-variables-tab")).toBeNull();
        expect(
          screen
            .getByRole("button", { name: "Environment" })
            .getAttribute("aria-pressed"),
        ).toBe("false");
      }
    },
  );

  it("keeps the picked host across Providers, Variables, Overview and back", async () => {
    machine.place = { kind: "personal" };
    renderSavedPersonal(SAVED_MAC, [WINDOW_HOST_ID, OTHER_HOST_ID], false);
    await showsMac("source");
    fireEvent.click(await findSettingsElement("host-settings-link-providers"));
    await findSettingsElement("settings-scope-host");
    act(() => useSettingsSectionStore.getState().setSection("shell"));
    await findSettingsElement("host-variables-tab");
    expect(screen.getByTestId("settings-scope-host").textContent).toContain(
      MAC_NAME,
    );
    act(() => useSettingsSectionStore.getState().setSection("host"));
    await showsMac("return");
    act(() => useSettingsSectionStore.getState().setSection("providers"));
    await findSettingsElement("settings-scope-host");
    expect(
      screen.getByRole("button", { name: new RegExp(MAC_NAME) }),
    ).toBeTruthy();
  });

  it("opens the unreachable Mac from its Personal row while another computer is saved, keeps the row through Retry, then restores it", async () => {
    machine.place = { kind: "personal" };
    refuseInitialStatusReads();
    renderSavedPersonal(SAVED_OTHER, [WINDOW_HOST_ID, OTHER_HOST_ID], false);
    const mac = await findSettingsElement(`hosts-list-row-${WINDOW_HOST_ID}`);
    await waitFor(() => expect(mac.textContent).toContain("Can't reach"));
    fireEvent.click(mac);
    const retry = await findSettingsElement("host-overview-offline-retry");
    expect(shownHostName()).toBe(MAC_NAME);
    expect(savedHost()).toMatchObject({ hostId: WINDOW_HOST_ID });
    machine.failStatus = () => false;
    const held = deferred();
    machine.restart = held;
    fireEvent.click(retry);
    // The page has rendered the retry in flight: Try again is busy or gone.
    await waitFor(() =>
      expect(
        retry.isConnected && retry.getAttribute("aria-busy") !== "true",
      ).toBe(false),
    );
    expect(
      screen
        .getByTestId(`hosts-list-row-${WINDOW_HOST_ID}`)
        .compareDocumentPosition(
          within(screen.getByTestId("hosts-list-pane")).getByText(
            "Still local",
          ),
        ),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await act(async () => {
      held.resolve();
      await held.promise;
    });
    await showsMac("restored after retrying from its unreachable row");
    await findSettingsElement("host-settings-source");
    expectNoDeadEnd();
  });

  it("keeps a pending open of another computer when the unreachable Mac is chosen", async () => {
    machine.place = { kind: "personal" };
    refuseInitialStatusReads();
    renderSavedPersonal(SAVED_OTHER, [WINDOW_HOST_ID, OTHER_HOST_ID], false);
    const mac = await findSettingsElement(`hosts-list-row-${WINDOW_HOST_ID}`);
    await waitFor(() => expect(mac.textContent).toContain("Can't reach"));
    // D has no status client here, so its named open stays pending.
    act(() => {
      useSettingsHostScopeStore.getState().requestHost(OTHER_HOST_ID);
    });
    fireEvent.click(
      await findSettingsElement(`hosts-list-row-${WINDOW_HOST_ID}`),
    );
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
      OTHER_HOST_ID,
    );
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment.personal?.hostId,
    ).toBe(OTHER_HOST_ID);
    expect(savedHost()).toMatchObject({ hostId: OTHER_HOST_ID });
  });

  it("shows a one-computer account its unreachable Mac with Try again, then restores it", async () => {
    machine.place = { kind: "personal" };
    refuseInitialStatusReads();
    renderSavedPersonal(null, [WINDOW_HOST_ID], false);
    const retry = await findSettingsElement("host-overview-offline-retry");
    expect(shownHostName()).toBe(MAC_NAME);
    machine.failStatus = () => false;
    fireEvent.click(retry);
    await showsMac("restored on a one-computer account");
    await findSettingsElement("host-settings-source");
    expectNoDeadEnd();
  });

  it("moves the unreachable Mac to Still local once Personal's list drops it", async () => {
    machine.place = { kind: "personal" };
    machine.failStatus = () => true;
    const refresh = renderSavedPersonal(
      SAVED_OTHER,
      [WINDOW_HOST_ID, OTHER_HOST_ID],
      false,
    );
    const listed = await findSettingsElement(
      `hosts-list-row-${WINDOW_HOST_ID}`,
    );
    await waitFor(() => expect(listed.textContent).toContain("Can't reach"));
    expect(
      listed.compareDocumentPosition(
        within(screen.getByTestId("hosts-list-pane")).getByText("Still local"),
      ),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    members.set(PERSONAL_ENV, [OTHER_HOST_ID]);
    await refresh();
    await waitFor(() =>
      expect(
        within(screen.getByTestId("hosts-list-pane"))
          .getByText("Still local")
          .compareDocumentPosition(
            screen.getByTestId(`hosts-list-row-${WINDOW_HOST_ID}`),
          ),
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING),
    );
    expect(savedHost()).toMatchObject({ hostId: OTHER_HOST_ID });
  });

  it("offers Forget after the host being edited disappears from Personal", async () => {
    machine.place = { kind: "personal" };
    const refresh = renderSavedPersonal(
      SAVED_OTHER,
      [WINDOW_HOST_ID, OTHER_HOST_ID],
      false,
    );
    await findSettingsElement(`hosts-list-row-${OTHER_HOST_ID}`);
    fireEvent.click(await findSettingsElement("host-settings-link-variables"));
    await findSettingsElement("host-variables-tab");
    expect(screen.getByTestId("settings-scope-host").textContent).toContain(
      SAVED_OTHER.name,
    );

    members.set(PERSONAL_ENV, [WINDOW_HOST_ID]);
    await refresh();

    fireEvent.click(await findSettingsElement("settings-sidebar-item-host"));
    const vanished = await findSettingsElement("host-scope-vanished");
    expect(vanished.textContent).toContain(SAVED_OTHER.name);
    await findSettingsElement("host-scope-forget-vanished");
    expect(screen.queryByTestId("host-variables-tab")).toBeNull();
    fireEvent.click(screen.getByTestId("host-scope-forget-vanished"));
    await waitFor(() =>
      expect(screen.queryByTestId("host-scope-vanished")).toBeNull(),
    );
    fireEvent.click(await findSettingsElement("settings-sidebar-item-shell"));
    expect(
      (await screen.findByRole("button", { name: "Environment" })).getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
  });

  it("offers Forget when Personal no longer lists the saved Mac even before status returns", async () => {
    renderSavedPersonal(SAVED_MAC, [OTHER_HOST_ID], true);
    const notice = await findSettingsElement("host-scope-vanished");
    expect(notice.textContent).toContain(MAC_NAME);
    fireEvent.click(screen.getByTestId("host-scope-forget-vanished"));
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment.personal?.hostId,
    ).not.toBe(WINDOW_HOST_ID);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
    expectNoDeadEnd();
  });
});
