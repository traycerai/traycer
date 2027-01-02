import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TaskMoveSurfaceLayer } from "../task-move-moving";
import { TaskMoveEndView } from "../task-move-end";
import type { TaskMoveSetupStripActions } from "../task-move-setup-strip";
import type { TaskMovePostMoveSetupModel } from "@/lib/task-move/task-move-dependencies";
import { baseMove, INPUTS } from "@/lib/task-move/__tests__/task-move-fixtures";
import {
  buildMoveOverview,
  INITIAL_MOVE_CHOICES,
} from "@/lib/task-move/task-move-facts";

const facts = buildMoveOverview(INPUTS, INITIAL_MOVE_CHOICES);
const bot = {
  chatId: "c-api",
  title: "Find the p99 regression",
  appearance: null,
};
const setup: TaskMovePostMoveSetupModel = {
  summaryText: "3 setup items",
  unavailableNote: null,
  items: [
    {
      kind: "physical-secret",
      id: "physical-secret:STRIPE_KEY",
      key: "STRIPE_KEY",
      bots: [bot],
      hostLabel: "Build node",
      primaryChatId: bot.chatId,
    },
    {
      kind: "environment-secret",
      id: "environment-secret:PUBLIC_KEY",
      key: "PUBLIC_KEY",
      targetIsSandbox: false,
      bots: [bot],
      canEdit: true,
      readOnlyLine: null,
    },
    {
      kind: "mcp",
      id: "mcp:Figma",
      name: "Figma",
      catalogueId: "figma",
      bots: [bot],
      canEdit: true,
      readOnlyLine: null,
    },
    {
      kind: "paused-binding",
      id: "paused:slack",
      chatId: bot.chatId,
      bot,
      providerLabel: "Slack",
      catalogueId: null,
      scopeLabel: "#release-watch",
      isChannel: true,
    },
  ],
};

const actions: TaskMoveSetupStripActions = {
  onOpenSecrets: vi.fn(),
  onOpenConnectors: vi.fn(),
  onOpenBot: vi.fn(),
  onOpenBotSettings: vi.fn(),
  onDismiss: vi.fn(),
};

function movedView(overrides: Partial<Parameters<typeof TaskMoveEndView>[0]>) {
  return (
    <TaskMoveEndView
      Surface={TaskMoveSurfaceLayer}
      taskId="task-1"
      taskTitle="Checkout latency"
      route={{
        from: { kind: "personal", name: "Personal" },
        to: { kind: "team", name: "Acme Platform" },
      }}
      facts={facts}
      move={baseMove({
        state: "done",
        endReason: "moved",
        targetHostId: facts.target?.hostId ?? null,
        chats: facts.trees.slice(0, 2).map((tree) => ({
          chatId: tree.root.chatId,
          state: "rekeyed",
          sourceHostId: tree.root.hostId,
        })),
      })}
      offlineSource={null}
      waiting={false}
      setup={setup}
      actions={actions}
      onClose={vi.fn()}
      onRetry={null}
      {...overrides}
    />
  );
}

