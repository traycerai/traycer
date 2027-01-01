import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  CreateChatRequestV18,
  CreateChatResponseV18,
} from "@traycer/protocol/host/epic/unary-schemas";
import { CHAT_SETTINGS_OVERRIDE_MASK_KEYS } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  HarnessOption,
  ModelOption,
  ProviderId,
} from "@/components/home/data/landing-options";
import { sendChatDraft } from "@/lib/bots-in-tasks/first-send";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { commitSelection } from "@/stores/composer/commit-selection";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import {
  createComposerToolbarStore,
  type ComposerToolbarCatalog,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createChatDraft,
  readChatDraft,
  recordDraftPick,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";

/**
 * A thread draft records only what the person changed. The toolbar is the
 * real store, driven through the real commit funnel; the draft is stored in a
 * fake IndexedDB and sent through `sendChatDraft`.
 */

const USER = "user-pick";
const EPIC = "task-pick";
const HOST = "host-pick";
const BOT = "bot-pick";

const INHERITED: ChatRunSettings = {
  harnessId: "claude",
  model: "claude-sonnet",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: "fast",
  agentMode: "regular",
  profileId: "profile-a",
  ultracode: true,
};

function model(
  harnessId: ProviderId,
  slug: string,
  efforts: readonly string[],
): ModelOption {
  return {
    harnessId,
    slug,
    label: slug,
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: efforts.map((id) => ({
      id,
      label: id,
      description: null,
    })),
    defaultServiceTier: null,
    supportedServiceTiers:
      harnessId === "claude"
        ? [{ id: "fast", label: "Fast", description: null }]
        : [],
    metadata: { ultracodeOffered: true },
  };
}

function harness(id: ProviderId): HarnessOption {
  return {
    id,
    label: id,
    enabled: true,
    available: true,
    error: null,
    modes: ["gui", "tui"],
    requiresApiKey: false,
    supportedPermissionModes: ["supervised", "full_access"],
    nativeAutoJudge: false,
    availabilityPending: false,
  };
}

const CLAUDE_MODELS = [
  model("claude", "claude-sonnet", ["low", "high"]),
  model("claude", "claude-opus", ["low", "high"]),
];
const CODEX_MODELS = [model("codex", "gpt-test", [])];

function catalog(
  harnessId: ProviderId,
  profileId: string | null,
): ComposerToolbarCatalog {
  return {
    hostId: HOST,
    harnesses: [harness("claude"), harness("codex")],
    modelsHarnessId: harnessId,
    modelsProfileId: profileId,
    models: harnessId === "claude" ? CLAUDE_MODELS : CODEX_MODELS,
    modelsLoaded: true,
    modelsFailed: false,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: true,
    keepsUnavailablePick: false,
  };
}

interface Rig {
  readonly toolbar: ComposerToolbarStore;
  readonly draft: ChatDraft;
  readonly recorded: Promise<void>[];
}

/** The tile's wiring: a pick is recorded against the toolbar's settings once the pick has applied. */
async function rig(): Promise<Rig> {
  const draft = await createChatDraft(
    {
      userId: USER,
      epicId: EPIC,
      hostId: HOST,
      thread: { botChatId: BOT, anchorMessageId: null, anchorAt: null },
      fork: null,
      anchorTitle: null,
      anchorText: null,
      startMessage: null,
    },
    null,
  );
  const toolbar = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "draft-pick",
    values: {
      permission: INHERITED.permissionMode,
      selection: {
        harnessId: INHERITED.harnessId,
        modelSlug: INHERITED.model,
        profileId: INHERITED.profileId,
      },
      reasoning: INHERITED.reasoningEffort ?? "",
      serviceTier: INHERITED.serviceTier ?? "",
      ultracode: INHERITED.ultracode,
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: true,
    hostId: HOST,
  });
  toolbar.getState().setCatalog(catalog("claude", "profile-a"));
  const recorded: Promise<void>[] = [];
  toolbar.setState({
    onExplicitPick: (pick) => {
      recorded.push(
        Promise.resolve().then(() =>
          recordDraftPick(
            draft,
            pick,
            buildChatRunSettings(toolbar.getState()),
            toolbar.getState().accountChosen,
          ),
        ),
      );
    },
  });
  return { toolbar, draft, recorded };
}

