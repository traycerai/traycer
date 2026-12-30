import {
  MAC_NAME,
  findSettingsElement,
  machine,
  members,
  mountShell,
  renderSavedPersonal,
  savePersonalChoice,
  SAVED_MAC,
  SAVED_OTHER,
  showsMac,
} from "./hosts-moved-computer-fixture";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { environmentStatusQueryOptions } from "@/hooks/environment/use-registered-host-environment-statuses";
import { followMovedComputer } from "@/components/settings/move/one-plan/follow-moved-computer";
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
  OTHER_HOST_ID,
  PERSONAL_ENV,
  savedHost,
  shownHostName,
  TEAM_ID,
  WINDOW_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

describe("Personal while its saved computer is elsewhere", () => {
  function expectSavedMac(): void {
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment.personal,
    ).toEqual(SAVED_MAC);
    expect(savedHost()).toEqual({ environment: "personal", ...SAVED_MAC });
  }

  async function showsPersonalDefault(): Promise<void> {
    await waitFor(() => expect(shownHostName()).toBe(SAVED_OTHER.name));
    expect(screen.queryByTestId("host-scope-forget-vanished")).toBeNull();
    expectSavedMac();
  }

  it("shows D on Personal after the saved Mac moves Local, without deleting that saved choice", async () => {
    machine.place = { kind: "personal" };
    const refresh = renderSavedPersonal(
      SAVED_MAC,
      [WINDOW_HOST_ID, OTHER_HOST_ID],
      false,
    );
    await showsMac("before the move");

    act(() =>
      followMovedComputer({
        commitGeneration: 2,
        act: useSettingsEnvironmentPickStore
          .getState()
          .startMove(WINDOW_HOST_ID),
        hostId: WINDOW_HOST_ID,
        hostName: MAC_NAME,
        destination: { kind: "local" },
        targetEnvironmentId: null,
      }),
    );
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
    await screen.findByRole("heading", { name: "Variables & shells" });
    await screen.findByRole("button", { name: "Environment" });
    fireEvent.click(await findSettingsElement("settings-sidebar-item-host"));

    await showsPersonalDefault();
    const macRow = await findSettingsElement(
      `hosts-list-row-${WINDOW_HOST_ID}`,
    );
    expect(
      within(screen.getByTestId("hosts-list-pane"))
        .getByText("Still local")
        .compareDocumentPosition(macRow),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("keeps the saved Personal Mac while it is on a Team and restores it when it returns", async () => {
    machine.place = { kind: "team", environmentId: TEAM_ID, label: "Team T" };
    const refresh = renderSavedPersonal(SAVED_MAC, [OTHER_HOST_ID], false);
    await findSettingsElement(`hosts-list-row-${OTHER_HOST_ID}`);
    await showsPersonalDefault();

    machine.place = { kind: "personal" };
    members.set(PERSONAL_ENV, [WINDOW_HOST_ID, OTHER_HOST_ID]);
    await refresh();

    await showsMac("back in Personal");
    expectSavedMac();
  });

  it("shows the only Personal computer's Retry without saving it until selected", async () => {
    machine.place = { kind: "personal" };
    machine.failStatus = () => true;
    const { tree, harness } = mountShell(undefined);
    savePersonalChoice(SAVED_OTHER, [WINDOW_HOST_ID], false);
    harness.queryClient.setQueryData(
      environmentStatusQueryOptions(null, OTHER_HOST_ID, false).queryKey,
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Team T" },
      }),
    );
    render(tree());
    await findSettingsElement("host-overview-offline-retry");
    expect(shownHostName()).toBe(MAC_NAME);
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment.personal,
    ).toEqual(SAVED_OTHER);
    expect(savedHost()).toEqual({ environment: "personal", ...SAVED_OTHER });

    fireEvent.click(
      await findSettingsElement(`hosts-list-row-${WINDOW_HOST_ID}`),
    );
    await waitFor(expectSavedMac);
  });
});
