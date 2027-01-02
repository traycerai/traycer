import {
  BOT_SETTINGS,
  SHOWN_SETTINGS,
  modelsOf,
  type HeldModelList,
  heldModels,
  mountThread,
  mountNewBot,
  composerBody,
  edit,
  untilShows,
  untilAwaitsModels,
  creates,
  send,
} from "./chat-draft-tile-swapped-agent-support";
import {
  doc,
  locks,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { untilClockless } from "@/__tests__/until-clockless";

/** The two drafts Claude stands in on, and what each asks for without a model. */
const THREAD_DRAFT = {
  draft: "thread",
  open: mountThread,
  asks: "Choose a model before sending.",
};
const NEW_BOT_DRAFT = {
  draft: "New bot",
  open: (handlers: MockHandlerMap<HostRpcRegistry>) =>
    mountNewBot(BOT_SETTINGS, handlers),
  asks: "Check the model and task folders before sending.",
};

describe("ChatDraftTile Send while the model list of the agent shown is read", () => {
  it.each([THREAD_DRAFT, NEW_BOT_DRAFT])(
    "turns Send on by itself on a $draft once the list answers, and starts the chat on what is shown",
    async ({ open }) => {
      const { list, handlers } = heldModels("claude");
      const rig = await open(handlers);
      await untilAwaitsModels();

      act(() => list.resolve(modelsOf("claude")));
      await untilShows("claude");

      expect(composerBody().workspaceDisabledHint).toBeNull();
      const request = await send(rig);
      expect(request).toHaveProperty("settings", SHOWN_SETTINGS);
      expect(request).toHaveProperty("initialMessage.settings", SHOWN_SETTINGS);
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  const failed = {
    outcome: "fails",
    end: (list: HeldModelList) => list.reject(new Error("no models")),
  };
  const empty = {
    outcome: "answers without models",
    end: (list: HeldModelList) =>
      list.resolve({ harnessId: "claude", models: [] }),
  };
  const unchanged = { after: "nothing changed", change: () => undefined };
  const effortChanged = {
    after: "a change of effort",
    change: () => edit((state) => state.setReasoning("high")),
  };

  it.each([
    { ...THREAD_DRAFT, ...failed, ...unchanged },
    { ...THREAD_DRAFT, ...empty, ...effortChanged },
    { ...NEW_BOT_DRAFT, ...failed, ...effortChanged },
    { ...NEW_BOT_DRAFT, ...empty, ...unchanged },
  ])(
    "asks for a model on a $draft once its list $outcome, after $after, and keeps the text",
    async ({ open, asks, end, change }) => {
      const { list, handlers } = heldModels("claude");
      const rig = await open(handlers);
      await untilAwaitsModels();
      change();
      expect(composerBody().canSubmit).toBe(false);

      act(() => end(list));
      await untilClockless(() => composerBody().canSubmit);
      expect(composerBody().workspaceDisabledHint).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Send" }));

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain(asks);
      await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);
      expect(creates(rig)).toHaveLength(0);
      const box: unknown = JSON.parse(
        screen.getByTestId("draft-box").textContent,
      );
      expect(box).toEqual(doc("build it"));
    },
  );
});
