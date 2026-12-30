import "@/lib/epics/__tests__/new-chat-prestart-host-mocks";
import {
  mountComposer,
  payloadAt,
  sharedComposerMocks,
} from "./landing-composer-real-actions-harness";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { markOpenedDraftAsNewTask } from "@/components/task-bots/intro-drafts";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  useVoiceSessionStore,
  type LandingCallChat,
} from "@/stores/voice/voice-session-store";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";

vi.mock(
  "@traycer-clients/shared/host-client/host-connection-registry",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-connection-registry")
      >();
    return {
      ...actual,
      readHostDirectoryEntry: (hostId: string) =>
        hostId === "host-test"
          ? {
              hostId,
              label: "Test PC",
              kind: "local",
              owner: { kind: "user", id: "user-a" },
            }
          : actual.readHostDirectoryEntry(hostId),
    };
  },
);

const { host, createEpic } = sharedComposerMocks();
const opened = vi.fn<(chat: LandingCallChat | null) => void>();

beforeEach(() => {
  opened.mockReset();
  host.realBody = true;
  useLandingDraftStore.getState().createDraftWithId("call-create-draft", null);
  markOpenedDraftAsNewTask("call-create-draft");
  useVoiceSessionStore.setState({
    availability: "live",
    driver: {
      start: vi.fn(),
      end: vi.fn(),
      setMuted: vi.fn(),
      startLanding: (_draftId, empty, submit) =>
        submit({ empty, current: () => true, opened }),
    },
  });
});
afterEach(() =>
  useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true),
);

it.each([
  { text: "", name: "empty" },
  { text: "Please check the build", name: "typed" },
])(
  "creates exactly one task with the $name first message on Call",
  async ({ text }) => {
    const reply = Promise.withResolvers<unknown>();
    createEpic.mockImplementation(() => reply.promise);
    mountComposer("call-create-draft", null);
    const editor = await screen.findByTestId("composer-editor");
    if (text.length > 0) await userEvent.type(editor, text);
    const call = await screen.findByRole("button", { name: "Call the bot" });
    expect(call.hasAttribute("disabled")).toBe(false);
    if (host.toolbar === null) throw new Error("Expected composer toolbar");
    const settings = buildChatRunSettings(host.toolbar.getState());
    fireEvent.click(call);
    await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(1));
    const message = payloadAt(createEpic.mock.calls[0]?.[0], [
      "chat",
      "initialMessage",
    ]);
    if (text.length === 0) expect(message).toBeNull();
    else expect(JSON.stringify(message)).toContain(text);
    expect(opened).not.toHaveBeenCalled();
    const request = createEpic.mock.calls[0]?.[0];
    const epicId = payloadAt(request, ["epic", "id"]);
    const chatId = payloadAt(request, ["chat", "chatId"]);
    const hostId = payloadAt(request, ["chat", "hostId"]);
    expect(epicId).toBeTypeOf("string");
    expect(chatId).toBeTypeOf("string");
    expect(hostId).toBe("host-test");
    await act(async () => {
      reply.resolve({ roomInfo: null });
      await reply.promise;
    });
    await waitFor(() =>
      expect(opened).toHaveBeenCalledExactlyOnceWith({
        target: { epicId, chatId, hostId },
        emptySettings: text.length === 0 ? settings : null,
      }),
    );
  },
);
