import { expect, it } from "vitest";
import type {
  ScannedRepositorySkill,
  SkillRepositorySource,
} from "@/lib/skill-store/skill-store-answers";
import {
  importIsFull,
  MAX_IMPORT,
  startsOn,
  tickedAtFirst,
  whyNoneComes,
  type AddSettings,
} from "../repository-choices";

function scanned(
  name: string,
  alreadyHere: boolean,
  reserved: boolean,
): ScannedRepositorySkill {
  return { name, description: "", path: name, alreadyHere, reserved };
}

function fresh(count: number): ScannedRepositorySkill[] {
  return Array.from({ length: count }, (_, index) =>
    scanned(`notes-${index}`, false, false),
  );
}

const BRANCH: SkillRepositorySource = {
  label: "acme/skills",
  owner: "acme",
  repo: "skills",
  refKind: "branch",
  ref: "main",
  commitSha: "0123456789abcdef",
  subpath: "",
};

const REVIEWER: AddSettings = {
  reviewer: true,
  newSkillsMode: "supervised",
  followedSkillsPropose: true,
};

it("ticks the first skills that can come, up to what one import takes", () => {
  const coming = fresh(MAX_IMPORT + 1);

  expect([
    ...tickedAtFirst([
      scanned("here", true, false),
      scanned("reserved", false, true),
      ...coming,
    ]),
  ]).toEqual(coming.slice(0, MAX_IMPORT).map(({ name }) => name));
});

it("is full only when more could come than are ticked at the limit", () => {
  const exact = [...fresh(MAX_IMPORT), scanned("here", true, false)];
  const more = fresh(MAX_IMPORT + 1);

  expect(importIsFull(exact, tickedAtFirst(exact))).toBe(false);
  expect(importIsFull(more, tickedAtFirst(more))).toBe(true);
  expect(importIsFull(more, new Set([...tickedAtFirst(more)].slice(1)))).toBe(
    false,
  );
});

it("starts a skill taken at a commit or tag on Frozen", () => {
  const source: SkillRepositorySource = { ...BRANCH, refKind: "pinned" };

  expect(startsOn({ source, mayPropose: true }, false, REVIEWER)).toBe(
    "frozen",
  );
});

it("starts a member's skills as new skills do", () => {
  expect(
    startsOn({ source: BRANCH, mayPropose: true }, true, {
      ...REVIEWER,
      reviewer: false,
    }),
  ).toBe("supervised");
});

it("lets agents propose only for a followed repository that takes pull requests", () => {
  const found = { source: BRANCH, mayPropose: true };

  expect(startsOn(found, true, REVIEWER)).toBe("auto_update_proposing");
  expect(
    startsOn(found, true, { ...REVIEWER, followedSkillsPropose: false }),
  ).toBe("auto_update");
  expect(startsOn({ ...found, mayPropose: false }, true, REVIEWER)).toBe(
    "auto_update",
  );
});

it("starts a reviewer's import on auto-update", () => {
  expect(startsOn({ source: BRANCH, mayPropose: true }, false, REVIEWER)).toBe(
    "auto_update",
  );
});

it("says why no skill can come", () => {
  const here = [scanned("notes", true, false)];
  const mixed = [...here, scanned("review", false, true)];

  expect(whyNoneComes(mixed, true)).toBe("None of its skills can be added.");
  expect(whyNoneComes(here, true)).toBe(
    "All its skills are here already. Remove them first to follow it.",
  );
  expect(whyNoneComes(here, false)).toBe("All its skills are here already.");
});
