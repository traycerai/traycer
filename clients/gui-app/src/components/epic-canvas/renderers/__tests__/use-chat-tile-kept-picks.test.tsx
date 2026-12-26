import { act, cleanup, render } from "@testing-library/react";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeptSurface } from "@/components/epic-tabs/__tests__/kept-surface-fixture";
import { harnessRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  useKeptPicksStore,
  type KeptAgent,
} from "@/stores/composer/kept-picks-store";
import { useChatTileKeptPicks } from "../use-chat-tile-kept-picks";

const CHAT = { epicId: "task-1", chatId: "chat-1", hostId: "host-1" };
const OWN: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet",
  permissionMode: "auto",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};
const PICKED: KeptAgent = {
  harnessId: "codex",
  profileId: null,
  model: "gpt",
  reasoningEffort: null,
  serviceTier: null,
  ultracode: false,
};
const CATALOG = [
  harnessRow("codex", { supportedPermissionModes: ["full_access", "auto"] }),
];

/** Called by every draw of the tile, with the agent it is to pick again. */
const drawnWith = vi.fn<(repick: KeptAgent | null) => void>();

function Tile(): ReactNode {
  const { repick } = useChatTileKeptPicks({
    chat: CHAT,
    own: OWN,
    keeps: false,
    autoLate: false,
    harnesses: CATALOG,
  });
  drawnWith(repick);
  return null;
}

/** One element, so that only what the tile reads itself draws it. */
const TILE = <Tile />;

function surface(visible: boolean) {
  return (
    <KeptSurface visible={visible} focused={visible}>
      {TILE}
    </KeptSurface>
  );
}

function pickAnAgent(): void {
  act(() => {
    useKeptPicksStore
      .getState()
      .keep(
        { ...CHAT, userId: null },
        { agent: PICKED, permissionMode: null },
        OWN,
        null,
      );
  });
}

beforeEach(() => {
  drawnWith.mockClear();
});
afterEach(() => {
  cleanup();
  useKeptPicksStore.setState({ byChat: {}, parked: [] });
});

describe("an agent picked over a chat's copy", () => {
  it("is not picked again in the live chat while that is behind the screen, and is when it shows", () => {
    pickAnAgent();
    const view = render(surface(false));
    expect(drawnWith).toHaveBeenLastCalledWith(null);

    view.rerender(surface(true));
    expect(drawnWith).toHaveBeenLastCalledWith(PICKED);

    view.rerender(surface(false));
    expect(drawnWith).toHaveBeenLastCalledWith(null);
  });

  it("draws the tile at a switch only while a pick is kept", () => {
    const view = render(surface(true));
    drawnWith.mockClear();
    view.rerender(surface(false));
    view.rerender(surface(true));
    expect(drawnWith).not.toHaveBeenCalled();

    pickAnAgent();
    drawnWith.mockClear();
    view.rerender(surface(false));
    expect(drawnWith).toHaveBeenCalledTimes(1);
  });
});
