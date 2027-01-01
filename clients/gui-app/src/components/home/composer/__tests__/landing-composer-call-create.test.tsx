import { CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import "@/lib/epics/__tests__/new-chat-prestart-host-mocks";
import {
  mountComposer,
  payloadAt,
  selectCodexHarness,
  toolbar,
  sharedComposerMocks,
} from "./landing-composer-real-actions-harness";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LandingComposer } from "@/components/home/composer/landing-composer";
import { SurfaceActivityProvider } from "@/components/home/composer/surface-activity-context";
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
  resetNegotiatedStreamVersions();
  recordNegotiatedStreamMethodVersions(
    "host-test",
    new Map([
      ["chat.subscribe", { major: 1, minor: CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR }],
    ]),
  );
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
afterEach(() => {
  resetNegotiatedStreamVersions();
  useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
});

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

it.each(["Send", "Call the bot"])(
  "%s uses the model and text chosen after returning to the draft exactly once",
  async (name) => {
    const reply = Promise.withResolvers<unknown>();
    createEpic.mockImplementation(() => reply.promise);
    const view = mountComposer("call-create-draft", null);
    const draft = (active: boolean) => (
      <SurfaceActivityProvider active={active}>
        <LandingComposer
          draftId="call-create-draft"
          pendingCreateId="pending-draft"
          initialSettings={null}
          workspaceControls={() => null}
        />
      </SurfaceActivityProvider>
    );
    view.rerender(draft(true));
    const editor = await screen.findByTestId("composer-editor");
    const previous = toolbar().getState().selection.modelSlug;
    view.rerender(draft(false));
    view.rerender(draft(true));
    expect(createEpic).not.toHaveBeenCalled();
    selectCodexHarness();
    const model = toolbar().getState().selection.modelSlug;
    expect(model).not.toBe(previous);
    const text = "Check the new selection";
    await userEvent.type(editor, text);
    await userEvent.click(await screen.findByRole("button", { name }));
    await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(1));
    expect(
      payloadAt(createEpic.mock.calls[0]?.[0], ["chat", "initialMessage"]),
    ).toMatchObject({
      settings: { model },
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
    });
    await act(async () => {
      reply.resolve({ roomInfo: null });
      await reply.promise;
    });
    expect(createEpic).toHaveBeenCalledTimes(1);
  },
);

it("creates from an unbound empty box after the asynchronous Call resumes through a rerender", async () => {
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  const ready = Promise.withResolvers<void>();
  useVoiceSessionStore.setState({
    driver: {
      start: vi.fn(),
      end: vi.fn(),
      setMuted: vi.fn(),
      startLanding: (_draftId, empty, submit) => {
        void ready.promise.then(() =>
          submit({ empty, current: () => true, opened }),
        );
      },
    },
  });
  const view = mountComposer(null, null);
  const call = await screen.findByRole("button", { name: "Call the bot" });
  fireEvent.click(call);
  expect(createEpic).not.toHaveBeenCalled();
  view.rerender(
    <LandingComposer
      draftId={null}
      pendingCreateId="pending-draft"
      initialSettings={null}
      workspaceControls={() => null}
    />,
  );
  await act(async () => {
    ready.resolve();
    await ready.promise;
  });
  await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(1));
  expect(
    payloadAt(createEpic.mock.calls[0]?.[0], ["chat", "initialMessage"]),
  ).toBeNull();
});
