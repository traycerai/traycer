/**
 * The website after another tab ended the sign-in: what the page says and
 * offers while text typed in it is not saved yet.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WEB_SESSION_KEY } from "@traycer-clients/shared/auth/web-session/record";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { HostedSignInGate } from "@/components/auth/hosted-sign-in-gate";
import { Toaster } from "@/components/ui/sonner";
import { setWebApp } from "@/lib/mobile-app";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";

const left = vi.hoisted(() => vi.fn());
vi.mock("@/lib/windows/browser-unload-protection", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  leavePageOnPurpose: left,
}));
vi.mock("@/lib/auth/web-sign-out-cleanup", () => ({
  cleanUpAfterSignOut: () => Promise.resolve(),
}));

const WORDS = "words for a new bot";
const runnerHost = new MockRunnerHost({
  signInUrl: "https://auth.traycer.invalid/sign-in",
  authnBaseUrl: "http://localhost:5005",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: false,
  traycerCli: undefined,
});

let locks: FakeWebLocks;
beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  locks = installFakeWebLocks();
  setWebApp(true);
  left.mockReset();
  signIn("a");
});
afterEach(() => {
  cleanup();
  // The stores let go of this case's drafts.
  useAuthStore.getState().setSignedOut();
  locks.restore();
  setWebApp(false);
  vi.useRealTimers();
});

function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.test` },
      { userId, username: userId },
      [],
    );
}

function Page(): ReactNode {
  const signedIn = useAuthStore((state) => state.status === "signed-in");
  return signedIn ? null : <HostedSignInGate />;
}

function open(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <Page />
        <Toaster />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
}

const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

async function typeText(text: string): Promise<void> {
  act(() => {
    useNewConversationModalStore.getState().setContent("epic-1", {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    });
  });
  await pass(0);
}

const type = () => typeText(WORDS);

/** The browser has no room for a write that holds `text`. */
function refuseSavesOf(text: string) {
  const write = window.localStorage.setItem.bind(window.localStorage);
  return vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation((key, value) => {
      if (value.includes(text))
        throw new DOMException("quota", "QuotaExceededError");
      write(key, value);
    });
}

/** Another tab ends the sign-in, or with `userId` fills the slot. */
function slotHolds(userId: string | null): void {
  localStorage.setItem(
    WEB_SESSION_KEY,
    JSON.stringify({
      v: 1,
      session:
        userId === null
          ? null
          : {
              token: `${userId}-token`,
              refreshToken: `${userId}-refresh`,
              savedAt: "2026-01-01T00:00:00.000Z",
              user: {
                id: userId,
                email: `${userId}@example.test`,
                name: userId,
              },
              rotationCode: null,
            },
    }),
  );
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: WEB_SESSION_KEY }));
  });
}

const signOut = () => act(() => useAuthStore.getState().setSignedOut());

const stored = (): string => JSON.stringify({ ...window.localStorage });
const press = (name: string): void => {
  fireEvent.click(screen.getByRole("button", { name }));
};

it("shows the words and Retry after a sign-out that follows the refusal, and leaves once they are saved", async () => {
  open();
  const allow = locks.refuseRequests();
  await type();
  expect(screen.getByText("Your draft hasn't been saved.")).toBeTruthy();

  signOut();
  await pass(1_000);
  expect(screen.getByText(WORDS)).toBeTruthy();
  press("Retry");
  await pass(1_000);
  expect(screen.getByText(WORDS)).toBeTruthy();
  expect(left).not.toHaveBeenCalled();

  allow();
  press("Retry");
  await pass(1_000);

  expect(stored()).toContain(WORDS);
  expect(left).toHaveBeenCalledOnce();
});

it("leaves without the words only when the person says so", async () => {
  open();
  const allow = locks.refuseRequests();
  await type();
  signOut();
  await pass(60_000);
  expect(left).not.toHaveBeenCalled();

  press("Leave without saving");
  await pass(1_000);

  expect(left).toHaveBeenCalledOnce();
  allow();
  expect(stored()).not.toContain(WORDS);
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  ).toBe(true);
});

it("says what it waits for when the save takes longer than a moment", async () => {
  open();
  const grant = locks.holdGrants();
  await type();
  signOut();
  await pass(999);
  expect(screen.queryByText(WORDS)).toBeNull();
  await pass(1);
  expect(screen.getByText(WORDS)).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Leave without saving" }),
  ).toBeTruthy();
  expect(left).not.toHaveBeenCalled();

  grant();
  await pass(0);

  expect(stored()).toContain(WORDS);
  expect(left).toHaveBeenCalledOnce();
});

it("shows the notice again to the next person after a switch cleared it", async () => {
  open();
  const allow = locks.refuseRequests();
  await type();

  act(() => signIn("b"));
  await pass(1_000);
  expect(screen.getByText("Your draft hasn't been saved.")).toBeTruthy();
  expect(screen.queryByText(WORDS)).toBeNull();

  allow();
  press("Retry");
  await pass(1_000);
  expect(stored()).toContain(WORDS);
});

