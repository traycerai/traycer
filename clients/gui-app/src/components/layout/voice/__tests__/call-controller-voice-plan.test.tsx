import {
  CALL,
  dial,
  dialLive,
  engines,
  okMint,
  renew,
  setUpCall,
  tearDownCall,
  world,
} from "./call-controller-harness";
import { act, render, screen } from "@testing-library/react";
import {
  defaultScheduler,
  notifyManager,
  QueryClientProvider,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  MintedVoiceSelection,
  VoiceSelectionCapability,
  VoiceSessionMintFetchResult,
} from "@traycer-clients/shared/host-client/voice-sessions";
import { CallVoiceSettingsRow } from "@/components/settings/voice-settings-section";
import type { VoiceAvailability } from "@/hooks/voice/use-voice-availability-query";
import { voiceQueryKeys } from "@/lib/query-keys";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";
import { CallVoiceNotice } from "../call-voice-notice";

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

/** Settles once the cache holds a catalogue of exactly `voices`. */
function voicesOffered(voices: ReadonlyArray<string>): Promise<void> {
  const client = world().queryClient;
  const offered = Promise.withResolvers<void>();
  const stop = client.getQueryCache().subscribe(() => {
    const held = client.getQueriesData<VoiceAvailability>({
      queryKey: voiceQueryKeys.availabilityAll(),
    });
    const found = held.some(
      ([, data]) => data?.voiceSelection?.voices.join() === voices.join(),
    );
    if (!found) return;
    stop();
    offered.resolve();
  });
  return offered.promise;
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

/** The server's answer to a mint that asked for `requestedVoice`. */
function answered(
  id: string,
  requestedVoice: string | null,
  effectiveVoice: string,
  reason: "selected" | "default" | "unavailable",
): VoiceSessionMintFetchResult {
  return speaking(id, {
    kind: "valid",
    requestedVoice,
    effectiveVoice,
    reason,
  });
}

beforeEach(setUpCall);
afterEach(() => {
  notifyManager.setScheduler(defaultScheduler);
  tearDownCall();
  useSettingsStore.setState({ callVoice: null });
});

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

    await renew();

    expect(askedVoices().at(1)).toEqual({
      voice: "alloy",
      voicePolicy: "exact",
    });
    expect(useVoiceSessionStore.getState().phase).toBe("live");
    expect(engines).toHaveLength(2);
  });

  it("asks for the voice chosen on this device, taking the default in its place", async () => {
    offerVoices(CHOICE);
    useSettingsStore.setState({ callVoice: "verse" });
    world().mint.mockImplementation(() =>
      Promise.resolve(answered("vs1", "verse", "verse", "selected")),
    );

    await dialLive(CALL);

    expect(askedVoices()).toEqual([
      { voice: "verse", voicePolicy: "fallback" },
    ]);
    expect(useVoiceSessionStore.getState().voiceNotice).toBeNull();
  });

  it("goes on in the server's voice when the chosen one is not offered, saying both, and renews on the voice that speaks", async () => {
    offerVoices(CHOICE);
    useSettingsStore.setState({ callVoice: "cedar" });
    world()
      .mint.mockImplementationOnce(() =>
        Promise.resolve(answered("vs1", "cedar", "alloy", "unavailable")),
      )
      .mockImplementationOnce(() =>
        Promise.resolve(answered("vs2", "alloy", "alloy", "selected")),
      );

    await dialLive(CALL);
    render(<CallVoiceNotice />);

    expect(screen.getByRole("status").textContent).toBe(
      "Cedar isn't available now. This call uses Alloy.",
    );

    useSettingsStore.setState({ callVoice: "verse" });
    await renew();

    expect(askedVoices().at(1)).toEqual({
      voice: "alloy",
      voicePolicy: "exact",
    });
    expect(useVoiceSessionStore.getState().phase).toBe("live");
  });

  it("renews on the voice it opened with after the setting changes mid-call", async () => {
    offerVoices(CHOICE);
    useSettingsStore.setState({ callVoice: "verse" });
    world()
      .mint.mockImplementationOnce(() =>
        Promise.resolve(answered("vs1", "verse", "verse", "selected")),
      )
      .mockImplementationOnce(() =>
        Promise.resolve(answered("vs2", "verse", "verse", "selected")),
      );
    await dialLive(CALL);

    useSettingsStore.setState({ callVoice: null });
    await renew();

    expect(askedVoices().at(1)).toEqual({
      voice: "verse",
      voicePolicy: "exact",
    });
    expect(useVoiceSessionStore.getState().phase).toBe("live");
  });

  it("ends the call when a renewal's voice is no longer offered", async () => {
    offerVoices(CHOICE);
    world()
      .mint.mockImplementationOnce(() =>
        Promise.resolve(answered("vs1", null, "alloy", "default")),
      )
      .mockImplementationOnce(() =>
        Promise.resolve({ kind: "voice-unavailable" }),
      );
    await dialLive(CALL);

    await renew();

    expect(useVoiceSessionStore.getState()).toMatchObject({
      phase: "idle",
      endReason: "voice-unavailable",
    });
    expect(world().mint).toHaveBeenCalledTimes(2);
  });

  it("no longer offers in Settings a voice that a renewal was refused for", async () => {
    offerVoices(CHOICE);
    useSettingsStore.setState({ callVoice: "verse" });
    world()
      .mint.mockImplementationOnce(() =>
        Promise.resolve(answered("vs1", "verse", "verse", "selected")),
      )
      .mockImplementationOnce(() =>
        Promise.resolve({ kind: "voice-unavailable" }),
      );
    await dialLive(CALL);
    // The cache tells its readers on a timer turn by default, which fake
    // timers would hold: a microtask here, so the row's update can be awaited.
    notifyManager.setScheduler(queueMicrotask);
    render(
      <QueryClientProvider client={world().queryClient}>
        <CallVoiceSettingsRow />
      </QueryClientProvider>,
    );
    const control = screen.getByRole("combobox", { name: "Voice for calls" });
    expect(control.textContent).toBe("Verse");

    offerVoices({ ...CHOICE, voices: ["alloy"] });
    const reread = voicesOffered(["alloy"]);
    await renew();
    await act(async () => {
      await reread;
    });

    expect(control.textContent).toBe("Verse (unavailable)");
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
