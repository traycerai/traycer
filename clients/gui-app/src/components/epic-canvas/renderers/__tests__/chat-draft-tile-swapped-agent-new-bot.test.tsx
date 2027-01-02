import {
  BOT_SETTINGS,
  SHOWN_SETTINGS,
  modelsOf,
  mountNewBot,
  composerBody,
  toolbar,
  edit,
  untilShows,
  creates,
  send,
} from "./chat-draft-tile-swapped-agent-support";
import {
  bodySeam,
  EPIC,
  HOST,
  locks,
  USER,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { withPool } from "@/hooks/account-settings/__tests__/account-settings-surface";
import { untilClockless } from "@/__tests__/until-clockless";
import { useAccountLastPickStore } from "@/stores/composer/account-last-pick-store";
import {
  selectEpicRunSettingsEntry,
  useComposerRunSettingsStore,
} from "@/stores/composer/composer-run-settings-store";
import { readChatDraft } from "@/stores/task-bots/chat-draft-store";

describe("ChatDraftTile New bot with another agent or model shown", () => {
  it("runs the agent shown with the change, and remembers the person's own", async () => {
    const rig = await mountNewBot(BOT_SETTINGS, {});
    await untilShows("claude");

    edit((state) => state.setReasoning("high"));

    expect(composerBody().canSubmit).toBe(true);
    const request = await send(rig);
    const sent = { ...SHOWN_SETTINGS, reasoningEffort: "high" };
    expect(request).toHaveProperty("settings", sent);
    expect(request).toHaveProperty("initialMessage.settings", sent);
    const runs = useComposerRunSettingsStore.getState();
    const own = { harnessId: "codex", model: "codex-model" };
    expect(runs.getGlobalRunSettings(HOST)).toMatchObject(own);
    expect(
      selectEpicRunSettingsEntry(runs, EPIC, HOST)?.settings,
    ).toMatchObject(own);
  });

  it.each([
    ["the person's own model, once", SHOWN_SETTINGS, false, "claude-model"],
    ["the same, after a reload between", SHOWN_SETTINGS, true, "claude-model"],
    ["nothing for a model that stood in", BOT_SETTINGS, false, null],
  ])(
    "notes, when a refused message is accepted on a second try, %s",
    async (_name, lastRun, reload, noted) => {
      let refused = false;
      const rig = await mountNewBot(lastRun, {
        "epic.createChat": (request) => {
          if (!refused) {
            refused = true;
            throw new Error("refused");
          }
          return { chatId: request.chatId, resolution: "created" };
        },
      });
      await untilShows("claude");
      withPool(true);
      await send(rig);
      expect(useAccountLastPickStore.getState().pick).toBeNull();
      if (reload) act(() => rig.reload());

      await untilClockless(
        () => screen.queryByRole("button", { name: "Retry" }) !== null,
      );
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await untilClockless(
        () =>
          creates(rig).length === 2 && (locks?.heldNames().length ?? 0) === 0,
      );

      expect(useAccountLastPickStore.getState().pick?.model ?? null).toBe(
        noted,
      );
    },
  );

  it.each([
    {
      name: "notes no account pick when another agent ran in place of the person's",
      lastRun: BOT_SETTINGS,
      noted: null,
    },
    {
      name: "notes the person's own agent and model as the account pick",
      lastRun: SHOWN_SETTINGS,
      noted: {
        harnessId: "claude",
        model: "claude-model",
        reasoningEffort: "low",
        serviceTier: null,
      },
    },
  ])("$name", async ({ lastRun, noted }) => {
    const rig = await mountNewBot(lastRun, {});
    await untilShows("claude");
    withPool(true);
    await send(rig);

    expect(useAccountLastPickStore.getState().pick).toEqual(noted);
  });

  it("sends the model shown when the saved one is no longer listed", async () => {
    const rig = await mountNewBot(
      { ...SHOWN_SETTINGS, model: "claude-retired" },
      {},
    );
    await untilShows("claude");

    edit((state) => state.setReasoning("high"));

    expect(composerBody().canSubmit).toBe(true);
    expect(await send(rig)).toHaveProperty("settings", {
      ...SHOWN_SETTINGS,
      reasoningEffort: "high",
    });
  });

  it("shows no loading reason on a message that already went out", async () => {
    let listAnswers = true;
    const rig = await mountNewBot(BOT_SETTINGS, {
      "agent.gui.listModels": (params) =>
        listAnswers
          ? modelsOf(params.harnessId)
          : new Promise<never>(() => undefined),
      "epic.createChat": () => {
        throw new Error("lost");
      },
    });
    await untilShows("claude");
    await send(rig);
    expect(
      (await readChatDraft(USER, rig.draft.id))?.submission,
    ).not.toBeNull();

    listAnswers = false;
    act(() => rig.reload());
    await untilClockless(
      () =>
        bodySeam.latestProps !== null &&
        toolbar().selection.harnessId === "claude",
    );

    expect(toolbar().selection.modelSlug).toBe("");
    expect(composerBody().workspaceDisabledHint).toBeNull();
  });
});
