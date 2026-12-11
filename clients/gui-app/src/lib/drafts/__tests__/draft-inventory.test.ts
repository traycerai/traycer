import type { JsonContent } from "@traycer/protocol/common/registry";
import { afterEach, describe, expect, it } from "vitest";
import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";

import {
  draftInventoryOwnerHostIds,
  listDraftInventory,
  type DraftInventoryFilter,
  type DraftInventoryRow,
  type DraftInventoryScope,
} from "@/lib/drafts/draft-inventory";
import {
  bindNewChatDraftHost,
  unbindNewChatDraftHost,
} from "@/lib/drafts/draft-mirror-coordinator";
import { setLandingPlacementHostReader } from "@/lib/drafts/draft-local-edits";
import type { DraftState } from "@/stores/composer/composer-draft-store";
import type { NewConversationModalDraftPatch } from "@/stores/epics/new-conversation-modal-store";
import type {
  LandingDraftTab,
  LandingDraftWorkspaceSnapshot,
} from "@/stores/home/landing-draft-store";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";

const EMPTY_WORKSPACE: LandingDraftWorkspaceSnapshot = {
  folders: [],
  folderInfoByPath: {},
  primaryPath: null,
};

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

const EMPTY_DOC: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

/** A real draft with no derived text - the per-kind title fallback's case. */
const IMAGE_ONLY_DOC: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "imageAttachment", attrs: { hash: "abc" } }],
    },
  ],
};

function landingTab(
  overrides: Partial<LandingDraftTab> & { readonly id: string },
): LandingDraftTab {
  return {
    content: doc(`landing ${overrides.id}`),
    selection: null,
    lastTouchedAt: 1_000,
    settings: null,
    workspace: EMPTY_WORKSPACE,
    adoption: { state: "unadopted" },
    hostRevision: 0,
    generation: 1,
    syncedGeneration: 0,
    ownerHostId: null,
    origin: null,
    supersedes: null,
    publication: null,
    closed: false,
    returnedSandbox: null,
    accountFollowsDefault: false,
    namedHostId: null,
    ...overrides,
  };
}

function chatDraft(overrides: Partial<DraftState>): DraftState {
  return {
    content: doc("chat draft"),
    selection: null,
    browserAnnotations: [],
    resetEpoch: 0,
    revision: 1,
    draftId: "draft-chat",
    hostRevision: 1,
    lastTouchedAt: 2_000,
    generation: 1,
    syncedGeneration: 1,
    ownerHostId: "host-a",
    origin: "own",
    supersedes: null,
    publication: null,
    chatTitle: "Refactor the parser",
    epicTitle: "Parser work",
    ...overrides,
  };
}

function newChatPatch(
  overrides: Partial<NewConversationModalDraftPatch>,
): NewConversationModalDraftPatch {
  return {
    content: doc("new chat draft"),
    selection: null,
    settings: null,
    workspace: null,
    revision: 1,
    draftId: "draft-new-chat",
    hostRevision: 1,
    lastTouchedAt: 3_000,
    generation: 1,
    syncedGeneration: 1,
    epicTitle: "Parser work",
    ownerHostId: "host-a",
    ...overrides,
  };
}

const LANDING_SCOPE: DraftInventoryScope = {
  surface: "landing",
  activeDraftId: "landing-active",
};

function list(input: {
  readonly scope: DraftInventoryScope;
  readonly filter: DraftInventoryFilter;
  readonly landing?: ReadonlyArray<LandingDraftTab>;
  readonly composer?: Partial<Record<string, DraftState>>;
  readonly newChat?: Readonly<
    Record<string, NewConversationModalDraftPatch | undefined>
  >;
  readonly openChatDraftKeys?: ReadonlySet<string>;
  readonly liveSessionHostIds?: ReadonlySet<string>;
}): ReadonlyArray<DraftInventoryRow> {
  return listDraftInventory({
    scope: input.scope,
    filter: input.filter,
    landing: input.landing ?? [],
    composer: input.composer ?? {},
    newChat: input.newChat ?? {},
    openChatDraftKeys: input.openChatDraftKeys ?? new Set(),
    liveSessionHostIds: input.liveSessionHostIds ?? new Set(["host-a"]),
  });
}

afterEach(() => {
  setLandingPlacementHostReader(null);
});

