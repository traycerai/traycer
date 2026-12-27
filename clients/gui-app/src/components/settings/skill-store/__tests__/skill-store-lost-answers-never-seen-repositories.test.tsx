import "../../../../../__tests__/test-browser-apis";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, it } from "vitest";
import {
  choice,
  findAcmeSkills,
  followButton,
  importButton,
  scanned,
  shellFinding,
} from "./follow-repository-test-support";
import {
  followedSkill,
  openSources,
  pickMore,
  shellWith,
} from "./skill-settings-test-support";
import { toldAsUnknown } from "./skill-store-lost-answers-test-support";
import { writableRepository } from "./skill-repository-world";
import {
  answered,
  listedSkill,
  mountSkillsPage,
  unmountSkillsPage,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

describe("a write on a repository whose answer is lost, though the store made it", () => {
  it("Import says it may have been made, and not what was added", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryImport = () => {
      shell.skills = [listedSkill({ skillId: "deploy" })];
      return answered({
        outcome: "imported",
        skills: [
          {
            skillId: "deploy",
            name: "deploy",
            version: "deploy-v1",
            status: "live",
          },
        ],
        skipped: [],
        tooLarge: [],
      });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);
    await user.click(choice(dialog, "Import"));
    await user.click(within(dialog).getByRole("checkbox", { name: "deploy" }));

    await toldAsUnknown(shell, "repository/import", "Added 1 skill.", () =>
      user.click(importButton(dialog)),
    );
  });

  it("Follow says it may have been made, and not that it follows", async () => {
    const shell = shellFinding([scanned("deploy", {})], true);
    shell.onRepositoryFollow = () => {
      shell.repositories = [{ follow: {}, skills: [{ skillId: "deploy" }] }];
      return answered({ added: 1, sourceId: "source-1" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await findAcmeSkills(user);

    await toldAsUnknown(
      shell,
      "repository/follow",
      "Following acme/skills.",
      () => user.click(followButton(dialog)),
    );
  });

  it("Stop following says it may have been made, and not that it stopped", async () => {
    const shell = shellWith([writableRepository()]);
    shell.skills = [followedSkill("held", "auto_update", "acme/skills", "")];
    await openSources(shell, "admin");
    const user = userEvent.setup();
    await pickMore(user, "acme/skills", "Stop following…");
    const question = await screen.findByRole("dialog", {
      name: "Stop following acme/skills?",
    });

    await toldAsUnknown(
      shell,
      "repository/stop",
      "Stopped following acme/skills.",
      () =>
        user.click(
          within(question).getByRole("button", { name: "Stop following" }),
        ),
    );
  });
});
