import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import {
  RestoredComposerContext,
  type RestoredComposerOwner,
} from "@/components/chat/composer/restored-chat-composer-context";
import { useChatRestoreDraftTarget } from "@/hooks/chats/use-chat-restore-draft-target";
import type { BoundRestoredChatDraft } from "@/lib/composer/restored-chat-draft";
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
  readonly mayConfirm: () => boolean;
}): BoundRestoredChatDraft {
  return {
    tile: input.tile,
    hostId: input.hostId,
    canRetain: () => true,
    mayConfirm: input.mayConfirm,
    mayEdit: () => true,
  };
}

function confirmedBinding(
  overrides: Partial<Parameters<typeof binding>[0]>,
): BoundRestoredChatDraft {
  return binding({
    hostId: HOST,
    tile: TILE,
    mayConfirm: () => true,
    ...overrides,
  });
}

function owner(
  bound: BoundRestoredChatDraft,
  state: Partial<
    Pick<RestoredComposerOwner, "pending" | "refused" | "acceptsLiveSlot">
  >,
): RestoredComposerOwner {
  return {
    binding: bound,
    acceptsLiveSlot: true,
    pending: false,
    refused: false,
    dock: null,
    dockRows: null,
    lowerRowsDrawn: () => undefined,
    update: () => undefined,
    clear: () => undefined,
    settle: () => undefined,
    ...state,
  };
}

function resolveTarget(
  restored: RestoredComposerOwner | null,
  servingHostId: string | undefined,
  composerWritable: () => boolean,
) {
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <RestoredComposerContext value={restored}>
      {children}
    </RestoredComposerContext>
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

describe("useChatRestoreDraftTarget: a restored owner", () => {
  it("is the plain chat address for a confirmed editor of this tile and host", () => {
    expect(
      resolveTarget(
        owner(confirmedBinding({}), {}),
        HOST,
        () => true,
      ).resolve(),
    ).toEqual(PLAIN);
  });

  it.each([
    ["still pending", { pending: true }],
    ["refused", { refused: true }],
    ["held off the live slot", { acceptsLiveSlot: false }],
  ])("waits while the restored editor is %s", (_name, state) => {
    const target = resolveTarget(
      owner(confirmedBinding({}), state),
      HOST,
      () => true,
    );
    expect(target.resolve()).toBeNull();
  });

  it("waits when the restored editor belongs to another tile", () => {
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

  it("waits once the restored editor may no longer confirm, checked at every resolve", () => {
    let confirms = true;
    const target = resolveTarget(
      owner(confirmedBinding({ mayConfirm: () => confirms }), {}),
      HOST,
      () => true,
    );
    expect(target.resolve()).toEqual(PLAIN);

    confirms = false;
    expect(target.resolve()).toBeNull();
  });
});