describe("landing rows", () => {
  it("lists every non-empty draft but the one being edited", () => {
    const rows = list({
      scope: LANDING_SCOPE,
      filter: "current",
      landing: [
        landingTab({ id: "landing-active" }),
        landingTab({ id: "landing-kept" }),
        landingTab({ id: "landing-blank", content: EMPTY_DOC }),
      ],
    });
    expect(rows.map((row) => row.id)).toEqual(["landing-kept"]);
  });

  it("badges a draft still open in the tab strip", () => {
    const rows = list({
      scope: LANDING_SCOPE,
      filter: "current",
      landing: [
        landingTab({ id: "open-one" }),
        landingTab({ id: "put-away", closed: true }),
      ],
    });
    expect(Object.fromEntries(rows.map((row) => [row.id, row.open]))).toEqual({
      "open-one": true,
      "put-away": false,
    });
  });

  it("marks a replica and an own row adopted off the placement host foreign", () => {
    setLandingPlacementHostReader(() => "host-a");
    const rows = list({
      scope: LANDING_SCOPE,
      filter: "current",
      landing: [
        landingTab({ id: "mine", origin: "own" }),
        landingTab({ id: "replica", origin: "replica" }),
        landingTab({
          id: "elsewhere",
          origin: "own",
          adoption: { state: "adopted", hostId: "host-b" },
        }),
      ],
    });
    expect(
      Object.fromEntries(rows.map((row) => [row.id, row.foreign])),
    ).toEqual({ mine: false, replica: true, elsewhere: true });
  });

  it("carries the row's owner host", () => {
    const [row] = list({
      scope: LANDING_SCOPE,
      filter: "current",
      landing: [landingTab({ id: "adopted", ownerHostId: "host-b" })],
    });
    expect(row.ownerHostId).toBe("host-b");
  });
});

describe("chat rows", () => {
  // Chat rows carry no scope of their own any more (H01/H02: the control
  // that used to scope them to "this task" is gone) - they only ever show up
  // under `all`, from every epic, filtered on completeness and content alone.
  it("excludes incomplete rows and empty content, under `all`", () => {
    const rows = list({
      scope: LANDING_SCOPE,
      filter: "all",
      composer: {
        [chatDraftKey(epic1Chat("chat-sibling"))]: chatDraft({
          draftId: "draft-sibling",
        }),
        [chatDraftKey(epic1Chat("chat-unsynced"))]: chatDraft({
          draftId: null,
        }),
        // A key that names no task.
        "chat-no-epic": chatDraft({ draftId: "draft-no-epic" }),
        [chatDraftKey(epic1Chat("chat-blank"))]: chatDraft({
          draftId: "draft-blank",
          content: EMPTY_DOC,
        }),
      },
    });
    expect(rows.map((row) => row.id)).toEqual(["draft-sibling"]);
  });

  it("lists a draft kept under a pre-cloud chat id as its cloud id, leaving its draftId as written", () => {
    const writtenId = `${"t".repeat(36)}-phase-conversation`;
    const rows = list({
      scope: LANDING_SCOPE,
      filter: "all",
      composer: {
        [chatDraftKey(epic1Chat(writtenId))]: chatDraft({
          draftId: "draft-pre-cloud",
        }),
        [chatDraftKey(epic1Chat("chat-short"))]: chatDraft({
          draftId: "draft-short",
        }),
      },
    });

    expect(rows.find((row) => row.id === "draft-pre-cloud")).toMatchObject({
      chatId: cloudChatIdOf(writtenId),
    });
    expect(rows.find((row) => row.id === "draft-short")).toMatchObject({
      chatId: "chat-short",
    });
  });

  it("never lists a chat row under `current`, whatever epic it belongs to", () => {
    const composer = {
      [chatDraftKey(epic1Chat("chat-here"))]: chatDraft({
        draftId: "draft-here",
      }),
      [chatDraftKey({ epicId: "epic-2", chatId: "chat-there" })]: chatDraft({
        draftId: "draft-there",
      }),
    };
    expect(
      list({ scope: LANDING_SCOPE, filter: "current", composer }).map(
        (row) => row.id,
      ),
    ).toEqual([]);
    expect(
      new Set(
        list({ scope: LANDING_SCOPE, filter: "all", composer }).map(
          (row) => row.id,
        ),
      ),
    ).toEqual(new Set(["draft-here", "draft-there"]));
  });

  it("hides a row whose owner host has no draft mirror session", () => {
    const composer = {
      [chatDraftKey(epic1Chat("chat-live"))]: chatDraft({
        draftId: "draft-live",
        ownerHostId: "host-a",
      }),
      [chatDraftKey(epic1Chat("chat-gone"))]: chatDraft({
        draftId: "draft-gone",
        ownerHostId: "host-b",
      }),
      [chatDraftKey(epic1Chat("chat-unowned"))]: chatDraft({
        draftId: "draft-unowned",
        ownerHostId: null,
      }),
    };
    expect(
      list({ scope: LANDING_SCOPE, filter: "all", composer }).map(
        (row) => row.id,
      ),
    ).toEqual(["draft-live"]);
    expect(
      new Set(
        list({
          scope: LANDING_SCOPE,
          filter: "all",
          composer,
          liveSessionHostIds: new Set(["host-a", "host-b"]),
        }).map((row) => row.id),
      ),
    ).toEqual(new Set(["draft-live", "draft-gone"]));
  });

  it("badges an open chat and marks a replica foreign", () => {
    const rows = list({
      scope: LANDING_SCOPE,
      filter: "all",
      composer: {
        [chatDraftKey(epic1Chat("chat-open"))]: chatDraft({
          draftId: "draft-open",
        }),
        [chatDraftKey(epic1Chat("chat-closed"))]: chatDraft({
          draftId: "draft-closed",
        }),
        [chatDraftKey(epic1Chat("chat-replica"))]: chatDraft({
          draftId: "draft-replica",
          origin: "replica",
        }),
      },
      openChatDraftKeys: new Set([chatDraftKey(epic1Chat("chat-open"))]),
    });
    expect(
      Object.fromEntries(
        rows.map((row) => [row.id, { open: row.open, foreign: row.foreign }]),
      ),
    ).toEqual({
      "draft-open": { open: true, foreign: false },
      "draft-closed": { open: false, foreign: false },
      "draft-replica": { open: false, foreign: true },
    });
  });

  it("falls back to Chat / Task for a row no local composer has named", () => {
    const [row] = list({
      scope: LANDING_SCOPE,
      filter: "all",
      composer: {
        [chatDraftKey(epic1Chat("chat-remote"))]: chatDraft({
          draftId: "draft-remote",
          chatTitle: null,
          epicTitle: null,
        }),
      },
    });
    expect(row.kind).toBe("chat");
    expect(row).toMatchObject({ chatTitle: "Agent", epicTitle: "Task" });
  });
});

