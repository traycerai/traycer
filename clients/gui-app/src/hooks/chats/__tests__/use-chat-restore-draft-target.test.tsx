import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDestination } from "@traycer-clients/shared/opening-chat-draft";
import {
  ChatOpeningDraftGateContext,
  RestoredComposerContext,
  type ChatOpeningDraftGate,
  type RestoredComposerOwner,
} from "@/components/chat/composer/restored-chat-composer-context";
import { useChatRestoreDraftTarget } from "@/hooks/chats/use-chat-restore-draft-target";
import {
  OpeningDraftEditor,
  type BoundRestoredChatDraft,
} from "@/lib/composer/restored-chat-draft";
import type { StartupChatTile } from "@/lib/composer/startup-keys";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { ownsOpeningDraftRow } from "@traycer-clients/shared/opening-chat-draft";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";

/**
 * Where a restored prompt lands is where the tile's own composer writes, and
 * the answer is asked when the restore lands. A restored editor that is still
 * opening, refused, held off its live slot, or has lost its account or tab
 * takes no restore at all: the target answers `null` and the restorers wait.
 */
const HOST = "host-target";
const TILE: StartupChatTile = {
  epicId: "epic-target",
  chatId: "chat-target",
  viewTabId: "view-target",
  tileInstanceId: "tile-target",
};
const SCOPE: DraftDestination = {
  accountId: "account-target",
  environmentId: null,
  hostId: HOST,
  epicId: TILE.epicId,
  chatId: TILE.chatId,
  ownerUserId: "account-target",
};
const PLAIN = { epicId: TILE.epicId, chatId: TILE.chatId };
const EMPTY_DOC: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

function openingEditor(baseDraftId: string | null): OpeningDraftEditor {
  return new OpeningDraftEditor({
    scope: SCOPE,
    initial: {
      epoch: "epoch-1",
      draftId: "opening-1",
      baseDraftId,
      baseToken: null,
      separate: false,
      unverified: false,
      sequence: 0,
      edited: false,
      text: "",
      selection: null,
    },
    unsaved: false,
    save: vi.fn(() => Promise.resolve(true)),
    finish: vi.fn(() => Promise.resolve({ kind: "conflict" as const })),
  });
}

function binding(input: {
  readonly opening: OpeningDraftEditor | undefined;
  readonly hostId?: string;
  readonly tile?: StartupChatTile;
  readonly canRetain?: () => boolean;
  readonly mayConfirm?: () => boolean;
}): BoundRestoredChatDraft {
  return {
    tile: input.tile ?? TILE,
    hostId: input.hostId ?? HOST,
    opening: input.opening,
    canRetain: input.canRetain ?? (() => true),
    mayConfirm: input.mayConfirm ?? (() => true),
    mayEdit: () => true,
  };
}

function owner(
  bound: BoundRestoredChatDraft,
  state: {
    readonly pending?: boolean;
    readonly refused?: boolean;
    readonly acceptsLiveSlot?: boolean;
  },
): RestoredComposerOwner {
  return {
    binding: bound,
    acceptsLiveSlot: state.acceptsLiveSlot ?? true,
    pending: state.pending ?? false,
    refused: state.refused ?? false,
    dock: null,
    dockRows: null,
    update: () => undefined,
    clear: () => undefined,
    settle: () => undefined,
  };
}

