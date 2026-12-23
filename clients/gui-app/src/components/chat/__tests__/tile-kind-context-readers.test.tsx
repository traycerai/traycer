/**
 * Sentences inside a chat tile that name the chat by the kind the tile
 * provides: a bot, a thread, a worker, and "agent" with no tile around them.
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StopChildrenDialog } from "@/components/chat/chat-stop-children-dialog";
import { InterviewForkActions } from "@/components/chat/segments/interview-fork-actions";
import { SteerSettingsConflictDialog } from "@/components/chat/segments/steer-settings-conflict-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AgentRow } from "@/hooks/agent/use-agent-stop-controls";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { ChatTitleKindContext } from "@/lib/bots-in-tasks/chat-title-kind-context";

afterEach(cleanup);

const KINDS = [
  ["bot", "bot"],
  ["thread", "thread"],
  ["agent", "worker"],
  ["chat", "agent"],
] as const satisfies ReadonlyArray<readonly [ChatTitleKind, string]>;

function inTile(kind: ChatTitleKind, children: ReactNode): ReactNode {
  return (
    <ChatTitleKindContext value={kind}>
      <TooltipProvider>{children}</TooltipProvider>
    </ChatTitleKindContext>
  );
}

function row(id: string): AgentRow {
  return { id, title: `Sub ${id}`, activity: false, hostId: "host-1" };
}

function stopDialog(agents: ReadonlyArray<AgentRow>): ReactNode {
  return (
    <StopChildrenDialog
      open
      onOpenChange={() => undefined}
      agents={agents}
      onStopAll={() => undefined}
      onStopOnlyThis={() => undefined}
    />
  );
}

describe("<StopChildrenDialog />", () => {
  it.each(KINDS)("names a %s tile's chat as %s", (kind, noun) => {
    render(inTile(kind, stopDialog([row("a"), row("b")])));
    expect(screen.getByRole("dialog").textContent).toContain(
      `This ${noun} started 2 workers that are still running.`,
    );
    expect(
      screen.getByRole("button", { name: `Stop only this ${noun}` }),
    ).toBeTruthy();
  });

  it("says the singular, and counts the bot itself in what Stop all stops", () => {
    render(inTile("bot", stopDialog([row("a")])));
    expect(screen.getByRole("dialog").textContent).toContain(
      "This bot started 1 worker that is still running.",
    );
    expect(screen.getByText("Stop 1 worker too?")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop all 2" })).toBeTruthy();
  });

  it("says agent outside any chat tile", () => {
    render(<TooltipProvider>{stopDialog([row("a")])}</TooltipProvider>);
    expect(
      screen.getByRole("button", { name: "Stop only this agent" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /^Stop only this (bot|thread)$/ }),
    ).toBeNull();
  });
});

describe("<SteerSettingsConflictDialog />", () => {
  function steer(kind: ChatTitleKind | null): ReactNode {
    const dialog = (
      <SteerSettingsConflictDialog
        open
        onOpenChange={vi.fn()}
        onRestart={vi.fn()}
        onWait={null}
        agentSwitch={null}
        reasons={["harness", "images"]}
        changed={[]}
        waiting={null}
      />
    );
    return kind === null ? dialog : inTile(kind, dialog);
  }

  it.each(KINDS)("names a %s tile's chat as %s", (kind, noun) => {
    render(steer(kind));
    const text = screen.getByRole("dialog").textContent;
    expect(text).toContain(
      `This ${noun} can't take a message while its turn is running.`,
    );
    expect(text).toContain(
      `This ${noun} can't take images while its turn is running.`,
    );
  });

  it("says agent outside any chat tile, and never a bot or thread", () => {
    render(steer(null));
    const text = screen.getByRole("dialog").textContent;
    expect(text).toContain(
      "This agent can't take a message while its turn is running.",
    );
    expect(text).not.toMatch(/^.*This (bot|thread) can't take/);
  });
});

describe("<InterviewForkActions />", () => {
  async function tooltip(kind: ChatTitleKind | null): Promise<string> {
    const actions = (
      <InterviewForkActions onFork={vi.fn()} disabled={false} display="icons" />
    );
    render(
      kind === null ? (
        <TooltipProvider>{actions}</TooltipProvider>
      ) : (
        inTile(kind, actions)
      ),
    );
    const user = userEvent.setup({ delay: null });
    await user.hover(screen.getByRole("button", { name: "Cross question" }));
    const tips = await screen.findAllByRole("tooltip");
    return tips.map((tip) => tip.textContent).join("\n");
  }

  it.each([
    ["agent", "worker"],
    ["chat", "agent"],
  ] as const)(
    "names a %s tile's chat as %s in the fork tooltip",
    async (kind, noun) => {
      expect(await tooltip(kind)).toContain(
        `Ask about this question in a fork that uses this ${noun}'s folder`,
      );
    },
  );

  it.each([
    ["bot", "bot"],
    ["thread", "thread"],
  ] as const)(
    "asks about a question in a %s tile's thread",
    async (kind, _noun) => {
      const text = await tooltip(kind);
      expect(text).toBe("Ask about this question");
      expect(text).not.toContain("Fork on this");
    },
  );

  it("says agent outside any chat tile", async () => {
    const text = await tooltip(null);
    expect(text).toContain(
      "Ask about this question in a fork that uses this agent's folder",
    );
    expect(text).not.toMatch(/uses this (bot|thread)'s folder/);
  });
});
