import {
  MAC_NAME,
  expectNoDeadEnd,
  findSettingsElement,
  machine,
  members,
  refuseInitialStatusReads,
  renderSavedPersonal,
  SAVED_MAC,
  SAVED_OTHER,
  showsMac,
} from "./hosts-moved-computer-fixture";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

import { describe, expect, it } from "vitest";
import {
  deferred,
  OTHER_HOST_ID,
  PERSONAL_ENV,
  savedHost,
  shownHostName,
  WINDOW_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

describe("Settings after the window's computer moved out of a team", () => {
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
