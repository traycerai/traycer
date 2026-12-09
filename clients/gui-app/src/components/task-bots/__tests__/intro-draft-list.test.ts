import { describe, expect, it } from "vitest";
import type { TaskListEnvironmentOption } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { newTaskSpec } from "../intro-draft-list";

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

  it.each([
    { title: "a team", ticked: ["env-acme"] },
    { title: "a computer", ticked: ["local:host-a"] },
    { title: "none", ticked: [] as string[] },
  ])("is always a task, never a factory, with $title ticked", ({ ticked }) => {
    const spec = newTaskSpec(LISTED, new Set(ticked));

    expect(spec.kind).toBe("task");
    expect(spec.badgeColor).toBeNull();
  });
});
