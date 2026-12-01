import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

const navigation = vi.hoisted(() => ({
  openTile: vi.fn<(intent: TileOpenIntent) => void>(),
}));
const openRef = vi.hoisted(() => ({
  value: { id: "agent-1", instanceId: "inst-1", type: "chat" },
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: navigation.openTile }),
}));

vi.mock("@/hooks/epic/use-epic-agent-open-ref", () => ({
  useEpicAgentOpenRef:
    (input: { readonly nodeId: string; readonly name: string }) => () =>
      input.nodeId === openRef.value.id
        ? openRef.value
        : {
            id: input.nodeId,
            instanceId: "inst-legacy",
            type: "chat",
            name: input.name,
            hostId: "host-1",
          },
}));

vi.mock("@/components/ui/tooltip-wrapper", () => ({
  TooltipWrapper: (props: { readonly children: ReactNode }) => props.children,
}));

vi.mock("@/lib/epic-selectors", () => ({
  useEpicArtifactRecords: () => [
    { id: "agent-1", type: "chat", name: "Planner" },
    { id: "tui-9", type: "chat", name: "Reviewer" },
  ],
  useEpicAgentRoleClaimsByAgentId: () => ({}),
  useOpenEpicId: () => "epic-1",
  useEpicChatHarnessId: () => null,
}));

import { AgentReferenceChip } from "@/components/chat/agent-reference-chip";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { createLegacyMentionAttachment } from "@/lib/composer/mentions/legacy";
import { mentionAttachmentFromAttrs } from "@/lib/composer/tiptap-json-content";

afterEach(() => {
  cleanup();
  navigation.openTile.mockClear();
});

/**
 * `EpicSessionGate` only checks for a non-null handle - the mocked
 * `@/lib/epic-selectors` above is what actually reads from it - so an empty
 * stand-in with a host on the liveness map is enough to route through
 * `ResolvedAgentReferenceChip` instead of the id-as-written fallback.
 */
function handle(): OpenEpicStoreHandle {
  const value = {} as OpenEpicStoreHandle;
  handleHostIds.set(value, "host-1");
  return value;
}

function renderChip(props: { agentId: string; display: "text" | "code" }) {
  return render(
    <EpicSessionContext value={handle()}>
      <AgentReferenceChip agentId={props.agentId} display={props.display} />
    </EpicSessionContext>,
  );
}

describe("agent reference chip", () => {
  it("opens the agent with an explicit gesture", () => {
    renderChip({ agentId: "agent-1", display: "text" });

    fireEvent.click(screen.getByRole("button"));

    // A chip is a button: there is no double-click on it to promote a preview,
    // so `single` would leave the tile evictable by the next preview.
    expect(navigation.openTile).toHaveBeenCalledWith(
      expect.objectContaining({
        node: openRef.value,
        target: { epicId: "epic-1" },
        gesture: "explicit",
        dedupe: true,
      }),
      "user",
    );
  });

  it("opens a middle-click in the background, which only auxclick carries", () => {
    renderChip({ agentId: "agent-1", display: "text" });

    // The browser dispatches `auxclick` for the middle button and no `click`,
    // so an onClick-only chip would never see `modifiers.middle`.
    fireEvent(
      screen.getByRole("button"),
      new MouseEvent("auxclick", {
        bubbles: true,
        cancelable: true,
        button: 1,
      }),
    );

    expect(navigation.openTile.mock.calls[0]?.[0].modifiers?.middle).toBe(true);
  });

  it("opens the chat a terminal-agent token resolves to", () => {
    const attachment = createLegacyMentionAttachment(
      "terminal-agent:epic-1/tui-9",
    );
    if (!("chatId" in attachment) || attachment.chatId === null) {
      throw new Error("expected a chat id");
    }
    renderChip({ agentId: attachment.chatId, display: "text" });

    fireEvent.click(screen.getByRole("button"));

    expect(navigation.openTile.mock.calls).toMatchObject([
      [
        {
          node: { id: "tui-9", type: "chat" },
          target: { epicId: "epic-1" },
          gesture: "explicit",
        },
        "user",
      ],
    ]);
  });

  it("opens the chat a JSON terminal-agent mention resolves to", () => {
    const attachment = mentionAttachmentFromAttrs({
      contextType: "terminal-agent",
      epicId: "epic-1",
      id: "tui-9",
    });
    if (
      attachment === null ||
      !("chatId" in attachment) ||
      attachment.chatId === null
    ) {
      throw new Error("expected a chat mention");
    }
    renderChip({ agentId: attachment.chatId, display: "text" });

    fireEvent.click(screen.getByRole("button"));

    expect(navigation.openTile.mock.calls).toMatchObject([
      [
        { node: { id: "tui-9", type: "chat" }, target: { epicId: "epic-1" } },
        "user",
      ],
    ]);
  });

  it("leaves a right-click to the context menu", () => {
    renderChip({ agentId: "agent-1", display: "text" });

    fireEvent(
      screen.getByRole("button"),
      new MouseEvent("auxclick", {
        bubbles: true,
        cancelable: true,
        button: 2,
      }),
    );

    expect(navigation.openTile).not.toHaveBeenCalled();
  });
});
