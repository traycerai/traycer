/**
 * Call as the chat tile draws it: the button beside Send, and a phone's row
 * during a call. The rest of a call under way is in
 * `chat-tile-call-in-progress.test.tsx`. The controller is the driver's side of
 * the voice store, so it is a recording driver here; what it does with a press
 * is `components/layout/voice/__tests__/call-controller*.test.tsx`.
 */
import "./chat-tile-call-stubs";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { layout } from "./chat-tile-call-mock-state";
import {
  barState,
  BOT_NAME,
  callButton,
  cleanUpCallTileTest,
  connect,
  dial,
  openEditor,
  openTile,
  pressCallDisplay,
  resetCallTileTest,
  start,
  TARGET,
  toolbarItems,
  voice,
} from "./chat-tile-call-harness";
import {
  chatHarness,
  emitChatSnapshot,
  hostState,
} from "./chat-tile-queue-edit-harness";
import { ComposerCallButton } from "@/components/layout/voice/composer-call";
import { OpeningBotBoxContext } from "@/components/layout/voice/composer-call-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

/** The chat's connection drops. */
function dropChat(): void {
  chatHarness.callbacks().onConnectionStatus("reconnecting", null, null, null);
}

/** The connection that replaces a dropped one opens. */
function reopenChat(): void {
  const callbacks = chatHarness.callbacks();
  callbacks.onConnectionStatus("open", null, null, null);
  emitChatSnapshot(callbacks, "owner", []);
}

function reconnectChat(): void {
  dropChat();
  reopenChat();
}

/** The button the person reaches just before Send. */
function buttonBeforeSend(): HTMLElement | undefined {
  const buttons = screen.getAllByRole("button");
  return buttons[
    buttons.indexOf(screen.getByRole("button", { name: "Send" })) - 1
  ];
}

beforeEach(() => {
  resetCallTileTest();
});

afterEach(() => {
  cleanUpCallTileTest();
});