function ClosableEnd() {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <div data-epic-shell-root="true">
        <button type="button" data-testid="task-action">
          Task action
        </button>
      </div>
      {open ? movedView({ onClose: () => setOpen(false) }) : null}
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("task move result dialog", () => {
  it("focuses the title and returns focus to the task after Done", async () => {
    const user = userEvent.setup();
    render(<ClosableEnd />);
    const title = screen.getByRole("heading", { name: /has moved/ });
    expect(document.activeElement).toBe(title);
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("task-action"));
  });

  it("keeps the setup row open and invokes each row action", async () => {
    const user = userEvent.setup();
    render(movedView({}));
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Choose: Bot folders" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Find the p99 regression" }),
    );
    expect(actions.onOpenBot).toHaveBeenCalledWith("c-api");
    expect(screen.getByRole("dialog")).toBe(dialog);
    await user.click(within(dialog).getByRole("button", { name: "Open bot" }));
    await user.click(
      within(dialog).getByRole("button", { name: "Add: PUBLIC_KEY" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Connect: Figma" }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Bot Settings" }),
    );
    expect(actions.onOpenBot).toHaveBeenCalledTimes(2);
    expect(actions.onOpenSecrets).toHaveBeenCalledTimes(1);
    expect(actions.onOpenConnectors).toHaveBeenCalledTimes(1);
    expect(actions.onOpenBotSettings).toHaveBeenCalledTimes(1);
  });

  it("shows only captured facts and uses the server’s moved count and target", () => {
    render(movedView({}));
    expect(screen.getByRole("status").textContent).toContain(
      "2 bots moved to build-box-01",
    );
  });

  it("opens one moved bot directly when Bot folders has a single bot", async () => {
    const user = userEvent.setup();
    const oneBot = baseMove({
      state: "done",
      endReason: "moved",
      targetHostId: facts.target?.hostId ?? null,
      chats: [
        { chatId: "c-api", state: "rekeyed", sourceHostId: "host-laptop" },
      ],
    });
    render(movedView({ move: oneBot }));
    await user.click(
      screen.getByRole("button", { name: "Choose: Bot folders" }),
    );
    expect(actions.onOpenBot).toHaveBeenCalledExactlyOnceWith("c-api");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("offers Try again only when the caller can retry", () => {
    const retry = vi.fn();
    const move = baseMove({ state: "cancelled", endReason: "auto-cancelled" });
    const close = vi.fn();
    render(
      <TaskMoveEndView
        Surface={TaskMoveSurfaceLayer}
        taskId="task-1"
        taskTitle="Checkout latency"
        route={{
          from: { kind: "personal", name: "Personal" },
          to: { kind: "team", name: "Acme Platform" },
        }}
        facts={facts}
        move={move}
        offlineSource={null}
        waiting={false}
        setup={setup}
        actions={actions}
        onClose={close}
        onRetry={retry}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
  });
});

function completedMove(...ids: string[]) {
  return baseMove({
    state: "done",
    endReason: "moved",
    chats: ids.map((chatId) => ({
      chatId,
      state: "rekeyed",
      sourceHostId: "host-laptop",
    })),
  });
}
it("includes the model for a moved worker", () => {
  const childFacts = buildMoveOverview(
    {
      ...INPUTS,
      chats: [
        INPUTS.chats[0],
        {
          ...INPUTS.chats[1],
          parentChatId: "c-api",
          chatKind: "agent",
          providerId: "openai",
        },
      ],
      targets: [{ ...INPUTS.targets[0], providerIds: new Set() }],
    },
    INITIAL_MOVE_CHOICES,
  );
  expect(childFacts.missingAccounts?.[0].chatId).toEqual("c-notes");
  render(
    movedView({ move: completedMove("c-api", "c-notes"), facts: childFacts }),
  );
  expect(screen.queryByText("Model")).toBeTruthy();
});
it.each(["alone", "with items"] as const)(
  "shows the setup availability note once %s",
  (mode) => {
    const unavailableNote = "Couldn’t check Acme setup";
    const alone = mode === "alone";
    render(
      movedView({
        move: alone ? completedMove() : completedMove("c-api"),
        setup: { ...setup, items: alone ? [] : setup.items, unavailableNote },
      }),
    );
    expect(screen.getByRole("heading", { name: "Set up next" })).toBeTruthy();
    expect(screen.getAllByText(unavailableNote)).toHaveLength(1);
    if (!alone) expect(screen.getByText("STRIPE_KEY")).toBeTruthy();
  },
);

it("omits setup for a bot the server did not move", () => {
  render(movedView({ move: completedMove("c-notes") }));
  expect(screen.queryByText("STRIPE_KEY")).toBeNull();
});
it("omits the count when a reported chat is unknown", () => {
  render(movedView({ move: completedMove("c-api", "c-extra") }));
  expect(screen.getByRole("status").textContent).not.toContain("1 bot moved");
});
it("keeps the computer for a bot already at its destination", () => {
  const f = buildMoveOverview(
    {
      ...INPUTS,
      chats: [
        { ...INPUTS.chats[0], ownerUserId: "env-acme", hostId: "host-box" },
      ],
    },
    INITIAL_MOVE_CHOICES,
  );
  expect(f.after.computers[0].hostId).toEqual("host-box");
  render(
    movedView({
      facts: f,
      move: completedMove(),
      setup: { ...setup, items: [] },
    }),
  );
  expect(screen.queryByText("Bots run on")).toBeTruthy();
});
it("names the computer where private work stayed", () => {
  const f = buildMoveOverview(
    { ...INPUTS, chats: [INPUTS.chats[3]] },
    INITIAL_MOVE_CHOICES,
  );
  expect(f.work[0].label).toEqual("MacBook Pro");
  render(
    movedView({
      facts: f,
      move: completedMove(),
      setup: { ...setup, items: [] },
    }),
  );
  expect(screen.getByRole("dialog").textContent).toContain("MacBook Pro");
});

it("keeps live paused triggers added after the review", () => {
  const binding = setup.items.find((item) => item.kind === "paused-binding");
  if (!binding) throw new Error("Missing paused trigger");
  render(
    movedView({
      move: completedMove("c-api", "new-chat"),
      setup: {
        ...setup,
        items: [
          {
            ...binding,
            chatId: "new-chat",
            bot: { ...bot, chatId: "new-chat" },
          },
        ],
      },
    }),
  );
  expect(screen.queryByRole("button", { name: "Bot Settings" })).toBeTruthy();
});
it("says Stayed behind when a member keeps a bot from a team task", () => {
  const f = buildMoveOverview(
    {
      ...INPUTS,
      direction: "team-to-person",
      sourceEnvironmentId: "source",
      chats: [{ ...INPUTS.chats[0], ownerUserId: "other" }],
    },
    { ...INITIAL_MOVE_CHOICES, answers: { "c-api": "excluded" } },
  );
  render(
    movedView({
      facts: f,
      move: {
        ...completedMove(),
        from: { kind: "team", environmentId: "source" },
        to: { kind: "personal", userId: "user-me" },
      },
      route: {
        from: { kind: "team", name: "Source" },
        to: { kind: "personal", name: "Personal" },
      },
    }),
  );
  expect(
    screen.getByText("Stayed behind").nextElementSibling?.textContent,
  ).toContain("Find the p99");
});
it.each(["Actual team", null])(
  "uses the resolved source for what stayed with %s",
  (name) => {
    render(
      movedView({
        facts: {
          ...facts,
          direction: "team-to-person",
          sourceEnvironmentId: "prev-team",
          now: {
            ...facts.now,
            owners: [
              {
                kind: "team",
                name: "Previous team",
                members: null,
                memberCount: null,
                sharedAsEditor: false,
              },
            ],
          },
        },
        move: {
          ...completedMove("c-api"),
          from: { kind: "team", environmentId: "real-team" },
          to: { kind: "personal", userId: "user-me" },
        },
        route: {
          from: name ? { kind: "team", name } : null,
          to: { kind: "personal", name: "Personal" },
        },
      }),
    );
    expect(screen.getByRole("dialog").textContent).toContain(
      name ? "Stayed in Actual team" : "Stayed behind",
    );
  },
);
