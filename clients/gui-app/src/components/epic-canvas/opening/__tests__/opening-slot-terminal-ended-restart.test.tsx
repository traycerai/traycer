import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type {
  OpenViewRequest,
  OpenViewServerFrame,
} from "@traycer/protocol/host/open-view";
import type { PlainTerminalProjection } from "@traycer/protocol/host/terminal/plain-schemas";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { OwnerHostEnsureRunningRequest } from "@/hooks/terminal/use-plain-terminal-mutations";
import {
  TaskAdmission,
  TaskPresentationContext,
} from "@/lib/registries/task-presentation";
import type { PanePreparation } from "../selected-pane";
import { OpeningSlot } from "../opening-slot";
import { TabHostContext } from "../../hooks/use-tab-host-id";

const HOST = "host-opening-ended";
const EPIC = "epic-opening-ended";
const TERMINAL = "terminal-opening-ended";
const BINDING = {
  attemptId: "attempt-opening-ended",
  viewId: "view-opening-ended",
};
const STARTED_AT = 1;

const state = vi.hoisted(() => ({
  canMutate: true,
  canAct: true,
  projection: undefined as PlainTerminalProjection | undefined,
  mutateAsync:
    vi.fn<(request: OwnerHostEnsureRunningRequest) => Promise<unknown>>(),
  isPending: false,
}));

vi.mock("@/hooks/terminal/use-plain-terminal-authority", () => ({
  useTabPlainTerminalAuthority: () => ({
    hostId: HOST,
    canMutate: state.canMutate,
    collection:
      state.projection === undefined
        ? undefined
        : {
            terminalsByIdentity: {
              [JSON.stringify([
                "host-opening-ended",
                "terminal-opening-ended",
              ])]: state.projection,
            },
          },
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ navigate: vi.fn() }),
}));
vi.mock("@/lib/history-navigation/use-history-nav-state", () => ({
  useHistoryNavState: () => ({ canGoBack: false }),
}));
vi.mock("@/hooks/terminal/use-plain-terminal-mutations", () => ({
  useTabPlainTerminalMutations: () => ({
    ensureRunning: {
      mutateAsync: state.mutateAsync,
      isPending: state.isPending,
    },
  }),
}));

