/**
 * The chat marks in the agent hover card: a chat agent's name is led by the
 * bot's saved mascot, the thread mark or the worker mark, in the plain label,
 * the label with roles or a caller's content, and the host card's header. A
 * terminal agent's name is not led by any. The task is the real open task in
 * the registry; the host projection and the host section (sandbox and task
 * host reads) are stubbed.
 */
const projection = vi.hoisted(() => ({ value: null as object | null }));
vi.mock("@/hooks/epic/use-agent-host-projection", () => ({
  useAgentHostProjection: () => projection.value,
}));
vi.mock("@/components/epic-canvas/sidebar/agent-host-section", () => ({
  AgentHostSection: () => <span data-testid="host-section" />,
}));

import {
  cleanup,
  render,
  screen,
  within,
  type RenderResult,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RoleClaim } from "@traycer/protocol/persistence/epic/role-claims";
import type { WorktreeBindingOwnerKind } from "@traycer/protocol/host/worktree-schemas";
import { AgentHoverTooltip } from "@/components/epic-canvas/sidebar/agent-hover-tooltip";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  BOT_ID,
  BOT_MARK,
  expectSavedLook,
  markCounts,
  MARK_HOST_ID,
  NO_MARK,
  THREAD_ID,
  THREAD_MARK,
  warmMarkTask,
  WORKER_ID,
  WORKER_MARK,
  type MarkCounts,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";

const EPIC_ID = "epic-hover-marks";

const CLAIM: RoleClaim = {
  claimId: "claim-1",
  role: "Edge owner",
  scope: "comm-graph edges",
  agentId: BOT_ID,
  userId: "user-1",
  claimedAt: 1,
};

afterEach(() => {
  cleanup();
  coolAllEpics();
  projection.value = null;
});

function renderHover(args: {
  readonly nodeId: string;
  readonly ownerKind: WorktreeBindingOwnerKind | null;
  readonly roleClaims: readonly RoleClaim[];
  readonly extra: boolean;
  readonly hostId: string | null;
}): RenderResult {
  warmMarkTask(EPIC_ID, MARK_HOST_ID);
  return render(
    <TooltipProvider>
      <AgentHoverTooltip
        trigger={<button type="button">Row</button>}
        epicId={EPIC_ID}
        nodeId={args.nodeId}
        nodeName="Agent name"
        hostId={args.hostId}
        ownerHostUnreachable={false}
        ownerKind={args.ownerKind}
        roleClaims={args.roleClaims}
        extraContent={
          args.extra ? <span data-testid="caller-extra">Working</span> : null
        }
        side="top"
      />
    </TooltipProvider>,
  );
}

async function openTooltip(): Promise<HTMLElement> {
  await userEvent.hover(screen.getByRole("button", { name: "Row" }));
  return screen.findByRole("tooltip");
}

const CHATS: ReadonlyArray<readonly [string, string, MarkCounts]> = [
  ["a bot", BOT_ID, BOT_MARK],
  ["a thread", THREAD_ID, THREAD_MARK],
  ["a worker", WORKER_ID, WORKER_MARK],
];

describe("the fallback label", () => {
  it.each(CHATS)("leads %s's name with its mark", async (_name, id, mark) => {
    renderHover({
      nodeId: id,
      ownerKind: "chat",
      roleClaims: [],
      extra: false,
      hostId: null,
    });

    const label = await openTooltip();

    expect(markCounts(label)).toEqual(mark);
    expect(label.textContent).toBe("Agent name");
  });

  it("draws the bot's saved look", async () => {
    renderHover({
      nodeId: BOT_ID,
      ownerKind: "chat",
      roleClaims: [],
      extra: false,
      hostId: null,
    });

    expectSavedLook(await openTooltip(), 12);
  });

  it("keeps the mark above the roles and the caller's content", async () => {
    renderHover({
      nodeId: THREAD_ID,
      ownerKind: "chat",
      roleClaims: [CLAIM],
      extra: true,
      hostId: null,
    });

    const label = await openTooltip();

    expect(markCounts(label)).toEqual(THREAD_MARK);
    expect(within(label).getByText("Agent name")).toBeTruthy();
    expect(within(label).getByTestId("caller-extra")).toBeTruthy();
    expect(label.textContent).toContain("Edge owner");
  });

  it("draws no chat mark for a terminal agent", async () => {
    renderHover({
      nodeId: BOT_ID,
      ownerKind: "terminal-agent",
      roleClaims: [CLAIM],
      extra: false,
      hostId: null,
    });

    const label = await openTooltip();

    expect(markCounts(label)).toEqual(NO_MARK);
    expect(label.textContent).toContain("Agent name");
  });
});

describe("the host card's header", () => {
  async function openCard(
    nodeId: string,
    ownerKind: WorktreeBindingOwnerKind,
  ): Promise<HTMLElement> {
    projection.value = { kind: "task", host: {} };
    renderHover({
      nodeId,
      ownerKind,
      roleClaims: [],
      extra: false,
      hostId: MARK_HOST_ID,
    });
    await userEvent.hover(screen.getByRole("button", { name: "Row" }));
    return screen.findByRole("dialog", { name: "Agent name" });
  }

  it.each(CHATS)("leads %s's name with its mark", async (_name, id, mark) => {
    const card = await openCard(id, "chat");

    expect(markCounts(card)).toEqual(mark);
    expect(within(card).getByTestId("host-section")).toBeTruthy();
  });

  it("draws the bot's saved look", async () => {
    expectSavedLook(await openCard(BOT_ID, "chat"), 14);
  });

  it("draws no chat mark for a terminal agent", async () => {
    expect(markCounts(await openCard(BOT_ID, "terminal-agent"))).toEqual(
      NO_MARK,
    );
  });
});
