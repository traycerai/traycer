import "../../../../../__tests__/test-browser-apis";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SkillsSettingsPage } from "@/components/settings/skill-store/skills-settings-page";
import {
  mountTeamPage,
  poolSource,
  requireTeamHostBinding,
  requireTeamHostClient,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  negotiateMethods,
  teamEnvironments,
} from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { environmentPick } from "@/lib/skill-store/skills-pick";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSkillsPickStore } from "@/stores/settings/skills-pick-store";
import {
  ACME_PLACE,
  SIGNED_IN_USER,
  SkillStoreShell,
  findListRow,
  listedSkill,
  unmountSkillsPage,
} from "./skill-store-test-support";

// The window's host client is the one a retired read would go through, so a
// call that reaches it is recorded by the harness's messenger.
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamHostBinding(),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : requireTeamHostClient(),
}));

afterEach(() => {
  unmountSkillsPage();
  resetNegotiatedManifests();
});

describe("the Skills page as Settings mounts it", () => {
  it("shows the Skills and Deleted tabs and asks no host for the retired skills methods", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "notes" })];
    const source = poolSource("admin");
    // Released computers still advertise the old list: a read of it is
    // callable here, so its absence below is the page's doing, not the gate's.
    negotiateMethods({
      "environment.configuration.skills.list": { major: 1, minor: 1 },
    });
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
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ACME_PLACE.environmentId },
    });
    useSkillsPickStore.setState({ pick: environmentPick(ACME_PLACE) });
    const { Wrapper } = harness;

    render(
      <Wrapper>
        <SkillsSettingsPage />
      </Wrapper>,
    );
    await findListRow("notes");

    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Skills1",
      "Deleted",
      "Activity",
    ]);
    expect(
      harness.messenger.calls.filter((call) =>
        call.method.startsWith("environment.configuration.skills."),
      ),
    ).toEqual([]);
  });
});
