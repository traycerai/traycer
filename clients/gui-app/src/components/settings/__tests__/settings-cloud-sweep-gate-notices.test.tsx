import { vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { hostOptionsFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  answerHostList,
  expectedSurfaces,
  listNoPersonalEnvironment,
  refusalReport,
  registerSweepHarness,
  settle,
  sweepTree,
  visibleSurfaces,
} from "./settings-cloud-sweep-support";

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (original) => {
    const actual =
      await original<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    const { recordingRouting } = await import("./settings-cloud-sweep-record");
    return { ...actual, ...recordingRouting(actual) };
  },
);
// The account lists no computer at all.
vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () => hostOptionsFixture({ hosts: [] }),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (original) => ({
  ...(await original<typeof import("@/hooks/chats/use-cloud-chat-queries")>()),
  useCloudChatViewerId: () => "user-me",
}));

const GATED_SECTIONS: readonly SettingsSectionId[] = [
  "host",
  "worktrees",
  "diagnostics",
];

registerSweepHarness("phone");
afterEach(() => {
  cleanup();
  useHostsPageStore.getState().reset();
});

describe("settings cloud sweep, the scope gate's notice on an account with no computer: served by Traycer cloud", () => {
  for (const section of GATED_SECTIONS) {
    it(`${section} shows the surface the table names and sends nothing to Traycer cloud`, async () => {
      // Hosts also reads Personal's inventory, independently of the account list.
      answerHostList(() => []);
      useSettingsEnvironmentPickStore.setState({
        pick: PERSONAL_PICK,
        defaultPick: PERSONAL_PICK,
      });
      const { SettingsPanelForSection } =
        await import("@/components/settings/settings-modal-content");
      const view = render(
        sweepTree(createElement(SettingsPanelForSection, { section })),
      );
      await settle();

      expect(refusalReport()).toEqual([]);
      // Add a host is the Hosts page's own action.
      expect(screen.queryByTestId("hosts-add-host-button") === null).toBe(
        section === "worktrees",
      );
      expect(screen.queryByTestId("hosts-list-pane")).toBeNull();
      expect(visibleSurfaces(view.container)).toEqual(
        expectedSurfaces(section, "an account with no computer"),
      );
    });
  }

  it("shows no hosts yet on the Hosts page when the account has never used Personal", async () => {
    listNoPersonalEnvironment();
    useSettingsEnvironmentPickStore.setState({
      pick: PERSONAL_PICK,
      defaultPick: PERSONAL_PICK,
    });
    const { HostsPage } =
      await import("@/components/settings/hosts/hosts-page");
    render(sweepTree(createElement(HostsPage)));
    await settle();

    expect(screen.getByText("in Personal · no hosts yet")).toBeTruthy();
  });

  it("the Providers panel on the computer source draws one Connect a computer button and neither Start a sandbox nor the rail", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: PERSONAL_PICK,
      defaultPick: PERSONAL_PICK,
    });
    const { ProvidersSettingsPanel } =
      await import("@/components/settings/panels/providers-settings-panel");
    render(sweepTree(createElement(ProvidersSettingsPanel)));
    await settle();

    expect(
      screen.getAllByRole("button", { name: "Connect a computer" }),
    ).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Providers" })).toBeNull();
  });
});
