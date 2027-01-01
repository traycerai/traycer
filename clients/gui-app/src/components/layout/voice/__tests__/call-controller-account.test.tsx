import {
  callbacksOf,
  CALL,
  SETTINGS,
  chat,
  dial,
  dialLive,
  endCall,
  engine,
  engines,
  okMint,
  say,
  sentMessages,
  sentTexts,
  setUpCall,
  settle,
  speak,
  tearDownCall,
  world,
} from "./call-controller-harness";
import { create } from "zustand";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  installPayers,
  atlas,
  birch,
} from "@/lib/traycer-accounts/__tests__/paying-accounts";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { act, renderHook } from "@testing-library/react";
import { useShownPayer } from "@/hooks/traycer-accounts/use-shown-payer";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VoiceSessionMintFetchResult } from "@traycer-clients/shared/host-client/voice-sessions";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { ExternalSession } from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

const useRoster = create(() => ({ ready: false }));
vi.mock(
  "@/hooks/providers/use-providers-list-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/providers/use-providers-list-query")
    >()),
    useProvidersListForClient: (
      _client: unknown,
      { enabled }: { enabled: boolean },
    ) => ({
      data:
        useRoster().ready && enabled
          ? { providers: [], traycerProfileScope: "personal-and-seats" }
          : undefined,
    }),
  }),
);

function call() {
  return useVoiceSessionStore.getState();
}

/** Another window's session arrives: that account, or token, holds this one. */
async function adopt(userId: string, token: string): Promise<void> {
  const fixture = createAuthenticatedUserFixture(undefined);
  const session: ExternalSession = {
    status: "signed-in",
    token,
    profile: { userId, userName: userId, email: `${userId}@example.com` },
    user: { ...fixture, user: { ...fixture.user, id: userId } },
  };
  act(() => world().auth.applyExternalSession(session));
  await settle();
  expect(useAuthStore.getState().contextMetadata?.userId).toBe(userId);
}

/** The server rejects the access token and the refresh: same user, unverified. */
async function suspendSignIn(): Promise<void> {
  vi.stubGlobal("fetch", () =>
    Promise.resolve(new Response(null, { status: 401 })),
  );
  await act(async () => {
    await world().auth.revalidateCurrentContext();
  });
  expect(useAuthStore.getState().status).toBe("unverified");
}

/** Holds the next mint until the returned function answers it. */
function holdMint(): () => Promise<void> {
  let answer: (result: VoiceSessionMintFetchResult) => void = () => undefined;
  world().mint.mockImplementationOnce(
    () =>
      new Promise<VoiceSessionMintFetchResult>((resolve) => {
        answer = resolve;
      }),
  );
  return async () => {
    answer(okMint("vs-late"));
    await settle();
  };
}

beforeEach(setUpCall);
afterEach(tearDownCall);

describe("words on the chat's paying account", () => {
  beforeEach(() => {
    installPayers(CALL.hostId, birch);
    useComposerHarnessMemoryStore
      .getState()
      .recordExplicitProfilePick("traycer", "traycer:team:team-a");
  });
  afterEach(() => {
    useRoster.setState({ ready: false });
  });
  it("holds words for the list and then sends on the remembered team", async () => {
    const server = chat(CALL.chatId);
    server.settings = { ...SETTINGS, harnessId: "traycer", profileId: null };
    await dialLive(CALL);
    await say("wait for Atlas");
    expect(sentMessages(server)).toEqual([]);
    expect(useUnsentMessageStore.getState().messages).toEqual({});
    act(() => useRoster.setState({ ready: true }));
    await settle();
    expect(sentTexts(server)).toEqual(["wait for Atlas"]);
    expect(sentMessages(server)).toMatchObject([
      { settings: { profileId: "traycer:team:team-a" }, accountContext: atlas },
    ]);
  });
  it.each([
    "only the call open",
    "a background view still waiting for accounts",
  ])("continues held speech on the new default with %s", async (view) => {
    const server = chat(CALL.chatId);
    server.settings = { ...SETTINGS, harnessId: "traycer", profileId: null };
    server.spokenSendSupported = true;
    useRoster.setState({ ready: true });
    await dialLive(CALL);
    act(() =>
      callbacksOf(server).onConnectionStatus(
        "reconnecting",
        null,
        null,
        "held",
      ),
    );
    await say("deploy it");
    // Ending the call saves its last words. The next call is the only view with an answer.
    await endCall();
    expect(sentMessages(server)).toEqual([]);
    expect(
      Object.values(useUnsentMessageStore.getState().messages),
    ).toMatchObject([
      {
        spoken: true,
        settings: { profileId: "traycer:team:team-a" },
        accountContext: atlas,
      },
    ]);
    if (view !== "only the call open") {
      const handle = __getChatSessionRegistryForTests().peek(
        CALL.epicId,
        CALL.chatId,
        CALL.hostId,
      );
      if (!handle) throw new Error("missing held conversation");
      renderHook(
        () =>
          useShownPayer({
            handle,
            hostId: CALL.hostId,
            client: null,
            resting: undefined,
            active: false,
          }),
        {
          wrapper: ({ children }) => (
            <QueryClientProvider client={world().queryClient}>
              {children}
            </QueryClientProvider>
          ),
        },
      );
    }
    await dialLive(CALL);
    act(() =>
      useComposerHarnessMemoryStore
        .getState()
        .recordExplicitProfilePick("traycer", "traycer:team:team-b"),
    );
    act(() =>
      callbacksOf(server).onConnectionStatus("open", null, null, "continued"),
    );
    expect(sentTexts(server)).toEqual(["deploy it"]);
    expect(sentMessages(server)).toMatchObject([
      { settings: { profileId: "traycer:team:team-b" }, accountContext: birch },
    ]);
  });
  it("keeps words on an unavailable chat account as Not sent", async () => {
    const server = chat(CALL.chatId);
    server.settings = {
      ...SETTINGS,
      harnessId: "traycer",
      profileId: "traycer:team:missing",
    };
    useRoster.setState({ ready: true });
    await dialLive(CALL);
    await say("keep this here");
    expect(sentMessages(server)).toEqual([]);
    expect(
      Object.values(useUnsentMessageStore.getState().messages),
    ).toMatchObject([
      {
        chatId: CALL.chatId,
        spoken: true,
        settings: { profileId: "traycer:team:missing" },
        content: { content: [{ content: [{ text: "keep this here" }] }] },
      },
    ]);
  });
});

