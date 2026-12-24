import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MonitorUp, SquarePen } from "lucide-react";
import { GETTING_STARTED } from "@/components/settings/panels/getting-started-settings.definitions";
import type { ThisComputersMove } from "@/components/settings/move/use-this-computers-move";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useHostsPageStore,
  type HostPageTarget,
} from "@/stores/settings/hosts-page-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import type { GettingStartedEntry } from "../getting-started-checklist";
import { GettingStartedCards } from "../getting-started-cards";

const HOST_ID = "host-this";
const OTHER_HOST_ID = "host-other";
const USER_ID = "user-me";
const ACCEPTANCE_ID = "22222222-2222-4222-8222-222222222222";

const spies = vi.hoisted(() => ({
  startNewTask: vi.fn<(options: { readonly replace: boolean }) => void>(),
  navigate: vi.fn(),
  openHostPage: vi.fn<(target: HostPageTarget) => void>(),
  thisComputer: {
    hostId: null as string | null,
    hostName: "this computer",
    client: null,
  },
  thisComputersMove: "unknown" as ThisComputersMove,
}));

vi.mock("@/components/task-bots/new-conversation-actions", () => ({
  startNewTask: spies.startNewTask,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigate: () => spies.navigate,
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
}));
vi.mock("@/components/settings/move/this-computer", () => ({
  useThisComputer: () => spies.thisComputer,
}));
vi.mock("@/components/settings/move/use-this-computers-move", () => ({
  useThisComputersMove: () => spies.thisComputersMove,
}));
vi.mock("@/stores/settings/hosts-page-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/settings/hosts-page-store")>();
  return {
    ...actual,
    openHostPage: (target: HostPageTarget) => {
      spies.openHostPage(target);
      actual.openHostPage(target);
    },
  };
});

const TASK_ENTRY: GettingStartedEntry = {
  card: {
    id: "task",
    icon: SquarePen,
    row: GETTING_STARTED.definitions.task,
    action: "Start a task",
  },
  presentation: { done: false, status: "To do", action: "Start a task" },
};

const MOVE_CARD_NAME = "Move this computer to Personal, Not started";
const MOVE_ENTRY: GettingStartedEntry = {
  card: {
    id: "move",
    icon: MonitorUp,
    row: GETTING_STARTED.definitions.move,
    action: "Move to Personal",
  },
  presentation: {
    done: false,
    status: "Not started",
    action: "Move to Personal",
  },
};

beforeEach(() => {
  spies.startNewTask.mockReset();
  spies.navigate.mockReset();
  spies.openHostPage.mockReset();
  spies.thisComputer = {
    hostId: null,
    hostName: "this computer",
    client: null,
  };
  spies.thisComputersMove = "unknown";
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: USER_ID, username: USER_ID },
  });
  useHostsPageStore.getState().reset();
  useOnePlanMoveStore.setState({ request: null });
  useMoveProgressDialogStore.setState({ target: null });
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    pendingMoves: [],
    moveActs: new Map(),
    inFlightMoves: new Map(),
  });
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("the Getting started task card", () => {
  it.each(["settings", "home"] as const)(
    "starts a new task the way every New task control does, on %s",
    (surface) => {
      render(<GettingStartedCards entries={[TASK_ENTRY]} surface={surface} />);

      fireEvent.click(screen.getByTestId("getting-started-card-task"));

      expect(spies.startNewTask).toHaveBeenCalledTimes(1);
      expect(spies.startNewTask).toHaveBeenCalledWith({
        replace: false,
      });
      // It does not route to a plain draft of its own.
      expect(spies.navigate).not.toHaveBeenCalled();
    },
  );
});