describe("new-chat rows", () => {
  // Same as chat rows: no scope epic to exclude by any more, so every
  // complete modal draft lists under `all`, from every epic, and none under
  // `current`.
  it("lists every epic's modal draft under `all`, and none under `current`", () => {
    const newChat = {
      "epic-1": newChatPatch({ draftId: "draft-here" }),
      "epic-2": newChatPatch({ draftId: "draft-there" }),
    };
    expect(
      list({ scope: LANDING_SCOPE, filter: "current", newChat }).map(
        (row) => row.id,
      ),
    ).toEqual([]);
    expect(
      new Set(
        list({ scope: LANDING_SCOPE, filter: "all", newChat }).map(
          (row) => row.id,
        ),
      ),
    ).toEqual(new Set(["draft-here", "draft-there"]));
  });

  it("drops a patch with no draft id and one with empty content", () => {
    const rows = list({
      scope: LANDING_SCOPE,
      filter: "all",
      newChat: {
        "epic-2": newChatPatch({ draftId: null }),
        "epic-3": newChatPatch({ draftId: "draft-blank", content: null }),
        "epic-4": newChatPatch({ draftId: "draft-empty", content: EMPTY_DOC }),
      },
    });
    expect(rows).toEqual([]);
  });

  it("falls back to the epic's bound mirror host, and hides a patch with neither", () => {
    bindNewChatDraftHost("epic-2", "host-a");
    try {
      const rows = list({
        scope: LANDING_SCOPE,
        filter: "all",
        newChat: {
          "epic-2": newChatPatch({
            draftId: "draft-bound",
            ownerHostId: null,
          }),
          "epic-3": newChatPatch({
            draftId: "draft-unbound",
            ownerHostId: null,
          }),
        },
      });
      expect(rows.map((row) => row.id)).toEqual(["draft-bound"]);
      expect(rows[0]?.ownerHostId).toBe("host-a");
    } finally {
      unbindNewChatDraftHost("epic-2", "host-a");
    }
  });

  it("is never open and never foreign", () => {
    const [row] = list({
      scope: LANDING_SCOPE,
      filter: "all",
      newChat: { "epic-1": newChatPatch({ draftId: "draft-modal" }) },
    });
    expect(row).toMatchObject({ open: false, foreign: false });
  });

  it("falls back to Task when no modal has recorded a title", () => {
    const [row] = list({
      scope: LANDING_SCOPE,
      filter: "all",
      newChat: {
        "epic-1": newChatPatch({ draftId: "draft-modal", epicTitle: null }),
      },
    });
    expect(row).toMatchObject({ epicTitle: "Task" });
  });
});

