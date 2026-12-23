import { vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSkillsPickStore } from "@/stores/settings/skills-pick-store";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { environmentPick } from "@/lib/skill-store/skills-pick";
import {
  expectedSurfaces,
  listTeamEnvironment,
  refusalReport,
  registerSweepHarness,
  settle,
  sweepTree,
  TEAM_ENVIRONMENT_ID,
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
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { sweepHostOptions } = await import("./settings-cloud-sweep-hosts");
  const options = sweepHostOptions();
  return { useHostOptions: () => options };
});
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (original) => ({
  ...(await original<typeof import("@/hooks/chats/use-cloud-chat-queries")>()),
  useCloudChatViewerId: () => "user-me",
}));

const TEAM_SECTIONS: readonly SettingsSectionId[] = [
  "providers",
  "mcp-servers",
  "skills",
  "agents",
];
const TEAM_SCENARIOS = [
  { name: "the team with no computer", hosts: "none" },
  { name: "the team on Laptop only", hosts: "away" },
] as const;

registerSweepHarness("phone");
afterEach(cleanup);

describe("settings cloud sweep, a team's configuration: served by Traycer cloud", () => {
  for (const scenario of TEAM_SCENARIOS) {
    for (const section of TEAM_SECTIONS) {
      it(`${section} with ${scenario.name} shows the surface the table names and sends nothing to Traycer cloud`, async () => {
        listTeamEnvironment(scenario.hosts);
        useSettingsEnvironmentPickStore.setState({
          pick: { kind: "team", environmentId: TEAM_ENVIRONMENT_ID },
        });
        if (section === "skills") {
          useSkillsPickStore.setState({
            pick: environmentPick({
              environmentId: TEAM_ENVIRONMENT_ID,
              name: "Acme",
              personal: false,
            }),
          });
        }
        const { SettingsPanelForSection } =
          await import("@/components/settings/settings-modal-content");
        const view = render(
          sweepTree(createElement(SettingsPanelForSection, { section })),
        );
        await settle();

        expect(refusalReport()).toEqual([]);
        expect(visibleSurfaces(view.container)).toEqual(
          expectedSurfaces(section, scenario.name),
        );
      });
    }
  }
});
