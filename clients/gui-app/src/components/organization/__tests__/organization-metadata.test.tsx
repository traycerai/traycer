import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import {
  HistoryImportedStatus,
  OrganizationDetails,
  OrganizationMetadata,
} from "@/components/organization/organization-metadata";
import {
  customTaskLabel,
  ownTaskLabel,
} from "@/__tests__/organization-label-fixtures";
import type { DrawnTaskOrganization } from "@/hooks/organization/organization-context";
import { useImportedUnseenStore } from "@/stores/session-import/imported-unseen-store";
import type { TaskLabel } from "@traycer/protocol/host/organization/schemas";

const state = vi.hoisted(() => ({
  organization: {
    supported: true,
    userId: "user-1",
    readView: () => undefined,
    subscribeView: () => () => undefined,
    register: () => () => undefined,
    openDialog: () => undefined,
    command: () => Promise.resolve(),
    refresh: () => Promise.resolve(),
  },
}));

vi.mock("@/hooks/organization/organization-context", async (load) => {
  const actual =
    await load<typeof import("@/hooks/organization/organization-context")>();
  return { ...actual, useOrganization: () => state.organization };
});

vi.mock("@/hooks/epics/use-epic-collaborators-query", () => ({
  useEpicCollaboratorsQuery: () => ({ data: { flatRows: [] } }),
}));

function historyItem(overrides: Partial<HistoryItem>): HistoryItem {
  return {
    listedByPeerId: "host-1",
    id: "history-1",
    epicId: "epic-1",
    taskType: "epic",
    title: "Imported task",
    initialUserPrompt: "",
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
    updatedLabel: "about 2 hours ago",
    updatedBucket: "today",
    linkedRepos: [],
    linkedWorkspaces: [],
    chatHostIds: null,
    pullRequestNumbers: [],
    worktreeBranches: [],
    worktreePaths: [],
    ownership: "mine",
    permissionRole: "owner",
    isPinned: false,
    ...overrides,
  };
}

function resetUnseen(): void {
  useImportedUnseenStore.setState({ unseen: {} });
}

beforeEach(() => {
  resetUnseen();
  state.organization.supported = true;
});

afterEach(() => {
  cleanup();
  resetUnseen();
});

describe("organization history metadata", () => {
  it("removes the imported-unseen dot for supported cloud epics", () => {
    act(() => {
      useImportedUnseenStore.getState().markImported("cloud-epic", "claude");
    });

    render(
      <HistoryImportedStatus item={historyItem({ epicId: "cloud-epic" })} />,
    );

    expect(screen.queryByTestId("imported-unseen-dot")).toBeNull();
  });

  it("retains the imported-unseen dot for legacy and local history rows", () => {
    state.organization.supported = false;
    act(() => {
      useImportedUnseenStore.getState().markImported("legacy-epic", "codex");
    });
    render(
      <HistoryImportedStatus item={historyItem({ epicId: "legacy-epic" })} />,
    );
    expect(screen.getByTestId("imported-unseen-dot")).toBeTruthy();

    cleanup();
    state.organization.supported = true;
    act(() => {
      useImportedUnseenStore.getState().markImported("local-epic", "opencode");
    });
    render(
      <HistoryImportedStatus
        item={historyItem({ epicId: "local-epic", isLocalHome: true })}
      />,
    );
    expect(screen.getByTestId("imported-unseen-dot")).toBeTruthy();
  });

  it("keeps the permanent Imported label metadata after unseen state is cleared", () => {
    const importedLabel: TaskLabel = {
      ownerId: "__system_labels__",
      labelId: "imported",
      assignmentId: "assignment-1",
      kind: "system",
      systemKey: "imported",
      name: "Imported",
      color: "#8ab4f8",
      version: "0",
    };
    const fallback: DrawnTaskOrganization = {
      group: null,
      labels: [importedLabel],
    };
    act(() => {
      useImportedUnseenStore.getState().markImported("epic-1", "claude");
    });
    render(<OrganizationDetails taskId="epic-1" fallback={fallback} />);
    expect(screen.getByText(/Imported/)).toBeTruthy();

    act(() => {
      useImportedUnseenStore.getState().markSeen("epic-1");
    });
    expect(screen.getByText(/Imported/)).toBeTruthy();
  });
});

describe("the labels History shows first", () => {
  // Another person's label comes first as the host lists them, then the
  // person's own `beta` and `Alpha`: the order the sidebar bar draws them in
  // puts their own by name, ignoring case, and other people's after.
  const fallback: DrawnTaskOrganization = {
    group: null,
    labels: [
      customTaskLabel({ ownerId: "user-2", name: "Gamma", color: "#c58af9" }),
      ownTaskLabel("beta", "#8ab4f8"),
      ownTaskLabel("Alpha", "#f28b82"),
    ],
  };

  it("draws the chips and the label count in the sidebar's order, whatever order the task lists them in", () => {
    render(
      <OrganizationMetadata taskId="epic-1" canEdit fallback={fallback} />,
    );

    const chips = screen.getByRole("button", { name: /^Task organization/ });
    expect(chips.textContent).toBe("Alphabeta+1");
    expect(chips.getAttribute("aria-label")).toBe(
      "Task organization: Label: Alpha (You); Label: beta (You); Label: Gamma (Shared · user-2)",
    );
  });

  it("lists the tooltip's labels in the same order", () => {
    render(<OrganizationDetails taskId="epic-1" fallback={fallback} />);

    expect(
      screen.getAllByText(/^(Alpha|beta|Gamma)/).map((row) => row.textContent),
    ).toEqual(["Alpha · You", "beta · You", "Gamma · Shared · user-2"]);
  });
});