describe("the Getting started move card while a move is running", () => {
  it("resumes the pending move over an older progress target for the same computer", () => {
    spies.thisComputer = {
      hostId: HOST_ID,
      hostName: "Studio Mac",
      client: null,
    };
    spies.thisComputersMove = "moving";
    const picks = useSettingsEnvironmentPickStore.getState();
    useMoveProgressDialogStore.getState().openDialog({
      hostId: HOST_ID,
      hostName: "Studio Mac",
      acceptanceId: "11111111-1111-4111-8111-111111111111",
      destinationKind: "personal",
      commitKnown: true,
    });
    const act = picks.startMove(HOST_ID);
    const progressTarget = {
      hostId: HOST_ID,
      hostName: "Studio Mac",
      acceptanceId: ACCEPTANCE_ID,
      planId: "plan-team-1",
      movedCount: 4,
      commitGeneration: 3,
      destinationKind: "team" as const,
      destinationLabel: "Alpha",
      targetEnvironmentId: "env-team-alpha",
      commitKnown: false,
    };
    picks.waitForMove({
      userId: USER_ID,
      act,
      executing: true,
      progressTarget,
      move: {
        hostId: HOST_ID,
        hostName: "Studio Mac",
        acceptanceId: ACCEPTANCE_ID,
        direction: "local_to_team",
        sourceEnvironmentId: null,
        targetEnvironmentId: "env-team-alpha",
        commitGeneration: 3,
        destinationKind: "team",
      },
    });

    render(<GettingStartedCards entries={[MOVE_ENTRY]} surface="settings" />);
    fireEvent.click(screen.getByRole("button", { name: MOVE_CARD_NAME }));

    expect(useMoveProgressDialogStore.getState().target).toEqual(
      progressTarget,
    );
    expect(useOnePlanMoveStore.getState().request).toBeNull();
    expect(spies.openHostPage).not.toHaveBeenCalled();
    expect(
      useSettingsEnvironmentPickStore.getState().moveActs.get(HOST_ID),
    ).toBe(act);
    expect(
      useSettingsEnvironmentPickStore.getState().pendingMoves[0]?.move
        .acceptanceId,
    ).toBe(ACCEPTANCE_ID);
  });

  it("resumes a reloaded pending move from SavedMove without fabricating Personal", () => {
    spies.thisComputer = {
      hostId: HOST_ID,
      hostName: "Studio Mac",
      client: null,
    };
    spies.thisComputersMove = "moving";
    const picks = useSettingsEnvironmentPickStore.getState();
    const act = picks.startMove(HOST_ID);
    picks.waitForMove({
      userId: USER_ID,
      act,
      executing: false,
      move: {
        hostId: HOST_ID,
        hostName: "Studio Mac",
        acceptanceId: ACCEPTANCE_ID,
        direction: "local_to_team",
        sourceEnvironmentId: null,
        targetEnvironmentId: "env-team-alpha",
        commitGeneration: 3,
        destinationKind: "team",
      },
    });

    render(<GettingStartedCards entries={[MOVE_ENTRY]} surface="home" />);
    fireEvent.click(screen.getByRole("button", { name: MOVE_CARD_NAME }));

    expect(useMoveProgressDialogStore.getState().target).toEqual({
      hostId: HOST_ID,
      hostName: "Studio Mac",
      acceptanceId: ACCEPTANCE_ID,
      commitGeneration: 3,
      destinationKind: "team",
      destinationLabel: "Team",
      targetEnvironmentId: "env-team-alpha",
      commitKnown: false,
    });
    expect(useOnePlanMoveStore.getState().request).toBeNull();
    expect(spies.openHostPage).not.toHaveBeenCalled();
  });

  it("routes to this computer's Overview when moving with no known progress target and never fabricates Personal", () => {
    spies.thisComputer = {
      hostId: HOST_ID,
      hostName: "Studio Mac",
      client: null,
    };
    spies.thisComputersMove = "moving";

    render(<GettingStartedCards entries={[MOVE_ENTRY]} surface="settings" />);
    fireEvent.click(screen.getByRole("button", { name: MOVE_CARD_NAME }));

    expect(spies.openHostPage).toHaveBeenCalledTimes(1);
    expect(spies.openHostPage).toHaveBeenCalledWith({
      hostId: HOST_ID,
      tab: "overview",
      providerId: null,
      segment: null,
      focusKey: null,
      returnTo: null,
      hostFilter: null,
      hostFilterLabel: null,
    });
    expect(useMoveProgressDialogStore.getState().target).toBeNull();
    expect(useOnePlanMoveStore.getState().request).toBeNull();
  });

  it("opens the move review for this computer when only another host has a pending move", () => {
    spies.thisComputer = {
      hostId: HOST_ID,
      hostName: "Studio Mac",
      client: null,
    };
    spies.thisComputersMove = "not_moved";
    const picks = useSettingsEnvironmentPickStore.getState();
    const otherAct = picks.startMove(OTHER_HOST_ID);
    picks.waitForMove({
      userId: USER_ID,
      act: otherAct,
      executing: true,
      move: {
        hostId: OTHER_HOST_ID,
        hostName: "Other Mac",
        acceptanceId: ACCEPTANCE_ID,
        direction: "local_to_personal",
        sourceEnvironmentId: null,
        targetEnvironmentId: "env-personal",
        commitGeneration: 2,
        destinationKind: "personal",
      },
    });

    render(<GettingStartedCards entries={[MOVE_ENTRY]} surface="settings" />);
    fireEvent.click(screen.getByRole("button", { name: MOVE_CARD_NAME }));

    expect(useOnePlanMoveStore.getState().request).toMatchObject({
      hostId: HOST_ID,
      from: "local",
      to: { kind: "personal" },
    });
    expect(useMoveProgressDialogStore.getState().target).toBeNull();
    expect(spies.openHostPage).not.toHaveBeenCalled();
  });
});