describe("whose call it is", () => {
  it("ends as account when another account signs in, sending none of its words and ending nothing under that account", async () => {
    const server = chat(CALL.chatId);
    await dialLive(CALL);
    await suspendSignIn();
    await say("waiting words");
    speak("open words");

    await adopt("user-2", "user-2-token");

    expect(call()).toMatchObject({ phase: "idle", endReason: "account" });
    expect(sentMessages(server)).toEqual([]);
    expect(useUnsentMessageStore.getState().messages).toEqual({});
    expect(world().endRoute).not.toHaveBeenCalled();
    expect(engine().close).toHaveBeenCalled();
  });

  it("ends as session-changed on a sign-out, with nothing sent", async () => {
    await dialLive(CALL);
    speak("open words");
    // The line is the signed-out person's, so it is gone again at once.
    const reasons: Array<string | null> = [];
    const unsubscribe = useVoiceSessionStore.subscribe((state) => {
      reasons.push(state.endReason);
    });

    await act(async () => {
      await world().auth.signOut();
    });
    await settle();
    unsubscribe();

    expect(call().phase).toBe("idle");
    expect(reasons).toContain("session-changed");
    expect(sentMessages(chat(CALL.chatId))).toEqual([]);
    expect(useUnsentMessageStore.getState().messages).toEqual({});
  });

  it("holds words said while the sign-in is suspended, and sends them once, in order, when it is live again", async () => {
    await dialLive(CALL);
    await suspendSignIn();

    await say("first thing");
    await say("second thing");
    expect(sentTexts(chat(CALL.chatId))).toEqual([]);
    // Another window verified the account again.
    await adopt("user-1", "user-1-token");

    expect(sentTexts(chat(CALL.chatId))).toEqual([
      "first thing",
      "second thing",
    ]);
  });

  it("keeps the waiting words as Not sent when the call is ended while the sign-in is suspended", async () => {
    await dialLive(CALL);
    await suspendSignIn();
    await say("waiting words");
    speak("open words");

    await endCall();

    expect(call().phase).toBe("idle");
    expect(sentMessages(chat(CALL.chatId))).toEqual([]);
    expect(
      Object.values(useUnsentMessageStore.getState().messages),
    ).toMatchObject([{ spoken: true }, { spoken: true }]);
  });

  it("refuses as session-changed a dial whose sign-in is retired while its mint is out, and mints no more", async () => {
    const answerMint = holdMint();
    await dial(CALL);
    vi.spyOn(world().runner.tokenStore, "deleteIfAccount").mockRejectedValue(
      new Error("the credentials file is locked"),
    );

    await act(async () => {
      await world().auth.signOut();
    });
    await answerMint();

    expect(call()).toMatchObject({
      phase: "idle",
      refusal: "session-changed",
    });
    expect(world().mint).toHaveBeenCalledOnce();
    expect(engines).toHaveLength(1);
  });

  it("ends a session minted after End under the call's own account, once", async () => {
    const answerMint = holdMint();
    await dial(CALL);

    await endCall();
    await answerMint();

    expect(world().endRoute.mock.calls).toEqual([["user-1-token", "vs-late"]]);
    expect(world().mint).toHaveBeenCalledOnce();
  });

  it("keeps the call through a rotation of the account's token, and ends it under the new one", async () => {
    await dialLive(CALL);

    await adopt("user-1", "user-1-rotated");
    expect(call().phase).toBe("live");
    await say("still here");
    await endCall();

    expect(sentTexts(chat(CALL.chatId))).toEqual(["still here"]);
    expect(world().endRoute.mock.calls).toEqual([["user-1-rotated", "vs1"]]);
  });
});
