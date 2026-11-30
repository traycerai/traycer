import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { TaskListEnvironmentSwitcher } from "../task-list-environment-switcher";
import {
  groupTaskList,
  taskListEnvironments,
  type TaskListGroupInput,
} from "../task-list-grouping";

/**
 * A task kept only on the computer the list is read from has no environment
 * yet. It has a group of its own, after Personal and each team, and that
 * group goes by the computer's name as the host pickers show it.
 */

const PERSONAL: EnvironmentDescriptorV11 = {
  environmentId: "env-personal",
  ownerKind: "user",
  ownerId: "user-1",
  roomId: "room-personal",
  label: "Personal",
  effectiveRole: "owner",
  kind: "personal",
  hostCount: 1,
  providerHandle: null,
};

const TEAM: EnvironmentDescriptorV11 = {
  environmentId: "env-acme",
  ownerKind: "organization",
  ownerId: "org-acme",
  roomId: "room-acme",
  label: "acme",
  effectiveRole: "editor",
  kind: "team",
  hostCount: 2,
  providerHandle: "acme",
};

interface DirectoryState {
  environments: readonly EnvironmentDescriptorV11[];
  effectiveHostId: string | null;
  hostLabel: string | null;
}

const directory = vi.hoisted((): DirectoryState => ({
  environments: [],
  effectiveHostId: null,
  hostLabel: null,
}));

vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: { environments: directory.environments },
  }),
}));
vi.mock("@/hooks/environment/use-reread-environment-list-on-focus", () => ({
  useRereadEnvironmentListOnFocus: () => undefined,
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => directory.effectiveHostId,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null) =>
    hostId !== null && hostId === directory.effectiveHostId
      ? { hostId, label: directory.hostLabel }
      : null,
}));

function row(
  id: string,
  fields: Pick<
    TaskListGroupInput,
    "homeLocal" | "accessType" | "permissionUserId" | "creatorId"
  >,
): TaskListGroupInput {
  return {
    id,
    taskType: "epic",
    title: id,
    recentAt: 1,
    kind: "task",
    badgeColor: null,
    contactChatId: null,
    ownerEnvironmentId: undefined,
    organizationId: undefined,
    ...fields,
  };
}

function renderSwitcher(): void {
  render(<TaskListEnvironmentSwitcher rowRef={{ current: null }} />);
}

function openSwitcher(): void {
  fireEvent.keyDown(screen.getByTestId("task-list-environment-switcher"), {
    key: "Enter",
  });
}

beforeEach(() => {
  directory.environments = [PERSONAL, TEAM];
  directory.effectiveHostId = "host-ada";
  directory.hostLabel = "Ada's Mac";
  useSideTabStripStore.setState({ excludedEnvironmentIds: [] });
});

afterEach(() => {
  cleanup();
});

describe("the list's group for tasks kept only on its computer", () => {
  it("comes after Personal and each team and goes by the computer's name", () => {
    expect(
      taskListEnvironments([PERSONAL, TEAM], "Ada's Mac").map(
        (environment) => environment.label,
      ),
    ).toEqual(["Personal", "acme", "Ada's Mac"]);
  });

  it("holds a task with no environment that lives only there, not Personal and not Shared", () => {
    const environments = taskListEnvironments([PERSONAL], "Ada's Mac");
    const model = groupTaskList({
      rows: [
        row("mine", {
          homeLocal: false,
          accessType: "direct",
          permissionUserId: "user-1",
          creatorId: "user-1",
        }),
        row("only-here", {
          homeLocal: true,
          accessType: undefined,
          permissionUserId: undefined,
          creatorId: null,
        }),
      ],
      environments,
      viewerId: "user-1",
      tickedIds: new Set(environments.map((environment) => environment.id)),
      openTaskId: null,
    });
    const tasks = model.categories.find((category) => category.kind === "task");
    expect(
      tasks?.sections.map((section) => [
        section.heading,
        section.rows.map((listed) => listed.id),
      ]),
    ).toEqual([
      ["Personal", ["mine"]],
      ["Ada's Mac", ["only-here"]],
    ]);
  });

  it("is named in the switcher's menu by the list's computer, and no entry says Local", () => {
    renderSwitcher();
    openSwitcher();
    const entries = screen
      .getAllByRole("menuitemcheckbox")
      .map((entry) => entry.textContent);
    expect(entries).toEqual(["Personal", "acme", "Ada's Mac"]);
  });

  it("names the switch by the computer when it is the one group ticked", () => {
    useSideTabStripStore.setState({
      excludedEnvironmentIds: ["personal", TEAM.environmentId],
    });
    renderSwitcher();
    expect(
      screen.getByRole("button", { name: "Environments: Ada's Mac" }),
    ).toBeTruthy();
  });

  it("says The host, as a host's heading does, while the computer has no name", () => {
    directory.hostLabel = "host-ada";
    renderSwitcher();
    openSwitcher();
    expect(
      screen.getAllByRole("menuitemcheckbox").map((entry) => entry.textContent),
    ).toEqual(["Personal", "acme", "The host"]);
  });
});
