import "../../../../../__tests__/test-browser-apis";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { SkillsSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import {
  mountTeamPage,
  poolSource,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { teamEnvironments } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  SIGNED_IN_USER,
  SkillStoreShell,
  findListRow,
  listedSkill,
  unmountSkillsPage,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

describe("the Skills page as Settings mounts it", () => {
  it("has the Skills and Deleted tabs only, and asks no host for the retired skills methods", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "notes" })];
    const source = poolSource("admin");
    const harness = mountTeamPage(source, {
      "environment.list": () => teamEnvironments,
    });
    vi.spyOn(harness.auth, "skillsRequest").mockImplementation(shell.request);
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: SIGNED_IN_USER,
        userName: "Me",
        email: "me@example.test",
      },
      contextMetadata: { userId: SIGNED_IN_USER, username: "me" },
    });
    const { Wrapper } = harness;

    render(
      <Wrapper>
        <ConfigurationSourceContext.Provider value={source}>
          <SkillsSettingsPanel />
        </ConfigurationSourceContext.Provider>
      </Wrapper>,
    );
    await findListRow("notes");

    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Skills1",
      "Deleted",
    ]);
    expect(
      harness.messenger.calls.filter((call) =>
        call.method.startsWith("environment.configuration.skills."),
      ),
    ).toEqual([]);
  });
});
