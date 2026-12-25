// The harness installs the desktop bridge before the stores load: keep it first.
import {
  answerHost,
  CODEX_READY,
  createChatCalls,
  LANDING_SOURCE,
  mocks,
  mount,
  pendingSendSurfaceKey,
  readListAnsweringAfter,
  SANDBOX_HOST,
  seed,
  SEEDED,
  usePendingSandboxSendStore,
  useStagedSandboxStore,
} from "./marked-pending-send-harness";
import { listAnswers } from "./pending-sandbox-send-fixture";
import { act } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

const SEND = "send-marked-reads";
const SURFACE = pendingSendSurfaceKey(SEND);

const pass = (ms: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/** A Start Page message waiting while its sandbox is set up. */
function seedCreating(): void {
  seed({
    ...SEEDED,
    phase: "creating",
    send: { id: SEND, landingSource: LANDING_SOURCE },
  });
}

/** The settings are applied: the message is handed to the sandbox. */
function handOff(): void {
  act(() => {
    useStagedSandboxStore
      .getState()
      .report(SURFACE, { phase: "handoff", step: "delivering" });
  });
}

/**
 * A list read counts only when sent after the claim, to the millisecond: moves
 * the clock on as each claim is written, as time does in a real window.
 */
function passAMillisecondAtTheClaim(): void {
  const stop = usePendingSandboxSendStore.subscribe((state, previous) => {
    if (
      state.sends[SEND]?.observationRequestedAt !==
      previous.sends[SEND]?.observationRequestedAt
    )
      vi.setSystemTime(Date.now() + 1);
  });
  onTestFinished(stop);
}

describe("a Start Page message on its way to a new sandbox", () => {
  it.each([
    { name: "replaces the list read already out", answerMs: 200 },
    { name: "replaces it once, so a slow list still answers", answerMs: 700 },
  ])("$name at its claim", async ({ answerMs }) => {
    // The list answers once, the next read never does, and the ones after it
    // take `answerMs`.
    readListAnsweringAfter(answerMs);
    mocks.listSandboxes
      .mockResolvedValueOnce(listAnswers(mocks.sandboxes))
      .mockImplementationOnce(() => Promise.withResolvers<never>().promise);
    seedCreating();
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    // The next poll sends the read that is still out at the claim.
    await pass(3_000);
    expect(mocks.listSandboxes).toHaveBeenCalledTimes(2);

    passAMillisecondAtTheClaim();
    handOff();
    await pass(answerMs - 1);
    expect(createChatCalls()).toEqual([]);
    expect(mocks.listSandboxes).toHaveBeenCalledTimes(3);

    await pass(10);
    expect(createChatCalls()).toHaveLength(1);
  });

  it("asks for agents while the settings apply, and sends on an early ready answer without asking again", async () => {
    recordNegotiatedHostManifest(SANDBOX_HOST, {
      "epic.createChat": { major: 1, minor: 2 },
      "agent.gui.listHarnesses": { major: 1, minor: 0 },
    });
    seedCreating();
    useStagedSandboxStore.getState().report(SURFACE, { step: "applying" });
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    await pass(1_000);
    expect(mocks.agentReads).toContain(SANDBOX_HOST);
    expect(createChatCalls()).toEqual([]);

    handOff();
    await pass(10);

    expect(createChatCalls()).toHaveLength(1);
    expect(mocks.harnessRefetches).toBe(0);
  });
});