it("shows the notice again at the next refusal once the person closed it", async () => {
  open();
  const allow = locks.refuseRequests();
  await type();
  await pass(1_000);
  press("Close toast");
  await pass(1_000);
  expect(screen.queryByText("Your draft hasn't been saved.")).toBeNull();

  await type();
  await pass(1_000);

  expect(screen.getByText("Your draft hasn't been saved.")).toBeTruthy();
  allow();
});

const OTHERS = "A draft from another account isn't saved.";

it("never shows one person's words to the next, or lets them drop them", async () => {
  open();
  const allow = locks.refuseRequests();
  await type();
  signOut();
  await pass(1_000);
  expect(screen.getByText(WORDS)).toBeTruthy();

  // Somebody else signs in in another tab, is let in here, and leaves.
  slotHolds("b");
  expect(screen.queryByText(WORDS)).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Leave without saving" }),
  ).toBeNull();
  act(() => signIn("b"));
  await pass(0);
  slotHolds(null);
  signOut();
  await pass(2_000);

  expect(screen.queryByText(WORDS)).toBeNull();
  expect(screen.getByText(OTHERS, { exact: false })).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Leave without saving" }),
  ).toBeNull();
  press("Sign in in a new tab");
  await pass(0);
  expect(runnerHost.openedExternalLinks.at(-1)).toContain("/login");
  expect(left).not.toHaveBeenCalled();

  allow();
  press("Retry");
  await pass(1_000);
  expect(left).toHaveBeenCalled();
  signIn("a");
  await pass(0);
  expect(
    JSON.stringify(
      useNewConversationModalStore.getState().draftPatchesByEpicId,
    ),
  ).toContain(WORDS);
});

it("drops only the next person's own words when they leave without saving", async () => {
  open();
  const allow = locks.refuseRequests();
  await type();
  act(() => signIn("b"));
  await typeText("words of b");
  signOut();
  await pass(1_000);
  expect(screen.getByText("words of b")).toBeTruthy();
  expect(screen.queryByText(WORDS)).toBeNull();

  press("Leave without saving");
  await pass(3_000);
  expect(screen.getByText(OTHERS, { exact: false })).toBeTruthy();
  expect(left).not.toHaveBeenCalled();

  allow();
  press("Retry");
  await pass(1_000);
  expect(left).toHaveBeenCalledOnce();
  expect(stored()).toContain(WORDS);
  expect(stored()).not.toContain("words of b");
});

const BOX = { epicId: "epic-1", chatId: "chat-1" };
const box = () => useComposerDraftStore.getState();
const say = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

it("still saves the clear of a sent message when the person drops what they typed after it", async () => {
  open();
  act(() => box().setSnapshot(BOX, say("sent message"), null));
  await pass(0);
  const draftId = readComposerDraftSnapshot(BOX).draftId ?? "";
  expect(stored()).toContain("sent message");
  const grant = locks.holdGrants();
  act(() => {
    box().fenceAndDetachSubmittedDraft(BOX, draftId, {
      clearAndRetire: "host-1",
    });
    box().setSnapshot(BOX, say("typed after"), null);
  });
  signOut();
  await pass(1_000);
  expect(screen.getByText("typed after")).toBeTruthy();
  expect(screen.queryByText("sent message")).toBeNull();

  press("Leave without saving");
  grant();
  await pass(1_000);

  expect(left).toHaveBeenCalledOnce();
  act(() => signIn("a"));
  await pass(0);
  const row = readComposerDraftSnapshot(BOX);
  expect(JSON.stringify(row.content)).not.toContain("sent message");
  expect(JSON.stringify(row.content)).not.toContain("typed after");
  expect(box().pendingSubmittedDraftDeletes).toHaveProperty([draftId]);
});

it("does not wait for ever for the clear of a sent message", async () => {
  open();
  act(() => box().setSnapshot(BOX, say("sent message"), null));
  await pass(0);
  const draftId = readComposerDraftSnapshot(BOX).draftId ?? "";
  const allow = locks.refuseRequests();
  act(() =>
    box().fenceAndDetachSubmittedDraft(BOX, draftId, {
      clearAndRetire: "host-1",
    }),
  );
  signOut();
  await pass(2_000);

  expect(screen.queryByText("sent message")).toBeNull();
  expect(left).toHaveBeenCalledOnce();
  allow();
});

it("shows only what is still not saved, with its attachments named", async () => {
  open();
  const hold = locks.holdGrants();
  await type();
  act(() =>
    box().setSnapshot(
      BOX,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "for a chat" }],
          },
          {
            type: "fileAttachment",
            attrs: {
              id: "f1",
              hash: "a".repeat(64),
              fileName: "plan.pdf",
              mediaType: "application/pdf",
              size: 3,
              uploadState: "stored",
            },
          },
        ],
      },
      null,
    ),
  );
  signOut();
  await pass(1_000);
  expect(screen.getByText(/for a chat/).textContent).toContain("plan.pdf");
  expect(screen.getByText(WORDS)).toBeTruthy();

  const refused = refuseSavesOf("for a chat");
  hold();
  await pass(0);
  expect(screen.queryByText(WORDS)).toBeNull();
  expect(screen.getByText(/for a chat/)).toBeTruthy();

  refused.mockRestore();
  press("Retry");
  await pass(1_000);
  expect(left).toHaveBeenCalledOnce();
});
