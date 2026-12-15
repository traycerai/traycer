import { describe, expect, it } from "vitest";
import type { TaskListEnvironmentOption } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { hostNewTaskSpec, newTaskSpec } from "../intro-draft-list";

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
  it("starts under Personal, whatever else is listed", () => {
    const spec = newTaskSpec(LISTED);

    expect(spec.environment).toEqual({
      id: "personal",
      bucket: "personal",
      ownerId: "user-1",
      hostId: null,
    });
  });

  it("starts under Personal without an owner while no Personal is listed", () => {
    const spec = newTaskSpec([TEAM_OPTION]);

    expect(spec.environment).toEqual({
      id: "personal",
      bucket: "personal",
      ownerId: null,
      hostId: null,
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

describe("hostNewTaskSpec: where the composer's computer starts a new task", () => {
  it("starts under the owning team's first environment when it has more than one", () => {
    const spec = hostNewTaskSpec(
      [PERSONAL_OPTION, TEAM_OPTION, TEAM_SECOND_OPTION],
      { kind: "team", id: "org-acme" },
      "user-1",
    );

    expect(spec?.environment).toEqual({
      id: "env-acme",
      bucket: "team",
      ownerId: "org-acme",
      hostId: null,
    });
  });

  it("starts under Personal on the person's own computer", () => {
    const spec = hostNewTaskSpec(
      LISTED,
      { kind: "user", id: "user-1" },
      "user-1",
    );

    expect(spec?.environment.id).toBe("personal");
  });

  it("returns null when the owning team has no listed environment", () => {
    const spec = hostNewTaskSpec(
      LISTED,
      { kind: "team", id: "org-other" },
      "user-1",
    );

    expect(spec).toBeNull();
  });

  it("returns null on someone else's computer", () => {
    const spec = hostNewTaskSpec(
      LISTED,
      { kind: "user", id: "user-other" },
      "user-1",
    );

    expect(spec).toBeNull();
  });
});
