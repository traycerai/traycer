import "../../../../../__tests__/test-browser-apis";
import { screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  ENVIRONMENT_ID,
  SkillStoreShell,
  listedSkill,
  mountSidebarCount,
  mountSkillsPage,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

const READ_FAILED = "Couldn't read Acme's skills.";

/** A built-in's copy with nothing in use and one update waiting, under its shipped name. */
const PENDING_BUILT_IN = listedSkill({
  skillId: "bundled-copy",
  builtIn: { name: "bundled", settled: "app-1" },
  inUse: null,
  waiting: [waitingChange({ version: "w1", name: "bundled" })],
});

function shellWith(...skills: ListedSkill[]): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = skills;
  return shell;
}

describe("a built-in's copy in the person's list", () => {
  it("does not excuse an ordinary skill with nothing in use and nothing waiting, which still fails the read", async () => {
    mountSkillsPage(
      shellWith(
        listedSkill({ skillId: "notes" }),
        listedSkill({ skillId: "empty", inUse: null, waiting: [] }),
      ),
      "team",
      "admin",
    );

    expect(await screen.findByText(READ_FAILED)).toBeTruthy();
  });

  it("shows a change waiting on it in Needs approval under the built-in's name", async () => {
    mountSkillsPage(shellWith(PENDING_BUILT_IN), "team", "admin");

    const strip = await screen.findByRole("region", { name: "Needs approval" });

    expect(within(strip).getByText("bundled")).toBeTruthy();
    expect(within(strip).getByRole("button", { name: "Review" })).toBeTruthy();
  });

  it("counts a change waiting on it in the sidebar for a reviewer", async () => {
    const shell = shellWith(PENDING_BUILT_IN);
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: ENVIRONMENT_ID },
    });

    mountSidebarCount(shell);

    expect(await screen.findByText("1")).toBeTruthy();
    expect(screen.getByText("waiting")).toBeTruthy();
  });
});
