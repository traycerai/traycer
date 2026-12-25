// Load the shared boundary mocks before importing the components under test.
import {
  answerHost,
  CODEX_READY,
  CODEX_UNAVAILABLE,
  createChatCalls,
  type HostAnswers,
  mocks,
  mountDroppableStrip,
  SANDBOX_HOST,
  seed,
  SEEDED,
  SURFACE,
} from "./pending-sandbox-send-fixture";
import { createElement, type ReactNode } from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, renderHook, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useProvidersChangedHostIds } from "@/hooks/providers/use-providers-changed-host";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  harnessRow,
  opencodeProviderRow,
  PICKED_SETTINGS,
  providerRow,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import type { PendingSandboxSend } from "@/stores/sandboxes/pending-sandbox-send-store";

const START = Date.parse("2026-12-24T23:00:00Z");

const pass = (ms: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/** This window has had a handshake with the sandbox's host. */
function handshake(): void {
  recordNegotiatedHostManifest(SANDBOX_HOST, {
    "epic.createChat": { major: 1, minor: 2 },
    "agent.gui.listHarnesses": { major: 1, minor: 0 },
  });
}

/** A new chat's message waiting on a sandbox the create has made. */
function seedCreating(
  step: "booting" | "applying",
  send: Partial<PendingSandboxSend>,
): void {
  seed({ ...SEEDED, send, phase: "creating" });
  useStagedSandboxStore.getState().report(SURFACE, { step });
}

async function mountDriver(): Promise<QueryClient> {
  const { client } = mountDroppableStrip();
  await pass(0);
  return client;
}

/** The settings are applied: the message is handed to the sandbox. */
async function handOff(): Promise<void> {
  act(() => {
    useStagedSandboxStore
      .getState()
      .report(SURFACE, { phase: "handoff", step: "delivering" });
  });
  await pass(0);
}

/** The sandbox answers for its agents, a second after its last answer. */
async function answerAfter(ms: number, answers: HostAnswers): Promise<void> {
  await pass(ms);
  act(() => answerHost(SANDBOX_HOST, answers));
  await pass(0);
}

/** An early answer, then the hand-off a second later. */
async function handOffAfterEarly(
  answers: HostAnswers,
  send: Partial<PendingSandboxSend>,
): Promise<void> {
  handshake();
  seedCreating("applying", send);
  answerHost(SANDBOX_HOST, answers);
  await mountDriver();
  await pass(1_000);
  await handOff();
}

const TRAYCER_SEND: Partial<PendingSandboxSend> = {
  settings: { ...PICKED_SETTINGS, harnessId: "traycer" },
};

const TRAYCER_OFF_THERE: HostAnswers = {
  harnesses: [harnessRow("traycer", { enabled: false })],
  providers: [],
};

const TRAYCER_READY: HostAnswers = {
  harnesses: [harnessRow("traycer", { available: true })],
  providers: [
    providerRow("traycer", { status: "installed" }),
    opencodeProviderRow({ status: "installed" }, {}),
  ],
};

/** An early read still out at the hand-off, which it answers 500 ms after. */
async function answerEarlyReadAfterHandOff(
  answers: HostAnswers,
  send: Partial<PendingSandboxSend>,
): Promise<void> {
  handshake();
  seedCreating("applying", send);
  mocks.agentReadsOut.add(SANDBOX_HOST);
  await mountDriver();
  await pass(1_000);
  await handOff();
  expect(mocks.harnessRefetches).toBe(0);
  await answerAfter(500, answers);
}

const refusal = (): HTMLElement | null =>
  screen.queryByTestId("sandbox-refusal-line");

describe("asking a new sandbox for its agents before the hand-off", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: START });
  });

  it("asks for agents, not providers, while the settings apply, and holds the provider-change stream", async () => {
    handshake();
    seedCreating("applying", {});
    const client = await mountDriver();
    const held = renderHook(() => useProvidersChangedHostIds(), {
      wrapper: (props: { readonly children: ReactNode }) =>
        createElement(QueryClientProvider, { client }, props.children),
    });

    expect(mocks.agentReads).toContain(SANDBOX_HOST);
    expect(mocks.providerReads).toEqual([]);
    expect(held.result.current).toEqual([SANDBOX_HOST]);
  });

  it.each([
    {
      when: "before a handshake",
      shaken: false,
      step: "applying",
      failed: false,
    },
    { when: "while booting", shaken: true, step: "booting", failed: false },
    { when: "after a failure", shaken: true, step: "applying", failed: true },
  ] as const)("asks nothing $when", async ({ shaken, step, failed }) => {
    if (shaken) handshake();
    seedCreating(step, {});
    if (failed)
      useStagedSandboxStore.getState().report(SURFACE, {
        failure: { kind: "refused", message: "The sandbox said no." },
      });
    await mountDriver();
    await pass(1_000);

    expect(mocks.agentReads).toEqual([]);
  });

  it("sends at the hand-off on an early ready answer, without asking again", async () => {
    await handOffAfterEarly(CODEX_READY, {});

    expect(createChatCalls()).toHaveLength(1);
    expect(mocks.harnessRefetches).toBe(0);
  });

  it("asks once more about an early 'cannot run there', and sends when the new answer can", async () => {
    await handOffAfterEarly(CODEX_UNAVAILABLE, {});

    expect(refusal()).toBeNull();
    expect(createChatCalls()).toEqual([]);
    expect(mocks.harnessRefetches).toBe(1);

    await answerAfter(1_000, CODEX_READY);

    expect(createChatCalls()).toHaveLength(1);
    expect(mocks.harnessRefetches).toBe(1);
  });

  it("refuses an agent that cannot run there only on an answer more than 30 s after the early one", async () => {
    await handOffAfterEarly(CODEX_UNAVAILABLE, {});

    // The early answer is 1 s old here; this one is exactly 30 s after it.
    await answerAfter(29_000, CODEX_UNAVAILABLE);
    expect(refusal()).toBeNull();
    expect(createChatCalls()).toEqual([]);

    await answerAfter(1, CODEX_UNAVAILABLE);
    expect(refusal()).not.toBeNull();
    expect(createChatCalls()).toEqual([]);
  });

  it("does not refuse on an early 'Traycer off', and sends when the new answer says on", async () => {
    await handOffAfterEarly(TRAYCER_OFF_THERE, TRAYCER_SEND);

    expect(refusal()).toBeNull();
    expect(createChatCalls()).toEqual([]);

    await answerAfter(1_000, TRAYCER_READY);

    expect(createChatCalls()).toHaveLength(1);
  });

  it("takes the answer it asked for at the hand-off as new, when it replaced a second early read", async () => {
    handshake();
    seedCreating("applying", TRAYCER_SEND);
    answerHost(SANDBOX_HOST, TRAYCER_OFF_THERE);
    mocks.agentReadsOut.add(SANDBOX_HOST);
    await mountDriver();
    await pass(1_000);
    await handOff();
    expect(mocks.harnessRefetches).toBe(1);

    await answerAfter(500, TRAYCER_OFF_THERE);

    expect(refusal()).not.toBeNull();
    expect(createChatCalls()).toEqual([]);
  });

  describe.each([
    {
      name: "cannot run there",
      send: {},
      early: CODEX_UNAVAILABLE,
      ready: CODEX_READY,
      // The sandbox can go on repeating that check for 30 s.
      heldMs: 30_000,
    },
    {
      name: "Traycer off",
      send: TRAYCER_SEND,
      early: TRAYCER_OFF_THERE,
      ready: TRAYCER_READY,
      heldMs: 0,
    },
  ])(
    "an early read that answers '$name' only after the hand-off",
    ({ send, early, ready, heldMs }) => {
      it("refuses nothing, asks once more, and sends when the new answer is ready", async () => {
        await answerEarlyReadAfterHandOff(early, send);

        expect(refusal()).toBeNull();
        expect(createChatCalls()).toEqual([]);
        expect(mocks.harnessRefetches).toBe(1);

        await answerAfter(500, ready);

        expect(createChatCalls()).toHaveLength(1);
        expect(mocks.harnessRefetches).toBe(1);
      });

      it("refuses once a later answer that can count says the same", async () => {
        await answerEarlyReadAfterHandOff(early, send);

        await answerAfter(heldMs, early);
        expect(refusal()).toBeNull();

        await answerAfter(1, early);
        expect(refusal()).not.toBeNull();
        expect(createChatCalls()).toEqual([]);
      });
    },
  );
});
