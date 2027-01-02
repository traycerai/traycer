import {
  BOT_SETTINGS,
  RETIRED_MODEL_SETTINGS,
  SHOWN_SETTINGS,
  EVERY_SETTING,
  mountThread,
  composerBody,
  edit,
  untilShows,
  mountStandIn,
  send,
  expectSettings,
  STAND_INS,
} from "./chat-draft-tile-swapped-agent-support";
import { USER } from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { describe, expect, it } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { untilClockless } from "@/__tests__/until-clockless";
import type { ComposerToolbarStoreState } from "@/stores/composer/composer-toolbar-store";
import {
  readChatDraft,
  useChatDrafts,
} from "@/stores/task-bots/chat-draft-store";
import { useModelStandInStore } from "@/stores/composer/model-stand-in-store";

describe("ChatDraftTile thread with another agent or model shown in place of the bot's", () => {
  it.each<{
    readonly name: string;
    readonly botSettings: ChatRunSettings;
    readonly change: (state: ComposerToolbarStoreState) => void;
    readonly changed: Partial<ChatRunSettings>;
  }>([
    {
      name: "effort",
      botSettings: BOT_SETTINGS,
      change: (state) => state.setReasoning("high"),
      changed: { reasoningEffort: "high" },
    },
    {
      name: "permissions",
      botSettings: BOT_SETTINGS,
      change: (state) => state.setPermission("full_access"),
      changed: { permissionMode: "full_access" },
    },
    {
      name: "speed",
      botSettings: BOT_SETTINGS,
      change: (state) => state.setServiceTier("fast"),
      changed: { serviceTier: "fast" },
    },
    {
      name: "effort under a retired model",
      botSettings: RETIRED_MODEL_SETTINGS,
      change: (state) => state.setReasoning("high"),
      changed: { reasoningEffort: "high" },
    },
  ])(
    "keeps Send on after a change of $name, and starts the chat on what is shown",
    async ({ botSettings, change, changed }) => {
      const rig = await mountStandIn(botSettings);

      edit(change);

      expect(composerBody().canSubmit).toBe(true);
      expectSettings(
        await send(rig),
        { ...SHOWN_SETTINGS, ...changed },
        EVERY_SETTING,
      );
    },
  );

  it.each(STAND_INS)(
    "names every setting shown in place of $standIn when nothing was changed",
    async ({ botSettings }) => {
      const rig = await mountStandIn(botSettings);

      expectSettings(await send(rig), SHOWN_SETTINGS, EVERY_SETTING);
    },
  );

  it("notes the model a retired one was replaced with", async () => {
    const rig = await mountStandIn(RETIRED_MODEL_SETTINGS);
    await send(rig);
    await untilClockless(() =>
      Object.hasOwn(useModelStandInStore.getState().byChatId, rig.draft.chatId),
    );
    expect(
      useModelStandInStore.getState().byChatId[rig.draft.chatId],
    ).toMatchObject({
      chosenModel: RETIRED_MODEL_SETTINGS.model,
      usedModel: SHOWN_SETTINGS.model,
    });
  });

  it.each(STAND_INS)(
    "leaves the draft and the bot as they were after a send in place of $standIn",
    async ({ botSettings }) => {
      const rig = await mountStandIn(botSettings);
      edit((state) => state.setReasoning("high"));
      await untilClockless(
        () =>
          useChatDrafts.getState().get(rig.draft.id)?.overrides
            .reasoningEffort === "high",
      );
      const before = await readChatDraft(USER, rig.draft.id);
      if (before === undefined) throw new Error("no stored draft");

      await send(rig);

      const after = await readChatDraft(USER, rig.draft.id);
      expect(after?.submission).not.toBeNull();
      expect(after?.settings).toEqual(before.settings);
      expect(after?.overrides).toEqual(before.overrides);
      expect(after?.overrideMask).toEqual(before.overrideMask);
      expect(
        rig.messenger.calls.filter(
          (call) => call.method === "epic.updateChatRunSettings",
        ),
      ).toHaveLength(0);
    },
  );

  it("stores an effort picked there on the bot's own agent and model", async () => {
    const { draft } = await mountThread({});
    await untilShows("claude");

    edit((state) => state.setReasoning("high"));
    await untilClockless(
      () =>
        useChatDrafts.getState().get(draft.id)?.overrides.reasoningEffort ===
        "high",
    );

    const stored = await readChatDraft(USER, draft.id);
    expect(stored?.settings).toMatchObject({
      harnessId: "codex",
      model: "codex-model",
      reasoningEffort: "high",
    });
    expect(stored?.overrides).toEqual({ reasoningEffort: "high" });
  });
});
