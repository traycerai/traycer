import {
  CALL,
  USER_ID,
  SETTINGS,
  chat,
  driver,
  endCall,
  openChat,
  say,
  sentMessages,
  setUpCall,
  settle,
  tearDownCall,
  world,
} from "./call-controller-harness";
import { act, render } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useFollowedChatSessionHandle } from "@/lib/registries/chat-session-registry";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import { authQueryKeys } from "@/lib/query-keys";
import { authUserQueryOptions } from "@/hooks/auth/use-auth-user-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  useVoiceSessionStore,
  type LandingCallSubmission,
} from "@/stores/voice/voice-session-store";

function OpenedChat() {
  useFollowedChatSessionHandle(CALL.epicId, CALL.chatId, CALL.hostId);
  return null;
}

async function releaseChat(): Promise<void> {
  render(
    <RunnerHostProvider runnerHost={world().runner}>
      <QueryClientProvider client={world().queryClient}>
        <OpenedChat />
      </QueryClientProvider>
    </RunnerHostProvider>,
  );
  await settle();
  openChat(chat(CALL.chatId));
  await settle();
}

beforeEach(setUpCall);
afterEach(tearDownCall);

it("waits for the chat before minting and sends the first spoken message with landing model, access and computer", async () => {
  const submit = vi.fn<(call: LandingCallSubmission) => void>();
  const start = driver().startLanding;
  chat(CALL.chatId).autoOpen = false;
  chat(CALL.chatId).spokenSendSupported = true;
  act(() => start("draft-1", true, submit));
  await settle();
  expect(submit).toHaveBeenCalledOnce();
  expect(world().mint).not.toHaveBeenCalled();
  const settings = {
    ...SETTINGS,
    model: "landing-model",
    permissionMode: "full_access" as const,
  };
  act(() =>
    submit.mock.calls[0][0].opened({ target: CALL, emptySettings: settings }),
  );
  await settle();
  expect(world().mint).not.toHaveBeenCalled();
  openChat(chat(CALL.chatId));
  await settle();
  expect(world().mint).toHaveBeenCalledOnce();
  expect(useVoiceSessionStore.getState().focus).toEqual(CALL);
  await say("Check the build");
  expect(sentMessages(chat(CALL.chatId))).toMatchObject([
    { spoken: true, settings },
  ]);
});

it.each(["before opened", "after opened"] as const)(
  "End $order creates no line or voice session even when the chat opens later",
  async (order) => {
    const submit = vi.fn<(call: LandingCallSubmission) => void>();
    chat(CALL.chatId).autoOpen = false;
    chat(CALL.chatId).spokenSendSupported = true;
    act(() => driver().startLanding("draft-1", true, submit));
    await settle();
    if (order === "after opened") {
      act(() =>
        submit.mock.calls[0][0].opened({
          target: CALL,
          emptySettings: SETTINGS,
        }),
      );
      await settle();
    }
    await endCall();
    if (order === "before opened")
      act(() =>
        submit.mock.calls[0][0].opened({
          target: CALL,
          emptySettings: SETTINGS,
        }),
      );
    await releaseChat();
    expect(useVoiceSessionStore.getState()).toMatchObject({
      phase: "idle",
      endReason: null,
      refusal: null,
    });
    expect(world().mint).not.toHaveBeenCalled();
  },
);

it("refuses an empty landing call before submission when microphone access is denied", async () => {
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: () =>
        Promise.reject(new DOMException("Denied", "NotAllowedError")),
    },
  });
  const submit = vi.fn<(call: LandingCallSubmission) => void>();
  const start = driver().startLanding;
  act(() => start("draft-1", true, submit));
  await settle();
  expect(submit).not.toHaveBeenCalled();
  expect(world().mint).not.toHaveBeenCalled();
});

