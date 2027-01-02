import {
  SHOWN_SETTINGS,
  NO_SETTING,
  CODEX_UNAVAILABLE,
  modelsOf,
  heldModels,
  mount,
  mountThread,
  composerBody,
  toolbar,
  edit,
  untilShows,
  send,
  expectSettings,
} from "./chat-draft-tile-swapped-agent-support";
import { bodySeam } from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { act } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { untilClockless } from "@/__tests__/until-clockless";
import {
  harnessRow,
  providerRow,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { commitSelection } from "@/stores/composer/commit-selection";
import { useSettingsStore } from "@/stores/settings/settings-store";

describe("ChatDraftTile thread with another agent or model shown in place of the bot's", () => {
  it("names only the change once the bot's agent can run again", async () => {
    let harnesses = CODEX_UNAVAILABLE;
    const rig = await mountThread({
      "agent.gui.listHarnesses": () => ({ harnesses }),
    });
    await untilShows("claude");
    edit((state) => state.setReasoning("high"));

    harnesses = [harnessRow("claude", {}), harnessRow("codex", {})];
    await act(() => rig.queryClient.invalidateQueries());
    await untilShows("codex");

    expectSettings(
      await send(rig),
      { reasoningEffort: "high" },
      { ...NO_SETTING, reasoningEffort: true },
    );
  });

  it.each([
    { list: "has answered", handlers: {} },
    { list: "never answers", handlers: heldModels("claude").handlers },
  ])(
    "names no setting while the bot's settings are unread, though the default agent is swapped and its model list $list",
    async ({ handlers }) => {
      const rig = await mount({
        isThread: true,
        handlers: {
          ...handlers,
          "epic.getChatRunSettings": () => new Promise<never>(() => undefined),
        },
        prepare: () => {
          useSettingsStore.setState({
            defaultSelection: {
              harnessId: "codex",
              modelSlug: "",
              profileId: null,
            },
          });
        },
      });
      await untilClockless(
        () =>
          bodySeam.latestProps !== null &&
          toolbar().selection.harnessId === "claude" &&
          composerBody().canSubmit,
      );
      expect(composerBody().settingsPending).toBe(true);
      expect(composerBody().workspaceDisabledHint).toBeNull();

      const request = await send(rig);

      expect(request).not.toHaveProperty("settings");
      expect(request).not.toHaveProperty("initialMessage.settings");
      expect(request).toHaveProperty("overrideMask", NO_SETTING);
    },
  );

  it("holds Send while the bot's agent downloads, after a change too", async () => {
    const downloading: ProviderCliState = providerRow("codex", {
      status: "downloading",
      percent: 40,
    });
    await mountThread({
      "providers.list": () => ({ providers: [downloading], native: null }),
    });
    await untilClockless(
      () =>
        bodySeam.latestProps !== null &&
        toolbar().selection.harnessId === "codex" &&
        toolbar().selectedModel !== null &&
        (composerBody().workspaceDisabledHint?.startsWith("Preparing") ??
          false),
    );

    edit((state) => state.setReasoning("high"));

    expect(toolbar().selection.harnessId).toBe("codex");
    expect(composerBody().canSubmit).toBe(false);
    expect(composerBody().workspaceDisabledHint).toMatch(/^Preparing/);
  });

  it("holds Send after a switch to another agent until its models are read", async () => {
    const { list, handlers } = heldModels("codex");
    await mountThread({
      ...handlers,
      "epic.getChatRunSettings": () => ({ settings: SHOWN_SETTINGS }),
      "agent.gui.listHarnesses": () => ({
        harnesses: [harnessRow("claude", {}), harnessRow("codex", {})],
      }),
    });
    await untilShows("claude");

    act(() => {
      commitSelection(
        composerBody().toolbarStore,
        "codex",
        "codex-model",
        null,
      );
    });
    expect(composerBody().canSubmit).toBe(false);

    act(() => list.resolve(modelsOf("codex")));
    await untilShows("codex");
  });
});
