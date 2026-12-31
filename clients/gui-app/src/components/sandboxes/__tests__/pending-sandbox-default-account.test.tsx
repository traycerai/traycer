import { useState } from "react";
import { z } from "zod";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { ProviderAuth } from "@traycer/protocol/host/provider-schemas";
import {
  answerHost,
  CODEX_DOWNLOADING,
  CODEX_READY,
  createChatCalls,
  deferred,
  deliveryLines,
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
import {
  DEFAULT_ACCOUNT_SETTLE_WAIT_MS,
  useDeferredDefaultProfileId,
} from "@/hooks/providers/use-signed-out-terminal-default-account";
import {
  PICKED_SETTINGS,
  providerRow,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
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

const PERSONAL_PROFILE = pinProfile({
  profileId: "personal",
  label: "Personal",
  kind: "managed",
  enabled: true,
  authStatus: "authenticated",
  aliases: [],
  personNotice: null,
  terminalOnThisComputer: false,
  otherNames: [],
});

/** A message whose box had filled `profileId` in by itself. */
function filledIn(profileId: string) {
  return {
    ...SEEDED,
    send: {
      accountFollowsDefault: true as const,
      settings: { ...PICKED_SETTINGS, profileId },
    },
  };
}

/** No time passes: what goes out here did not wait. */
async function expectSentAtOnce(profileId: string | null): Promise<void> {
  await advance(0);
  expect(createChatCalls()).toHaveLength(1);
  expect(sentProfileIds()).toEqual([profileId, profileId]);
}

describe("a waiting message carrying the account its box filled in", () => {
  it("takes the sandbox's usable profile when the sandbox does not list that one", async () => {
    seed(filledIn("mac-only"));
    answerHost(SANDBOX_HOST, SIGNED_OUT_WITH_PROFILE);
    mount();

    await waitForCreateChats(1);
    expect(sentProfileIds()).toEqual(["work", "work"]);
  });

  it("keeps that account when the sandbox has it, ahead of an earlier usable one", async () => {
    seed(filledIn("personal"));
    answerHost(
      SANDBOX_HOST,
      codexAccounts({
        ownLogin: "unauthenticated",
        authPending: false,
        profiles: [WORK_PROFILE, PERSONAL_PROFILE],
      }),
    );
    mount();

    await waitForCreateChats(1);
    expect(sentProfileIds()).toEqual(["personal", "personal"]);
  });

  it("goes out at once on the own login when the sandbox lacks that account", async () => {
    seed(filledIn("mac-only"));
    answerHost(
      SANDBOX_HOST,
      codexAccounts({
        ownLogin: "authenticated",
        authPending: false,
        profiles: [WORK_PROFILE],
      }),
    );
    mount();

    await expectSentAtOnce(null);
  });

  it("waits for that account while its folder is still arriving", async () => {
    seed(filledIn("personal"));
    const answer = (profile: typeof PERSONAL_PROFILE): HostAnswers =>
      codexAccounts({
        ownLogin: "authenticated",
        authPending: false,
        profiles: [profile],
      });
    answerHost(
      SANDBOX_HOST,
      answer({
        ...PERSONAL_PROFILE,
        auth: { ...PERSONAL_PROFILE.auth, status: "unknown" },
        presence: { kind: "no-home" },
      }),
    );
    mount();

    await advance(1_000);
    expect(createChatCalls()).toEqual([]);

    answerHost(SANDBOX_HOST, answer(PERSONAL_PROFILE));
    await waitForCreateChats(1);
    expect(sentProfileIds()).toEqual(["personal", "personal"]);
  });
});

describe("a waiting message on a sandbox whose own login is signed in", () => {
  it("does not wait for another account's first check", async () => {
    seed(FOLLOWING_DEFAULT);
    answerHost(
      SANDBOX_HOST,
      codexAccounts({
        ownLogin: "authenticated",
        authPending: true,
        profiles: [
          {
            ...WORK_PROFILE,
            auth: { ...WORK_PROFILE.auth, status: "unknown" },
          },
        ],
      }),
    );
    mount();

    await expectSentAtOnce(null);
  });

  it("does not wait for the last picked account, listed as unavailable", async () => {
    useComposerHarnessMemoryStore.getState().resetForTests();
    onTestFinished(() => {
      useComposerHarnessMemoryStore.getState().resetForTests();
    });
    useComposerHarnessMemoryStore
      .getState()
      .recordExplicitProfilePick("codex", "work");
    seed(FOLLOWING_DEFAULT);
    answerHost(
      SANDBOX_HOST,
      codexAccounts({
        ownLogin: "authenticated",
        authPending: false,
        profiles: [
          {
            ...WORK_PROFILE,
            auth: { ...WORK_PROFILE.auth, status: "unavailable" },
          },
        ],
      }),
    );
    mount();

    await expectSentAtOnce(null);
  });
});

describe("the one wait a message has", () => {
  const nothingUsable = codexAccounts({
    ownLogin: "unauthenticated",
    authPending: false,
    profiles: [],
  });

  it.each(["expiry", "account-positive", "other"] as const)(
    "records the first account release as %s",
    async (reason) => {
      const { lines, spend } = deliveryLines();
      seed(FOLLOWING_DEFAULT);
      answerHost(SANDBOX_HOST, nothingUsable);
      mocks.providerReadsOut.add(SANDBOX_HOST);
      mount();
      await advance(DEFAULT_ACCOUNT_SETTLE_WAIT_MS - 1);
      expect(createChatCalls()).toEqual([]);
      spend(DEFAULT_ACCOUNT_SETTLE_WAIT_MS - 1);
      if (reason !== "expiry")
        answerHost(
          SANDBOX_HOST,
          reason === "account-positive"
            ? SIGNED_OUT_WITH_PROFILE
            : { ...nothingUsable, providers: [] },
        );
      await advance(100);
      expect(sentProfileIds()).toEqual(
        reason === "account-positive" ? ["work", "work"] : [null, null],
      );
      expect(lines()).toHaveLength(1);
      expect(lines()[0]).toMatchObject({
        agentRelease: reason,
        hintAttempts: 0,
      });
      const timing = z
        .object({
          // The full list read this delivery watched start released the account.
          accountReleasedBy: z.literal("full"),
          accountQueryStartMs: z.number(),
          executableMs: z.number().nonnegative(),
          accountWaitStartMs: z.number().nonnegative(),
          agentMs: z.number().nonnegative(),
        })
        .parse(lines()[0]);
      expect(timing.executableMs).toBeLessThanOrEqual(
        timing.accountWaitStartMs,
      );
      expect(timing.agentMs - timing.accountWaitStartMs).toBeGreaterThanOrEqual(
        DEFAULT_ACCOUNT_SETTLE_WAIT_MS - 1,
      );
    },
  );

  it("is not restarted by a pause while the agent is not ready", async () => {
    const { lines } = deliveryLines();
    seed(FOLLOWING_DEFAULT);
    answerHost(SANDBOX_HOST, nothingUsable);
    mount();

    await advance(DEFAULT_ACCOUNT_SETTLE_WAIT_MS - 1_000);
    answerHost(SANDBOX_HOST, {
      harnesses: CODEX_DOWNLOADING.harnesses,
      providers: nothingUsable.providers?.map((provider) => ({
        ...provider,
        managedInstallState: { status: "downloading" as const, percent: 40 },
      })),
    });
    await advance(1_000);
    expect(createChatCalls()).toEqual([]);

    answerHost(SANDBOX_HOST, nothingUsable);
    await expectSentAtOnce(null);
    expect(lines()[0]).toMatchObject({ agentRelease: "expiry" });
  });

  it("is each message's own on the same box", async () => {
    const providers = {
      native: null,
      providers: [...(nothingUsable.providers ?? [])],
    };
    const hook = renderHook(
      (requestId: string) =>
        useDeferredDefaultProfileId(
          {
            requestId,
            active: true,
            hostId: SANDBOX_HOST,
            harnessId: "codex",
            profileId: null,
            accountFollowsDefault: true,
            providers,
            providerUpdatedAt: 0,
            harnesses: nothingUsable.harnesses,
            catalogUpdatedAt: 0,
          },
          useState<string | null>(null),
        ),
      { initialProps: "first" },
    );
    await advance(DEFAULT_ACCOUNT_SETTLE_WAIT_MS);
    expect(hook.result.current.waiting).toBe(false);

    hook.rerender("second");
    await advance(DEFAULT_ACCOUNT_SETTLE_WAIT_MS - 1);
    expect(hook.result.current.waiting).toBe(true);

    await advance(1);
    expect(hook.result.current.waiting).toBe(false);
  });
});