function resolveTarget(
  restored: RestoredComposerOwner | null,
  servingHostId: string | undefined,
  gate: ChatOpeningDraftGate | null,
  composerWritable: () => boolean,
) {
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <ChatOpeningDraftGateContext value={gate}>
      <RestoredComposerContext value={restored}>
        {children}
      </RestoredComposerContext>
    </ChatOpeningDraftGateContext>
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

function resolveWith(
  restored: RestoredComposerOwner | null,
  servingHostId: string | undefined,
  gate: ChatOpeningDraftGate | null,
) {
  return resolveTarget(restored, servingHostId, gate, () => true);
}

function gateOf(
  overrides: Partial<ChatOpeningDraftGate>,
): ChatOpeningDraftGate {
  return {
    tile: TILE,
    hostId: HOST,
    writable: true,
    mayWrite: () => true,
    ...overrides,
  };
}

afterEach(() => {
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
});

describe("useChatRestoreDraftTarget: a chat opening's gate", () => {
  it("is the plain address when a writable gate has no restored owner", () => {
    expect(resolveWith(null, HOST, gateOf({})).resolve()).toEqual(PLAIN);
  });

  it("waits (null) while the opening's writer has not answered, is held or lost its lifetime, even with no owner", () => {
    expect(
      resolveWith(null, HOST, gateOf({ writable: false })).resolve(),
    ).toBeNull();
  });

  it("waits when the gate's tile is not this tile", () => {
    const other = gateOf({ tile: { ...TILE, tileInstanceId: "another-tile" } });
    expect(resolveWith(null, HOST, other).resolve()).toBeNull();
  });

  it("waits when the gate's host is not the tab host or the serving host", () => {
    expect(
      resolveWith(null, HOST, gateOf({ hostId: "elsewhere" })).resolve(),
    ).toBeNull();
    expect(resolveWith(null, "elsewhere", gateOf({})).resolve()).toBeNull();
  });

  it("a closed gate wins over a confirmed owner: nothing lands in the plain row", () => {
    const confirmed = owner(binding({ opening: openingEditor(null) }), {});
    expect(
      resolveWith(confirmed, HOST, gateOf({ writable: false })).resolve(),
    ).toBeNull();
  });
});

describe("useChatRestoreDraftTarget: the composer's live writable state", () => {
  it("waits when the tile's composer takes no input, with or without a restored owner", () => {
    expect(
      resolveTarget(null, HOST, gateOf({}), () => false).resolve(),
    ).toBeNull();
    const confirmed = owner(binding({ opening: openingEditor(null) }), {});
    expect(
      resolveTarget(confirmed, HOST, null, () => false).resolve(),
    ).toBeNull();
  });

  it("rechecks the writable signal at every resolve, not at render", () => {
    let writable = true;
    const target = resolveTarget(null, HOST, null, () => writable);
    expect(target.resolve()).toEqual(PLAIN);

    writable = false;
    expect(target.resolve()).toBeNull();
  });

  it("rechecks the gate's write permit at every resolve", () => {
    let mayWrite = true;
    const target = resolveTarget(
      null,
      HOST,
      gateOf({ mayWrite: () => mayWrite }),
      () => true,
    );
    expect(target.resolve()).toEqual(PLAIN);

    mayWrite = false;
    expect(target.resolve()).toBeNull();
  });

  it("waits once the restored editor may no longer confirm", () => {
    let confirms = true;
    const target = resolveTarget(
      owner(
        binding({ opening: openingEditor(null), mayConfirm: () => confirms }),
        {},
      ),
      HOST,
      null,
      () => true,
    );
    expect(target.resolve()).not.toBeNull();

    confirms = false;
    expect(target.resolve()).toBeNull();
  });
});

describe("useChatRestoreDraftTarget: a restored owner", () => {
  it("is the plain chat address where no restored editor owns the tile", () => {
    expect(resolveWith(null, HOST, null).resolve()).toEqual(PLAIN);
  });

  it("waits (null) when the restored editor belongs to another tile", () => {
    const other = binding({
      opening: openingEditor(null),
      tile: { ...TILE, tileInstanceId: "another-tile" },
    });
    expect(resolveWith(owner(other, {}), HOST, null).resolve()).toBeNull();
  });

  it.each([
    ["still opening (pending)", { pending: true }],
    ["refused", { refused: true }],
    ["held off the live slot", { acceptsLiveSlot: false }],
  ])("waits (null) while the restored editor is %s", (_name, state) => {
    const target = resolveWith(
      owner(binding({ opening: openingEditor(null) }), state),
      HOST,
      null,
    );
    expect(target.resolve()).toBeNull();
  });

  it("waits when the editor's host is not the tab host or not the serving host", () => {
    const foreign = binding({
      opening: openingEditor(null),
      hostId: "elsewhere",
    });
    expect(resolveWith(owner(foreign, {}), HOST, null).resolve()).toBeNull();
    const local = owner(binding({ opening: openingEditor(null) }), {});
    expect(resolveWith(local, "elsewhere", null).resolve()).toBeNull();
  });

  it("is the plain address for a confirmed editor with no private writer while its lifetime holds, and waits once it lapses", () => {
    let retained = true;
    const target = resolveWith(
      owner(binding({ opening: undefined, mayConfirm: () => retained }), {}),
      HOST,
      null,
    );
    expect(target.resolve()).toEqual(PLAIN);

    retained = false;
    expect(target.resolve()).toBeNull();
  });

  it("waits once the opening's binding can no longer be retained (account switch, tab closed)", () => {
    let retained = true;
    const target = resolveWith(
      owner(
        binding({
          opening: openingEditor(null),
          mayConfirm: () => retained,
        }),
        {},
      ),
      HOST,
      null,
    );
    expect(target.resolve()).not.toBeNull();

    retained = false;
    expect(target.resolve()).toBeNull();
  });
});

describe("useChatRestoreDraftTarget: the opening's slot is read when asked", () => {
  it("follows the drafts between reads: ordinary, then isolated once a private row exists, then ordinary again", () => {
    const opening = openingEditor(null);
    const target = resolveWith(owner(binding({ opening }), {}), HOST, null);

    const before = target.resolve();
    expect(before?.destination?.isolated).toBe(false);

    // An isolated row, empty or not, wins whatever the ordinary slot holds.
    useComposerDraftStore
      .getState()
      .replaceDraft(opening.isolated, EMPTY_DOC, null);
    expect(target.resolve()).toEqual(opening.isolated);

    useComposerDraftStore.setState({ drafts: {} });
    expect(target.resolve()).toEqual(before);
  });

  it("answers ordinary only while the slot's own row proves it, and isolated once another destination's row sits there", () => {
    const opening = openingEditor("row-that-was-the-base");
    const target = resolveWith(owner(binding({ opening }), {}), HOST, null);
    const ordinary: ChatDraftAddress = {
      ...PLAIN,
      destination: {
        id: opening.isolated.destination?.id ?? "",
        isolated: false,
      },
    };

    // A non-null base with no row is ambiguous.
    expect(target.resolve()).toEqual(opening.isolated);

    // The opening's own row, stamped for its destination, proves the slot.
    useComposerDraftStore
      .getState()
      .replaceDraft(ordinary, MESSAGE_CONTENT, null);
    const own = readComposerDraftSnapshot(ordinary);
    expect(own.draftDestinationId).toBe(ordinary.destination?.id);
    expect(ownsOpeningDraftRow(SCOPE, own)).toBe(true);
    expect(target.resolve()).toEqual(ordinary);

    // A row another destination wrote there is not the opening's.
    useComposerDraftStore.setState({ drafts: {} });
    useComposerDraftStore.getState().replaceDraft(
      {
        ...PLAIN,
        destination: { id: "another-destination", isolated: false },
      },
      MESSAGE_CONTENT,
      null,
    );
    expect(target.resolve()).toEqual(opening.isolated);
  });
});