describe("Call beside Send", () => {
  it.each(["bot", "thread"] as const)(
    "is drawn in a %s's chat, named for the bot",
    async (tileChat) => {
      await openTile(tileChat);

      const call = await screen.findByRole("button", {
        name: `Call ${BOT_NAME}`,
      });
      expect(toolbarItems().slice(-2)).toEqual([
        "toolbar-item-call",
        "toolbar-item-send",
      ]);

      fireEvent.focus(call);
      expect((await screen.findByRole("tooltip")).textContent).toBe(
        `Call ${BOT_NAME}. Costs credits while on.`,
      );
    },
  );

  it("is not drawn in a worker's chat", async () => {
    await openTile("worker");

    expect(callButton()).toBeNull();
  });

  it.each([
    [
      "the person only views the chat",
      () => emitChatSnapshot(chatHarness.callbacks(), "viewer", []),
    ],
    [
      "the server has not said whether it offers voice",
      () => useVoiceSessionStore.setState({ availability: "unknown" }),
    ],
    [
      "the server offers no voice",
      () => useVoiceSessionStore.setState({ availability: "dormant" }),
    ],
    [
      "the window has no call driver",
      () => useVoiceSessionStore.setState({ driver: null }),
    ],
    [
      "the chat's own connection takes no message marked spoken",
      () => {
        hostState.spokenSendSupported = false;
        reconnectChat();
      },
    ],
  ])("goes while %s", async (_name, take) => {
    await openTile("bot");
    await waitFor(() => expect(callButton()).not.toBeNull());

    act(take);

    expect(callButton()).toBeNull();
  });

  it("stays, disabled, while the connection is down, and works again after it", async () => {
    await openTile("bot");
    await waitFor(() => expect(callButton()).not.toBeNull());

    act(dropChat);

    expect(callButton()?.hasAttribute("disabled")).toBe(true);
    expect(callButton()?.getAttribute("aria-label")).toBe(`Call ${BOT_NAME}`);

    act(reopenChat);

    expect(callButton()?.hasAttribute("disabled")).toBe(false);
  });

  it.each([
    ["a worker's chat", "worker", (): void => undefined],
    [
      "a chat the person only views",
      "bot",
      () => emitChatSnapshot(chatHarness.callbacks(), "viewer", []),
    ],
    [
      "a chat whose connection takes no message marked spoken",
      "bot",
      () => {
        hostState.spokenSendSupported = false;
        reconnectChat();
      },
    ],
  ] as const)(
    "is not drawn in %s while the connection is down",
    async (_name, tileChat, prepare) => {
      await openTile(tileChat);
      act(() => {
        prepare();
      });

      act(dropChat);

      expect(callButton()).toBeNull();
    },
  );

  it.each([
    { layoutName: "a desktop", phone: false },
    { layoutName: "a phone", phone: true },
  ])(
    "leaves a bot's box on $layoutName when the editor hides it, and returns directly before Send",
    async ({ phone }) => {
      layout.phone = phone;
      await openTile("bot");
      await waitFor(() => expect(callButton()).not.toBeNull());
      openEditor();

      pressCallDisplay("Hidden");
      expect(callButton()).toBeNull();

      pressCallDisplay("Shown");
      expect(callButton()).not.toBeNull();
      expect(buttonBeforeSend()).toBe(callButton());
      // The phone's row is in a fixed order and wraps no item.
      expect(toolbarItems().slice(-2)).toEqual(
        phone ? [] : ["toolbar-item-call", "toolbar-item-send"],
      );
    },
  );

  it("honors the Call display setting before a draft has a chat", () => {
    render(
      <TooltipProvider>
        <OpeningBotBoxContext value="draft">
          <ComposerCallButton />
        </OpeningBotBoxContext>
      </TooltipProvider>,
    );
    expect(callButton()?.hasAttribute("disabled")).toBe(true);
    openEditor();

    pressCallDisplay("Hidden");
    expect(callButton()).toBeNull();
    pressCallDisplay("Shown");
    expect(callButton()?.hasAttribute("disabled")).toBe(true);
    expect(start).not.toHaveBeenCalled();
  });

  it("calls this chat by the bot's name", async () => {
    await openTile("bot");

    fireEvent.click(await screen.findByTestId("composer-call"));

    expect(start).toHaveBeenCalledExactlyOnceWith(TARGET, BOT_NAME);
  });
});

describe("The call on a phone", () => {
  beforeEach(() => {
    layout.phone = true;
  });

  it("draws Call beside Send and the same bar in the phone's row", async () => {
    await openTile("bot");
    expect(screen.queryByTestId("toolbar-item-send")).toBeNull();
    fireEvent.click(await screen.findByTestId("composer-call"));
    expect(start).toHaveBeenCalledExactlyOnceWith(TARGET, BOT_NAME);

    dial(TARGET);
    connect();

    expect(screen.getByTestId("composer-call-bar")).not.toBeNull();
    expect(barState()).toBe("Listening");
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    expect(callButton()).toBeNull();
  });

  it.each([
    { keyboard: "up", keyboardUp: true, lines: 0 },
    { keyboard: "down", keyboardUp: false, lines: 1 },
  ])(
    "draws $lines outcome lines after a call with the keyboard $keyboard",
    async ({ keyboardUp, lines }) => {
      layout.keyboardUp = keyboardUp;
      await openTile("bot");
      dial(TARGET);

      act(() => voice().sessionEnded("credits"));

      expect(screen.queryAllByTestId("voice-outcome")).toHaveLength(lines);
      expect(screen.queryAllByTestId("voice-outcome-dismiss")).toHaveLength(
        lines,
      );
      expect(screen.queryByRole("button", { name: "End" })).toBeNull();
      expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    },
  );

  it("shows only End and Send beside the field while the keyboard is up", async () => {
    layout.keyboardUp = true;
    await openTile("bot");
    expect(callButton()).toBeNull();

    dial(TARGET);
    connect();

    expect(screen.getByRole("button", { name: "End" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    expect(screen.queryByTestId("composer-call-bar")).toBeNull();
    expect(screen.queryByRole("button", { name: "Mute" })).toBeNull();
  });
});
