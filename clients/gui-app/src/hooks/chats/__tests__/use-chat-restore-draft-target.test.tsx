import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import {
  OpeningComposerContext,
  type OpeningComposerOwner,
  type OpeningBinding,
} from "@/components/chat/composer/opening-chat-composer-context";
import { useChatRestoreDraftTarget } from "@/hooks/chats/use-chat-restore-draft-target";
import type { StartupChatTile } from "@/lib/composer/startup-keys";

/**
 * Where a restored prompt lands is where the tile's own composer writes, and
 * the answer is asked when the restore lands. A restored editor that is still
 * pending, refused, held off its live slot, or has lost its account, host or
 * tab takes no restore at all: the target answers `null` and the restorers
 * wait.
 */
const HOST = "host-target";
const TILE: StartupChatTile = {
  epicId: "epic-target",
  chatId: "chat-target",
  viewTabId: "view-target",
  tileInstanceId: "tile-target",
};
const PLAIN = { epicId: TILE.epicId, chatId: TILE.chatId };

function binding(input: {
  readonly hostId: string;
  readonly tile: StartupChatTile;
}): OpeningBinding {
  return {
    tile: input.tile,
    hostId: input.hostId,
  };
}

function confirmedBinding(
  overrides: Partial<Parameters<typeof binding>[0]>,
): OpeningBinding {
  return binding({
    hostId: HOST,
    tile: TILE,
    ...overrides,
  });
}

function owner(
  bound: OpeningBinding,
  state: Partial<Pick<OpeningComposerOwner, "acceptsLiveSlot">>,
): OpeningComposerOwner {
  return {
    binding: bound,
    acceptsLiveSlot: true,
    dock: null,
    dockRows: null,
    lowerRowsDrawn: () => undefined,
    update: () => undefined,
    clear: () => undefined,
    ...state,
  };
}

function resolveTarget(
  restored: OpeningComposerOwner | null,
  servingHostId: string | undefined,
  composerWritable: () => boolean,
) {
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <OpeningComposerContext value={restored}>{children}</OpeningComposerContext>
  );
  return renderHook(
    () =>
      useChatRestoreDraftTarget({
        tile: TILE,
        tabHostId: HOST,
        servingHostId,
        composerWritable,
      }),
    { wrapper },
  ).result.current;
}

describe("useChatRestoreDraftTarget: no restored editor", () => {
  it("is the tile's plain chat address while its composer takes input", () => {
    expect(resolveTarget(null, HOST, () => true).resolve()).toEqual(PLAIN);
  });

  it("waits when the tile's composer takes no input", () => {
    expect(resolveTarget(null, HOST, () => false).resolve()).toBeNull();
  });

  it("rechecks the writable signal at every resolve, not at render", () => {
    let writable = true;
    const target = resolveTarget(null, HOST, () => writable);
    expect(target.resolve()).toEqual(PLAIN);

    writable = false;
    expect(target.resolve()).toBeNull();
  });
});

describe("useChatRestoreDraftTarget: a new task opening", () => {
  it("is the plain chat address for a confirmed editor of this tile and host", () => {
    expect(
      resolveTarget(
        owner(confirmedBinding({}), {}),
        HOST,
        () => true,
      ).resolve(),
    ).toEqual(PLAIN);
  });

  it.each([["held off the live slot", { acceptsLiveSlot: false }]])(
    "waits while the opening editor is %s",
    (_name, state) => {
      const target = resolveTarget(
        owner(confirmedBinding({}), state),
        HOST,
        () => true,
      );
      expect(target.resolve()).toBeNull();
    },
  );

  it("waits when the opening editor belongs to another tile", () => {
    const other = confirmedBinding({
      tile: { ...TILE, tileInstanceId: "another-tile" },
    });
    expect(
      resolveTarget(owner(other, {}), HOST, () => true).resolve(),
    ).toBeNull();
  });

  it("waits when the editor's host is not the tab host or not the serving host", () => {
    const foreign = confirmedBinding({ hostId: "elsewhere" });
    expect(
      resolveTarget(owner(foreign, {}), HOST, () => true).resolve(),
    ).toBeNull();
    expect(
      resolveTarget(
        owner(confirmedBinding({}), {}),
        "elsewhere",
        () => true,
      ).resolve(),
    ).toBeNull();
  });

  it("waits when the tile's composer takes no input", () => {
    expect(
      resolveTarget(
        owner(confirmedBinding({}), {}),
        HOST,
        () => false,
      ).resolve(),
    ).toBeNull();
  });
});