const dormant: PlainTerminalProjection = {
  record: {
    hostId: HOST,
    terminalId: TERMINAL,
    scope: { kind: "epic", epicId: EPIC },
    launch: { cwd: "/tmp", shellCommand: "/bin/sh", shellArgs: [] },
    manualTitle: null,
    revision: 8,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  runtime: { status: "dormant" },
};
const running: PlainTerminalProjection = {
  record: dormant.record,
  runtime: {
    status: "running",
    sessionId: TERMINAL,
    currentCwd: "/tmp",
    activeProcessName: null,
    cols: 80,
    rows: 24,
  },
};
const node = {
  id: TERMINAL,
  instanceId: "instance-opening-ended",
  type: "terminal" as const,
  name: "Terminal",
  hostId: HOST,
  authority: "host" as const,
  legacyFallback: {
    name: "Terminal",
    titleSource: "default" as const,
    cwd: "/tmp",
  },
};
const request = (generation: number): OpenViewRequest => ({
  epicId: EPIC,
  environmentId: null,
  hostId: HOST,
  home: { kind: "local", hostId: HOST, generation: 1 },
  windowId: "window-opening-ended",
  paneId: node.instanceId,
  generation,
  resource: { kind: "terminal", sessionId: TERMINAL, incarnation: "current" },
  preview: 1,
});

const prepare = (_preparation: PanePreparation) => undefined;

function taskContext() {
  const client = new FakeStreamClient(true);
  const task = new TaskAdmission({
    epicId: EPIC,
    hostId: HOST,
    userId: "user-opening-ended",
    transport: null,
    retained: client,
    changed: () => undefined,
  });
  vi.spyOn(task.opening, "canAct").mockImplementation(() => state.canAct);
  task.presentation = { ...task.presentation, status: "granted", ready: true };
  return { task, client };
}

function TaskPane(props: {
  readonly task: TaskAdmission;
  readonly attempt: number;
  readonly client: FakeStreamClient;
  readonly onRetry: () => void;
}) {
  return (
    <TaskPresentationContext value={props.task.presentation}>
      <TabHostContext value={HOST}>
        <OpeningSlot
          key={props.attempt}
          startedAt={STARTED_AT}
          journey={props.attempt}
          input={{
            request: request(props.attempt + 1),
            client: props.client,
            node,
            epicId: EPIC,
            tileId: "tile-opening-ended",
            viewTabId: "tab-opening-ended",
            isActive: true,
          }}
          hostId={HOST}
          prepare={prepare}
          render={() => null}
          retry={props.onRetry}
        />
      </TabHostContext>
    </TaskPresentationContext>
  );
}

function RetryHarness(props: {
  readonly task: TaskAdmission;
  readonly client: FakeStreamClient;
  readonly onRetry: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  return (
    <TaskPane
      task={props.task}
      attempt={attempt}
      client={props.client}
      onRetry={() => {
        props.onRetry();
        setAttempt((current) => current + 1);
      }}
    />
  );
}

function endAttempt(client: FakeStreamClient, attempt: number) {
  const session = client.sessions[attempt];
  session.negotiatedSchemaVersion = { major: 1, minor: 0 };
  session.emit(
    {
      kind: "reserved",
      hasBinaryPayload: false,
      binding: BINDING,
      subscriberId: "subscriber-opening-ended",
      readId: null,
      preview: 1,
    },
    null,
  );
  session.emit(
    {
      kind: "granted",
      hasBinaryPayload: false,
      binding: BINDING,
      sequence: 0,
      remainingMs: 10_000,
      canDraft: false,
      home: { kind: "local", hostId: HOST, generation: 1 },
      environmentId: null,
    },
    null,
  );
  const frame: Extract<OpenViewServerFrame, { kind: "closed" }> = {
    kind: "closed",
    hasBinaryPayload: false,
    reason: "terminalEnded",
  };
  session.emit(frame, null);
}

afterEach(() => {
  cleanup();
  state.canMutate = true;
  state.canAct = true;
  state.projection = undefined;
  state.mutateAsync.mockReset();
  state.isPending = false;
});

describe("OpeningSlot terminal-ended restart", () => {
  it("shows restart only for an actionable durable dormant row and retries after one successful ensureRunning", async () => {
    state.projection = dormant;
    state.canAct = false;
    state.mutateAsync.mockImplementation(() => new Promise(() => undefined));
    const { task } = taskContext();
    const client = new FakeStreamClient(true);
    const retry = vi.fn();
    const view = render(
      <RetryHarness task={task} client={client} onRetry={retry} />,
    );
    const renderPane = () =>
      view.rerender(
        <RetryHarness task={task} client={client} onRetry={retry} />,
      );
    endAttempt(client, 0);
    expect((await screen.findByRole("status")).textContent).toContain(
      "This terminal has ended.",
    );
    expect(
      screen.queryByRole("button", { name: "Restart terminal" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();

    state.canAct = true;
    renderPane();
    expect(
      await screen.findByRole("button", { name: "Restart terminal" }),
    ).toBeTruthy();
    state.canMutate = false;
    renderPane();
    expect(
      screen.queryByRole("button", { name: "Restart terminal" }),
    ).toBeNull();
    state.canMutate = true;
    state.projection = undefined;
    renderPane();
    expect(
      screen.queryByRole("button", { name: "Restart terminal" }),
    ).toBeNull();
    state.projection = running;
    renderPane();
    expect(
      screen.queryByRole("button", { name: "Restart terminal" }),
    ).toBeNull();
    state.projection = {
      ...dormant,
      record: {
        ...dormant.record,
        scope: { kind: "epic", epicId: "other-epic" },
      },
    };
    renderPane();
    expect(
      screen.queryByRole("button", { name: "Restart terminal" }),
    ).toBeNull();

    state.projection = dormant;
    renderPane();
    const restart = await screen.findByRole("button", {
      name: "Restart terminal",
    });
    expect(state.mutateAsync).not.toHaveBeenCalled();
    let complete: (value: PlainTerminalProjection) => void = () => undefined;
    state.mutateAsync.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    await userEvent.dblClick(restart);
    expect(state.mutateAsync).toHaveBeenCalledTimes(1);
    const [mutationArgs] = state.mutateAsync.mock.calls[0];
    expect(mutationArgs).toMatchObject({
      hostId: HOST,
      terminalId: TERMINAL,
      cols: 80,
      rows: 24,
    });
    const { dispatchSignal } = mutationArgs;
    if (!dispatchSignal) throw new Error("Missing restart dispatch guard");
    expect(hostDispatchIsCurrent(dispatchSignal)).toBe(true);
    // The list stream may publish the running row before the unary reply.
    state.projection = running;
    renderPane();
    expect(hostDispatchIsCurrent(dispatchSignal)).toBe(false);
    expect(retry).not.toHaveBeenCalled();
    expect(client.sessions).toHaveLength(1);

    await act(async () => {
      complete(running);
      await Promise.resolve();
    });
    expect(retry).toHaveBeenCalledTimes(1);
    expect(client.sessions).toHaveLength(2);
    task.close("test-complete");
  });
});
