import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { A2APeerPicture } from "@/components/chat/segments/a2a-peer-picture";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { BotMascot } from "@/components/task-bots/bot-mascot";

const OTHER_EPIC = "epic-peer-other";
const CLOSED_EPIC = "epic-peer-closed";
const HOST = "host-a";
const SAVED_LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "cat" },
  color: "#e5484d",
};

const MASCOT_SVG = 'svg[data-slot="bot-mascot"]';

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function openOtherTask(): void {
  warmEpic(OTHER_EPIC, [
    chatProjection("bot", {
      chatKind: "bot",
      hostId: HOST,
      appearance: SAVED_LOOK,
    }),
    chatProjection("thread", {
      chatKind: "thread",
      threadOf: "bot",
      hostId: HOST,
    }),
    chatProjection("worker", {
      chatKind: "agent",
      parentId: "bot",
      hostId: HOST,
    }),
  ]);
}

function renderPicture(
  epicId: string,
  agentId: string,
  bot: { readonly botId: string; readonly title: string } | null,
): void {
  render(
    <A2APeerPicture
      peer={{ epicId, agentId, hostId: HOST, bot }}
      glyphClassName="text-info"
    />,
  );
}

function expectGlyph(): void {
  const glyph = screen
    .getByTestId("a2a-peer-picture")
    .querySelector("svg.lucide-bot");
  expect(glyph).not.toBeNull();
  expect(glyph?.getAttribute("class")).toContain("text-info");
  expect(document.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
  expect(screen.queryByTestId("thread-mark")).toBeNull();
  expect(screen.queryByTestId("worker-mark")).toBeNull();
}

describe("an agent message card's peer in another open task", () => {
  it("draws a bot's mascot in its saved look", () => {
    openOtherTask();
    renderPicture(OTHER_EPIC, "bot", null);
    const mascot = screen.getByTestId("bot-mascot-bot");
    const drawn = mascot.querySelector(MASCOT_SVG)?.outerHTML;
    cleanup();
    render(<BotMascot chatId="bot" appearance={SAVED_LOOK} taskId={null} />);
    expect(drawn).toBe(
      screen.getByTestId("bot-mascot-bot").querySelector(MASCOT_SVG)?.outerHTML,
    );
  });

  it("draws a thread's mark", () => {
    openOtherTask();
    renderPicture(OTHER_EPIC, "thread", null);
    expect(screen.queryByTestId("thread-mark")).not.toBeNull();
  });

  it("draws a worker's mark", () => {
    openOtherTask();
    renderPicture(OTHER_EPIC, "worker", null);
    expect(screen.queryByTestId("worker-mark")).not.toBeNull();
  });
});

describe("an agent message card's peer with no mark to draw", () => {
  it("keeps the agent glyph and its colour for a task not open here", () => {
    openOtherTask();
    renderPicture(CLOSED_EPIC, "bot", null);
    expectGlyph();
  });

  it("keeps the agent glyph for a standalone bot's peer, whatever chat shares its id", () => {
    openOtherTask();
    renderPicture(OTHER_EPIC, "bot", { botId: "standalone", title: "Helper" });
    expectGlyph();
  });
});
