import {
  CALL,
  dial,
  dialLive,
  engines,
  events,
  okMint,
  setUpCall,
  settle,
  tearDownCall,
  world,
} from "./call-controller-harness";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  MintedVoiceSelection,
  VoiceSelectionCapability,
  VoiceSessionMintFetchResult,
} from "@traycer-clients/shared/host-client/voice-sessions";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

const CHOICE: VoiceSelectionCapability = {
  version: 1,
  defaultVoice: "alloy",
  voices: ["alloy", "verse"],
  exactVoiceRenewal: true,
};

function offerVoices(capability: VoiceSelectionCapability | null): void {
  world().availability.mockImplementation(() =>
    Promise.resolve({
      kind: "ok",
      available: true,
      voiceSelection: capability,
    }),
  );
}

/** A minted session whose answer says `selection` about its voice. */
function speaking(
  id: string,
  selection: MintedVoiceSelection,
): VoiceSessionMintFetchResult {
  const minted = okMint(id);
  if (minted.kind !== "ok") throw new Error("expected a minted session");
  return {
    ...minted,
    session: { ...minted.session, voiceSelection: selection },
  };
}

function askedVoices() {
  return world().mint.mock.calls.map(([, request]) => ({
    voice: request.voice,
    voicePolicy: request.voicePolicy,
  }));
}

beforeEach(setUpCall);
afterEach(tearDownCall);

describe("the voice a call asks for", () => {
  it.each([
    {
      server: "offers a choice",
      capability: CHOICE,
      selection: {
        kind: "valid",
        requestedVoice: null,
        effectiveVoice: "alloy",
        reason: "default",
      } satisfies MintedVoiceSelection,
    },
    {
      server: "offers none",
      capability: null,
      selection: { kind: "absent" } satisfies MintedVoiceSelection,
    },
  ])(
    "names none on a server that $server",
    async ({ capability, selection }) => {
      offerVoices(capability);
      world().mint.mockImplementation(() =>
        Promise.resolve(speaking("vs1", selection)),
      );

      await dialLive(CALL);

      expect(askedVoices()).toEqual([{ voice: null, voicePolicy: null }]);
    },
  );

  it("asks a renewal for exactly the voice confirmed first", async () => {
    offerVoices(CHOICE);
    world()
      .mint.mockImplementationOnce(() =>
        Promise.resolve(
          speaking("vs1", {
            kind: "valid",
            requestedVoice: null,
            effectiveVoice: "alloy",
            reason: "default",
          }),
        ),
      )
      .mockImplementationOnce(() =>
        Promise.resolve(
          speaking("vs2", {
            kind: "valid",
            requestedVoice: "alloy",
            effectiveVoice: "alloy",
            reason: "selected",
          }),
        ),
      );
    await dialLive(CALL);

    act(() => events().onClosed("vendor"));
    await settle();

    expect(askedVoices().at(1)).toEqual({
      voice: "alloy",
      voicePolicy: "exact",
    });
    expect(useVoiceSessionStore.getState().phase).toBe("live");
    expect(engines).toHaveLength(2);
  });

  it("refuses a session that does not confirm the voice, and ends it", async () => {
    offerVoices(CHOICE);

    await dial(CALL);

    expect(useVoiceSessionStore.getState()).toMatchObject({
      phase: "idle",
      refusal: "voice-unconfirmed",
    });
    expect(world().endRoute.mock.calls).toEqual([["user-1-token", "vs1"]]);
  });

  it("hides Call and mints nothing when the call's own read says voice is off", async () => {
    world().availability.mockImplementationOnce(() =>
      Promise.resolve({
        kind: "ok",
        available: false,
        voiceSelection: null,
      }),
    );

    await dial(CALL);

    expect(useVoiceSessionStore.getState()).toMatchObject({
      phase: "idle",
      refusal: "calls-unavailable",
      availability: "dormant",
    });
    expect(world().mint).not.toHaveBeenCalled();
  });

  it("refuses as unavailable, minting nothing, when the voices cannot be read", async () => {
    world().availability.mockImplementationOnce(() =>
      Promise.resolve({ kind: "network-error", detail: "offline" }),
    );

    await dial(CALL);

    expect(useVoiceSessionStore.getState()).toMatchObject({
      phase: "idle",
      refusal: "unavailable",
    });
    expect(world().mint).not.toHaveBeenCalled();
  });
});
