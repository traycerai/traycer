import { act } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ProviderAuth } from "@traycer/protocol/host/provider-schemas";
import {
  answerHost,
  CODEX_READY,
  createChatCalls,
  deferred,
  mocks,
  mount,
  resolvePendingCreate,
  SANDBOX_HOST,
  seed,
  SEEDED,
  SEND_ID,
  waitForCreateChats,
  type HostAnswers,
} from "@/components/sandboxes/__tests__/pending-sandbox-send-fixture";
import { pinProfile } from "@/components/providers/__tests__/profile-pin-fixtures";
import { DEFAULT_ACCOUNT_SETTLE_WAIT_MS } from "@/hooks/providers/use-signed-out-terminal-default-account";
import { providerRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";

const WORK_PROFILE = pinProfile({
  profileId: "work",
  label: "Work",
  kind: "managed",
  enabled: true,
  authStatus: "authenticated",
  aliases: [],
  personNotice: null,
  terminalOnThisComputer: false,
  otherNames: [],
});

/** Codex on the sandbox, with its own login in the given state. */
function codexAccounts(input: {
  readonly ownLogin: ProviderAuth["status"];
  readonly authPending: boolean;
  readonly profiles: readonly (typeof WORK_PROFILE)[];
}): HostAnswers {
  return {
    harnesses: CODEX_READY.harnesses,
    providers: [
      {
        ...providerRow("codex", { status: "installed" }),
        auth: {
          status: input.ownLogin,
          badgeText: null,
          label: null,
          detail: null,
        },
        authPending: input.authPending,
        profiles: [...input.profiles],
      },
    ],
  };
}

const SIGNED_OUT_WITH_PROFILE = codexAccounts({
  ownLogin: "unauthenticated",
  authPending: false,
  profiles: [WORK_PROFILE],
});

/** A new chat whose message box had no account picked at Send. */
const FOLLOWING_DEFAULT = {
  ...SEEDED,
  send: { accountFollowsDefault: true as const },
};

/** Keeps the create unanswered, so the saved send stays readable. */
function holdCreate() {
  const create =
    deferred<Awaited<NonNullable<typeof mocks.createChatDeferred>>>();
  mocks.createChatDeferred = create.promise;
  return create;
}

function sentProfileIds(): ReadonlyArray<string | null | undefined> {
  const input = createChatCalls()[0].input;
  return [input.settings?.profileId, input.initialMessage?.settings.profileId];
}

async function advance(milliseconds: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

describe("a waiting message with no account picked, at delivery", () => {
  it("takes the first usable profile when the computer's own login is signed out", async () => {
    seed(FOLLOWING_DEFAULT);
    const create = holdCreate();
    answerHost(SANDBOX_HOST, SIGNED_OUT_WITH_PROFILE);
    mount();

    try {
      await waitForCreateChats(1);
      expect(sentProfileIds()).toEqual(["work", "work"]);
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID]?.settings
          .profileId,
      ).toBeNull();
    } finally {
      await resolvePendingCreate(create);
    }
  });

  it("waits for pending sign-ins to settle before it picks the profile", async () => {
    seed(FOLLOWING_DEFAULT);
    answerHost(
      SANDBOX_HOST,
      codexAccounts({
        ownLogin: "unknown",
        authPending: true,
        profiles: [WORK_PROFILE],
      }),
    );
    mount();

    await advance(1_000);
    expect(createChatCalls()).toEqual([]);

    answerHost(SANDBOX_HOST, SIGNED_OUT_WITH_PROFILE);
    await waitForCreateChats(1);
    expect(sentProfileIds()).toEqual(["work", "work"]);
  });

  it("sends with no profile after the settle wait when nothing usable arrives", async () => {
    seed(FOLLOWING_DEFAULT);
    answerHost(
      SANDBOX_HOST,
      codexAccounts({
        ownLogin: "unauthenticated",
        authPending: false,
        profiles: [],
      }),
    );
    mount();

    await advance(DEFAULT_ACCOUNT_SETTLE_WAIT_MS - 1);
    expect(createChatCalls()).toEqual([]);

    await advance(1);
    await waitForCreateChats(1);
    expect(sentProfileIds()).toEqual([null, null]);
  });

  it("keeps the computer's own login when the person chose it, signed out or not", async () => {
    seed(SEEDED);
    answerHost(SANDBOX_HOST, SIGNED_OUT_WITH_PROFILE);
    mount();

    // Well inside the settle wait: `waitFor` gives up after one second.
    await waitForCreateChats(1);
    expect(sentProfileIds()).toEqual([null, null]);
  });

  it("sends at once with the own login when it is signed in", async () => {
    seed(FOLLOWING_DEFAULT);
    answerHost(
      SANDBOX_HOST,
      codexAccounts({
        ownLogin: "authenticated",
        authPending: false,
        profiles: [WORK_PROFILE],
      }),
    );
    mount();

    await waitForCreateChats(1);
    expect(sentProfileIds()).toEqual([null, null]);
  });
});