describe("filters and ordering", () => {
  it("lists landing rows only under `current` on the start page", () => {
    const input = {
      landing: [landingTab({ id: "landing-one" })],
      composer: {
        [chatDraftKey(epic1Chat("chat-one"))]: chatDraft({
          draftId: "draft-chat",
        }),
      },
      newChat: { "epic-1": newChatPatch({ draftId: "draft-modal" }) },
    };
    expect(
      list({ scope: LANDING_SCOPE, filter: "current", ...input }).map(
        (row) => row.kind,
      ),
    ).toEqual(["landing"]);
    expect(
      new Set(
        list({ scope: LANDING_SCOPE, filter: "all", ...input }).map(
          (row) => row.kind,
        ),
      ),
    ).toEqual(new Set(["landing", "chat", "new-chat"]));
  });

  it("sorts newest first, breaking ties by id", () => {
    const rows = list({
      scope: LANDING_SCOPE,
      filter: "all",
      landing: [
        landingTab({ id: "b-tied", lastTouchedAt: 500 }),
        landingTab({ id: "a-tied", lastTouchedAt: 500 }),
        landingTab({ id: "newest", lastTouchedAt: 900 }),
      ],
      composer: {
        [chatDraftKey(epic1Chat("chat-one"))]: chatDraft({
          draftId: "mid-chat",
          lastTouchedAt: 700,
        }),
      },
    });
    expect(rows.map((row) => row.id)).toEqual([
      "newest",
      "mid-chat",
      "a-tied",
      "b-tied",
    ]);
  });
});

describe("row text", () => {
  it("flattens the whole document onto one run of preview text", () => {
    const [row] = list({
      scope: LANDING_SCOPE,
      filter: "current",
      landing: [
        landingTab({
          id: "wordy",
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "  Fix   the parser  " }],
              },
              {
                type: "paragraph",
                content: [{ type: "text", text: "then ship it" }],
              },
            ],
          },
        }),
      ],
    });
    expect(row.preview).toBe("Fix the parser then ship it");
  });

  it("cuts the preview at 400 characters", () => {
    const [row] = list({
      scope: LANDING_SCOPE,
      filter: "current",
      landing: [landingTab({ id: "long", content: doc("x".repeat(500)) })],
    });
    expect(row.preview).toHaveLength(400);
  });

  it("falls back to the new-task title for an untyped landing draft", () => {
    const [row] = list({
      scope: LANDING_SCOPE,
      filter: "current",
      landing: [landingTab({ id: "image-only", content: IMAGE_ONLY_DOC })],
    });
    expect(row.preview).toBe("New task");
  });

  it("falls back to the chat's own name for an untyped chat draft", () => {
    const [named] = list({
      scope: LANDING_SCOPE,
      filter: "all",
      composer: {
        [chatDraftKey(epic1Chat("chat-named"))]: chatDraft({
          draftId: "draft-named",
          content: IMAGE_ONLY_DOC,
          chatTitle: "Refactor the parser",
        }),
      },
    });
    expect(named.preview).toBe("Refactor the parser");
    // Unnamed rows land on the chip fallback, not on "New task".
    const [unnamed] = list({
      scope: LANDING_SCOPE,
      filter: "all",
      composer: {
        [chatDraftKey(epic1Chat("chat-remote"))]: chatDraft({
          draftId: "draft-remote",
          content: IMAGE_ONLY_DOC,
          chatTitle: null,
        }),
      },
    });
    expect(unnamed.preview).toBe("Agent");
  });

  it("falls back to New agent for an untyped modal draft", () => {
    const [row] = list({
      scope: LANDING_SCOPE,
      filter: "all",
      newChat: {
        "epic-1": newChatPatch({
          draftId: "draft-modal",
          content: IMAGE_ONLY_DOC,
        }),
      },
    });
    expect(row.preview).toBe("New agent");
  });
});

describe("draftInventoryOwnerHostIds", () => {
  it("collects owner hosts the rows would route through, fallback included", () => {
    bindNewChatDraftHost("epic-9", "host-c");
    try {
      const hostIds = draftInventoryOwnerHostIds(
        {
          [chatDraftKey(epic1Chat("chat-a"))]: chatDraft({
            ownerHostId: "host-a",
          }),
          [chatDraftKey(epic1Chat("chat-b"))]: chatDraft({
            ownerHostId: "host-b",
          }),
          [chatDraftKey(epic1Chat("chat-none"))]: chatDraft({
            ownerHostId: null,
          }),
        },
        {
          "epic-9": newChatPatch({ ownerHostId: null }),
          "epic-8": newChatPatch({ ownerHostId: "host-a" }),
        },
      );
      expect(new Set(hostIds)).toEqual(new Set(["host-a", "host-b", "host-c"]));
    } finally {
      unbindNewChatDraftHost("epic-9", "host-c");
    }
  });
});
