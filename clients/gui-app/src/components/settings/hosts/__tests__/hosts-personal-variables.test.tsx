import {
  MAC_NAME,
  findSettingsElement,
  machine,
  members,
  renderSavedPersonal,
  SAVED_MAC,
  SAVED_OTHER,
  showsMac,
} from "./hosts-moved-computer-fixture";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";

import { describe, expect, it } from "vitest";
import {
  OTHER_HOST_ID,
  PERSONAL_ENV,
  TEAM_ID,
  WINDOW_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";

describe("Settings after the window's computer moved out of a team", () => {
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
});