async function sentRequest(draft: ChatDraft): Promise<CreateChatRequestV18> {
  const stored = await readChatDraft(USER, draft.id);
  if (stored === undefined) throw new Error("the draft is gone");
  const dispatch = vi.fn<
    (request: CreateChatRequestV18) => Promise<CreateChatResponseV18>
  >(() => Promise.resolve({ chatId: draft.chatId, resolution: "created" }));
  await sendChatDraft(stored, {
    settings: null,
    showsAnotherPick: false,
    shownPayer: null,
    chatWasMade: () => Promise.reject(new Error("not asked")),
    threadIsAway: false,
    workspaceMode: null,
    flushLocalDraft: null,
    readPendingEdit: null,
    onFlushError: null,
    dispatch,
  });
  return dispatch.mock.calls[0][0];
}

function maskedKeys(request: CreateChatRequestV18) {
  return CHAT_SETTINGS_OVERRIDE_MASK_KEYS.filter(
    (key) => request.overrideMask?.[key] === true,
  );
}

function changedKeys(final: ChatRunSettings): string[] {
  return CHAT_SETTINGS_OVERRIDE_MASK_KEYS.filter(
    (key) => final[key] !== INHERITED[key],
  );
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  window.localStorage.clear();
  useComposerHarnessMemoryStore.getState().resetForTests();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER, userName: USER, email: `${USER}@test.dev` },
      { userId: USER, username: USER },
      [],
    );
});

describe("a thread draft's picks in the real toolbar", () => {
  it("masks every setting a provider switch changed, and none it left as inherited", async () => {
    const { toolbar, draft, recorded } = await rig();

    commitSelection(toolbar, "codex", null, "profile-b");
    toolbar.getState().setCatalog(catalog("codex", "profile-b"));
    await Promise.all(recorded);

    const final = buildChatRunSettings(toolbar.getState());
    expect(final.harnessId).toBe("codex");
    expect(final.profileId).toBe("profile-b");
    const request = await sentRequest(draft);
    const masked = maskedKeys(request);
    expect(masked).toEqual(expect.arrayContaining(["harnessId", "profileId"]));
    expect(masked.sort()).toEqual(changedKeys(final).sort());
    expect(masked).not.toContain("permissionMode");
    expect(masked).not.toContain("agentMode");
    const sent = request.initialMessage?.settings ?? {};
    for (const key of masked) expect(sent).toHaveProperty(key, final[key]);
    expect(Object.keys(sent).filter((k) => k !== "profileBinding")).toEqual(
      expect.arrayContaining(masked),
    );
    for (const key of ["permissionMode", "agentMode"])
      expect(sent).not.toHaveProperty(key);
  });

  it("masks the model a model pick changed, and not the harness, account or Ultracode it kept", async () => {
    const { toolbar, draft, recorded } = await rig();

    commitSelection(toolbar, "claude", "claude-opus", "profile-a");
    await Promise.all(recorded);

    const final = buildChatRunSettings(toolbar.getState());
    expect(final.model).toBe("claude-opus");
    const request = await sentRequest(draft);
    const masked = maskedKeys(request);
    expect(masked).toContain("model");
    for (const key of ["harnessId", "profileId", "ultracode", "permissionMode"])
      expect(masked).not.toContain(key);
    expect(request.initialMessage?.settings).toMatchObject({
      model: "claude-opus",
    });
  });

  it("masks an explicit model re-pick and the effort and tier restored by the pick", async () => {
    const { toolbar, draft, recorded } = await rig();

    commitSelection(toolbar, "claude", "claude-sonnet", "profile-a");
    await Promise.all(recorded);

    const request = await sentRequest(draft);
    expect(maskedKeys(request)).toEqual([
      "model",
      "reasoningEffort",
      "serviceTier",
    ]);
    expect(request.initialMessage?.settings).toMatchObject({
      model: "claude-sonnet",
    });
  });
});