it("keeps the typed submission when microphone access is denied", async () => {
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: () =>
        Promise.reject(new DOMException("Denied", "NotAllowedError")),
    },
  });
  const submit = vi.fn<(call: LandingCallSubmission) => void>();
  const start = driver().startLanding;
  act(() => start("draft-1", false, submit));
  await settle();
  expect(submit).toHaveBeenCalledOnce();
  expect(submit.mock.calls[0][0].empty).toBe(false);
  expect(world().mint).not.toHaveBeenCalled();
});

it.each([
  { label: "fresh zero", age: 0, total: 0, submitted: false },
  { label: "stale zero", age: 120_000, total: 0, submitted: true },
  { label: "unknown", age: 0, total: undefined, submitted: true },
  { label: "positive fraction", age: 0, total: 0.0005, submitted: true },
])("uses the cached balance for $label", async ({ age, total, submitted }) => {
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  const options = authUserQueryOptions(world().auth, false, USER_ID);
  world().queryClient.setQueryDefaults(options.queryKey, {
    staleTime: 60_000,
  });
  const user = createAuthenticatedUserFixture(undefined);
  const cachedUser: AuthenticatedUser = {
    ...user,
    user: { ...user.user, id: USER_ID },
    userSubscription: {
      ...user.userSubscription,
      ...(total === undefined ? {} : { totalPlanCredits: total }),
    },
  };
  world().queryClient.setQueryData<AuthenticatedUser | null>(
    authQueryKeys.user(world().auth),
    cachedUser,
    { updatedAt: Date.now() - age },
  );
  const cached = world()
    .queryClient.getQueryCache()
    .find({ queryKey: options.queryKey, exact: true });
  if (cached === undefined) throw new Error("Expected cached balance");
  expect(cached.isStaleByTime(60_000)).toBe(age > 0);
  const submit = vi.fn<(call: LandingCallSubmission) => void>();
  const start = driver().startLanding;
  act(() => start("draft-1", true, submit));
  await settle();
  expect(submit).toHaveBeenCalledTimes(submitted ? 1 : 0);
  expect(world().mint).not.toHaveBeenCalled();
});

it.each(["opened first", "refused first"] as const)(
  "keeps the destination after microphone refusal: %s",
  async (order) => {
    const mic = Promise.withResolvers<MediaStream>();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: () => mic.promise },
    });
    const submit = vi.fn<(call: LandingCallSubmission) => void>();
    act(() => driver().startLanding("draft-1", false, submit));
    await settle();
    if (order === "opened first") {
      act(() =>
        submit.mock.calls[0][0].opened({ target: CALL, emptySettings: null }),
      );
      expect(useVoiceSessionStore.getState().placedFrom).toEqual(CALL);
    }
    await act(async () => {
      mic.reject(new DOMException("Denied", "NotAllowedError"));
      await mic.promise.catch(() => undefined);
    });
    await settle();
    if (order === "refused first")
      act(() =>
        submit.mock.calls[0][0].opened({ target: CALL, emptySettings: null }),
      );
    expect(useVoiceSessionStore.getState()).toMatchObject({
      placedFrom: CALL,
      landingDraftId: null,
      refusal: "microphone-denied",
    });
    expect(world().mint).not.toHaveBeenCalled();
  },
);

it.each(["microphone first", "chat first"] as const)(
  "mints exactly once for a typed landing call with %s",
  async (order) => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mic = Promise.withResolvers<MediaStream>();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: () => mic.promise },
    });
    const submit = vi.fn<(call: LandingCallSubmission) => void>();
    chat(CALL.chatId).autoOpen = false;
    chat(CALL.chatId).spokenSendSupported = true;
    act(() => driver().startLanding("draft-1", false, submit));
    await settle();
    if (order === "microphone first") {
      mic.resolve(stream);
      await settle();
    }
    act(() =>
      submit.mock.calls[0][0].opened({ target: CALL, emptySettings: null }),
    );
    await settle();
    if (order === "chat first") {
      await releaseChat();
      expect(world().mint).not.toHaveBeenCalled();
      mic.resolve(stream);
      await settle();
    } else {
      await releaseChat();
    }
    await settle();
    expect(world().mint).toHaveBeenCalledOnce();
  },
);
