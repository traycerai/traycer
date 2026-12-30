import {
  mountShell,
  findSettingsElement,
  preparePersonalHosts,
} from "./hosts-moved-computer-fixture";
import { afterEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import {
  WINDOW_HOST_ID,
  OTHER_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

async function openVisit(host: boolean): Promise<void> {
  const shell = mountShell(undefined);
  preparePersonalHosts();
  render(shell.tree());
  await findSettingsElement("host-settings-source");
  if (host)
    act(() =>
      useSettingsHostScopeStore
        .getState()
        .editHost("personal", { hostId: OTHER_HOST_ID, name: "D name" }),
    );
}

afterEach(() => {
  cleanup();
  useProvidersFocusStore.getState().clearFocusHarnessId();
  useProvidersFocusStore.getState().clearFocusTab();
});

describe("provider settings links keep their host target", () => {
  describe.each([false, true])("with prior host mode %s", (host) => {
    it.each(["ready", "missing", "failed"])(
      "keeps Set up CLI on the requested computer when %s",
      async (state) => {
        await openVisit(host);
        if (state === "failed") {
          const directory = world.options;
          if (directory === null)
            throw new Error("Host directory did not load");
          world.options = { ...directory, hosts: [], listsFailed: true };
        }
        act(() => {
          const focus = useProvidersFocusStore.getState();
          focus.setFocusHarnessId("codex");
          focus.setFocusTab("general");
          getSystemTabModalApi()?.openSettings({
            section: "providers",
            hostId: state === "missing" ? "missing-host" : WINDOW_HOST_ID,
            tab: null,
            draft: null,
            resetToGeneral: false,
          });
        });
        if (state === "ready") {
          await findSettingsElement("host-providers-tab");
          expect(
            screen.getByTestId("settings-scope-host").textContent,
          ).not.toContain("D name");
          expect(
            await screen.findByRole("tab", {
              name: "CLI & Args",
              selected: true,
            }),
          ).toBeTruthy();
        } else {
          if (state === "failed")
            await screen.findByRole("button", { name: "Try again" });
          else await screen.findByText(/This host isn’t available/);
          expect(screen.queryByTestId("host-providers-tab")).toBeNull();
          expect(
            screen.queryByRole("button", { name: "Environment" }),
          ).toBeNull();
        }
      },
    );
  });

  it.each([
    { name: "Manage variables", focusTab: "env", tab: "Env" },
    { name: "Permissions", focusTab: "permissions", tab: "Permissions" },
  ])("opens chat $name on the selected host", async ({ focusTab, tab }) => {
    await openVisit(true);
    act(() => {
      const focus = useProvidersFocusStore.getState();
      focus.setFocusHarnessId("claude");
      focus.setFocusTab(focusTab);
      getSystemTabModalApi()?.openSettings({
        section: "providers",
        hostId: null,
        tab: null,
        draft: null,
        resetToGeneral: false,
      });
    });
    await findSettingsElement("host-providers-tab");
    await screen.findByRole("tab", { name: tab, selected: true });
    expect(screen.getByTestId("settings-scope-host").textContent).toContain(
      "D name",
    );
    await waitFor(() =>
      expect(useProvidersFocusStore.getState().focusHarnessId).toBeNull(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Environment" }));
    expect(useProvidersFocusStore.getState().focusTab).toBeNull();
  });
});
