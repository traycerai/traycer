import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearPrestartHosts,
  installPrestartHost,
} from "@/lib/epics/__tests__/new-chat-prestart-host-mocks";
import { FakePrestartClient } from "@/lib/epics/__tests__/new-chat-prestart-fixtures";

import {
  HOST_ID,
  WORK_PROFILE,
  authorComposerContent,
  clickComposerSend,
  mountComposer,
  payloadAt,
  selectCodexHarness,
  setCodexProviderQuery,
  sharedComposerMocks,
  typeComposerContent,
  updateProvidersQuery,
  useDictationSession,
} from "./landing-composer-real-actions-harness";
import { closeAllNewChatPrestarts } from "@/lib/epics/new-chat-prestart";
import { deferred } from "@/components/home/__tests__/use-landing-composer-actions.fixture";
import { sendDraftOnceReady } from "@/hooks/composer/use-send-once-ready";
import { pressedHost } from "@/lib/host/host-owner";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

const { createEpic, host } = sharedComposerMocks();

const pins = { held: 0 };
let client = new FakePrestartClient("landing-client");

beforeEach(() => {
  pins.held = 0;
  client = new FakePrestartClient("landing-client");
  installPrestartHost(HOST_ID, client, pins);
});

afterEach(() => {
  closeAllNewChatPrestarts();
  clearPrestartHosts();
});

describe("the Start page composer's early agent", () => {
  it("starts only the resolved account when the first edit precedes the sign-in verdict", () => {
    const providers = host.providers;
    updateProvidersQuery({
      providers: providers?.map((provider) => ({
        ...provider,
        authPending: true,
        auth: { ...provider.auth, status: "unknown" },
        profiles: [],
      })),
    });
    mountComposer(null, null);
    authorComposerContent();
    expect(client.sessions).toHaveLength(0);

    act(() => updateProvidersQuery({ providers }));
    expect(
      client.sessions.map((session) => session.params.settings.profileId),
    ).toEqual([WORK_PROFILE]);
  });

  it("opens nothing for a document the person did not author, and opens on their first edit for the toolbar's settings", () => {
    mountComposer(null, null);

    typeComposerContent();
    expect(client.sessions).toHaveLength(0);

    authorComposerContent();

    expect(client.live).toHaveLength(1);
    expect(client.live[0].params).toMatchObject({
      target: { kind: "new_task" },
      settings: {
        harnessId: "claude",
        model: "sonnet-5.5",
        reasoningEffort: "low",
        permissionMode: "supervised",
      },
    });
  });

  it("replaces the stream, with new ids, when the person picks another harness", () => {
    mountComposer(null, null);
    authorComposerContent();
    const first = client.live[0];

    selectCodexHarness();

    expect(first.closed).toBe(true);
    expect(client.live).toHaveLength(1);
    expect(client.live[0].params.settings).toMatchObject({
      harnessId: "codex",
      model: "gpt-6-astra",
    });
    expect(client.live[0].params.chatId).not.toBe(first.params.chatId);
  });

  it("closes the stream when the composer unmounts", () => {
    const view = mountComposer(null, null);
    authorComposerContent();
    const session = client.live[0];

    view.unmount();

    expect(session.closed).toBe(true);
    expect(pins.held).toBe(0);
  });

  it("creates the task and chat with the stream's ids, and closes the stream once the create settles", async () => {
    mountComposer(null, null);
    authorComposerContent();
    const session = client.live[0];
    act(() => {
      session.emitState("ready", null);
    });
    const answer = deferred<unknown>();
    createEpic.mockImplementation(() => answer.promise);
    await waitFor(() => {
      expect(
        screen.getByRole<HTMLButtonElement>("button", {
          name: "Submit landing",
        }).disabled,
      ).toBe(false);
    });

    await clickComposerSend();
    await waitFor(() => {
      expect(createEpic).toHaveBeenCalledTimes(1);
    });

    const request = createEpic.mock.calls[0]?.[0];
    expect(payloadAt(request, ["epic", "id"])).toBe(session.params.epicId);
    expect(payloadAt(request, ["chat", "chatId"])).toBe(session.params.chatId);
    expect(session.closed).toBe(false);

    await act(async () => {
      answer.resolve({ roomInfo: null });
      await answer.promise;
    });
    await waitFor(() => {
      expect(session.closed).toBe(true);
    });
    expect(pins.held).toBe(0);
  });
});

describe("a message the Start page composer was asked to send", () => {
  it.each([
    {
      way: "types into it",
      change: async (editor: HTMLElement) => {
        await userEvent.type(editor, " there");
      },
      sentFragment: "there",
    },
    {
      way: "formats it with Ctrl+B",
      change: async (editor: HTMLElement) => {
        await userEvent.click(editor);
        await userEvent.keyboard("{Control>}a{/Control}{Control>}b{/Control}");
      },
      sentFragment: '"type":"bold"',
    },
    {
      way: "starts to dictate into it",
      change: () => {
        act(() => useDictationSession.setState({ open: true }));
        act(() => useDictationSession.setState({ open: false }));
        return Promise.resolve();
      },
      sentFragment: "hello",
    },
  ])(
    "stays in the box once the person $way, and Send sends what is there",
    async ({ change, sentFragment }) => {
      host.realBody = true;
      const draftId = "draft-asked-to-send";
      useLandingDraftStore.getState().createDraftWithId(draftId, null);
      useLandingDraftStore.getState().setDraftContent(
        draftId,
        {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "hello" }] },
          ],
        },
        null,
      );
      // The list of accounts cannot be read, which holds Send.
      updateProvidersQuery({
        providers: undefined,
        status: "error",
        fetching: false,
        stale: false,
      });
      mountComposer(draftId, null);
      selectCodexHarness();
      const editor = await screen.findByTestId("composer-editor");
      // The button is drawn anew, and marked off in ARIA, while it says why.
      const send = () => screen.getByRole("button", { name: "Send" });
      act(() => sendDraftOnceReady(draftId, "full_access", pressedHost(null)));
      expect(send().getAttribute("aria-disabled")).toBe("true");

      await change(editor);
      act(() => setCodexProviderQuery("success", false));
      await waitFor(() =>
        expect(send().getAttribute("aria-disabled")).toBeNull(),
      );
      expect(createEpic).not.toHaveBeenCalled();

      await userEvent.click(send());
      await waitFor(() => expect(createEpic).toHaveBeenCalledTimes(1));
      expect(
        JSON.stringify(
          payloadAt(createEpic.mock.calls[0]?.[0], [
            "chat",
            "initialMessage",
            "content",
          ]),
        ),
      ).toContain(sentFragment);
    },
  );
});
