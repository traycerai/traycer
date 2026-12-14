import { describe, expect, it } from "vitest";
import type { TaskListEnvironmentOption } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { newTaskSpec, newTaskSpecOnHost } from "../intro-draft-list";

const PERSONAL_OPTION: TaskListEnvironmentOption = {
  id: "personal",
  directoryId: "env-personal",
  ownerId: "user-1",
  bucket: "personal",
  label: "Personal",
  hostId: null,
};

const TEAM_OPTION: TaskListEnvironmentOption = {
  id: "env-acme",
  directoryId: "env-acme",
  ownerId: "org-acme",
  bucket: "team",
  label: "acme",
  hostId: null,
};

const COMPUTER_OPTION: TaskListEnvironmentOption = {
  id: "local:host-a",
  directoryId: null,
  ownerId: null,
  bucket: "local",
  label: "Ada's Mac",
  hostId: "host-a",
};

const LISTED = [PERSONAL_OPTION, TEAM_OPTION, COMPUTER_OPTION];

describe("newTaskSpec: where a new task starts", () => {
  it("starts under the first ticked environment in the list's order", () => {
    const spec = newTaskSpec(LISTED, new Set(["local:host-a", "env-acme"]));

    expect(spec.environment).toEqual({
      id: "env-acme",
      bucket: "team",
      ownerId: "org-acme",
      hostId: null,
    });
  });

  it("falls back to Personal when none of the listed environments is ticked", () => {
    const spec = newTaskSpec(LISTED, new Set(["env-gone"]));

    expect(spec.environment).toEqual({
      id: "personal",
      bucket: "personal",
      ownerId: "user-1",
      hostId: null,
    });
  });

  it("falls back to Personal with an empty tick set", () => {
    const spec = newTaskSpec([TEAM_OPTION, PERSONAL_OPTION], new Set());

    expect(spec.environment.id).toBe("personal");
  });

  it("falls back to Personal without an owner when no environment is listed", () => {
    const spec = newTaskSpec([], new Set(["env-acme"]));

    expect(spec.environment).toEqual({
      id: "personal",
      bucket: "personal",
      ownerId: null,
      hostId: null,
    });
  });

  it("falls back to Personal without an owner when only teams are listed and none is ticked", () => {
    const spec = newTaskSpec([TEAM_OPTION], new Set());

    expect(spec.environment).toEqual({
      id: "personal",
      bucket: "personal",
      ownerId: null,
      hostId: null,
    });
  });

  it("keeps a computer's group's host when that group is the first ticked", () => {
    const spec = newTaskSpec(LISTED, new Set(["local:host-a"]));

    expect(spec.environment).toEqual({
      id: "local:host-a",
      bucket: "local",
      ownerId: null,
      hostId: "host-a",
    });
  });
});

const TEAM_SECOND_OPTION: TaskListEnvironmentOption = {
  id: "env-acme-2",
  directoryId: "env-acme-2",
  ownerId: "org-acme",
  bucket: "team",
  label: "acme staging",
  hostId: null,
};

describe("newTaskSpecOnHost: where a new task starts on the composer's computer", () => {
  it("picks the ticked environment when the owning team has more than one", () => {
    const spec = newTaskSpecOnHost(
      [PERSONAL_OPTION, TEAM_OPTION, TEAM_SECOND_OPTION],
      new Set(["personal", "env-acme-2"]),
      { kind: "team", id: "org-acme" },
      "user-1",
    );

    expect(spec.environment).toEqual({
      id: "env-acme-2",
      bucket: "team",
      ownerId: "org-acme",
      hostId: null,
    });
  });

  it("falls back to the first ticked environment when the owning team has no listed environment", () => {
    const spec = newTaskSpecOnHost(
      LISTED,
      new Set(["env-acme"]),
      { kind: "team", id: "org-other" },
      "user-1",
    );

    expect(spec.environment.id).toBe("env-acme");
  });

  it("falls back to the first ticked environment on someone else's computer", () => {
    const spec = newTaskSpecOnHost(
      LISTED,
      new Set(["env-acme"]),
      { kind: "user", id: "user-other" },
      "user-1",
    );

    expect(spec.environment.id).toBe("env-acme");
  });
});
