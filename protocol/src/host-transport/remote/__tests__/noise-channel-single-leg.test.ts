import { beforeEach, describe, expect, it, vi } from "vitest";
import { NoiseDecryptError } from "../../../crypto/noise/errors";
import {
  NoiseHandshakeState,
  type NoiseHandshakeConfig,
} from "../../../crypto/noise/handshake-state";
import {
  SINGLE_LEGS,
  singleLeg,
  type Leg,
} from "../../__tests__/noise-single-leg";
import { NoiseChannel } from "../noise-channel";

/** Each leg alone, against the app's initiator channel. */

// The config the channel's hybrid initiator is made from.
const seam = vi.hoisted(() => ({
  initiator: null as NoiseHandshakeConfig | null,
}));

vi.mock("../../../crypto/noise/index", async (importActual) => {
  const actual =
    await importActual<typeof import("../../../crypto/noise/index")>();
  const state = await import("../../../crypto/noise/handshake-state");
  return {
    ...actual,
    createInitiatorHandshakeV2: () => {
      if (seam.initiator === null) throw new Error("no initiator config");
      return state.NoiseHandshakeState.create(seam.initiator);
    },
  };
});

beforeEach(() => {
  seam.initiator = null;
});

async function falseReply(
  leg: Leg,
  truth: boolean,
): Promise<{
  readonly message0: Uint8Array;
  readonly rebuilt0: Uint8Array;
  readonly channel: NoiseChannel;
  readonly reply: Uint8Array;
}> {
  const run = singleLeg(leg, truth);
  seam.initiator = run.honest();
  const channel = await NoiseChannel.begin(
    run.staticKeys.publicKey,
    run.pq.publicKey,
  );
  const message0 = await channel.writeInitiatorMessage();
  const rebuilt0 = await run.rebuildMessage0();
  const adversary = await NoiseHandshakeState.create(run.adversary());
  await adversary.readMessage(rebuilt0);
  return {
    message0,
    rebuilt0,
    channel,
    reply: await adversary.writeMessage(new Uint8Array(0)),
  };
}

describe("the app's channel and a responder holding one leg", () => {
  it.each(SINGLE_LEGS)(
    "rejects the reply of one knowing the $leg results but not $missing",
    async ({ leg }) => {
      const run = await falseReply(leg, false);

      await expect(run.channel.readResponderMessage(run.reply)).rejects.toThrow(
        NoiseDecryptError,
      );

      expect(run.channel.isEstablished()).toBe(false);
    },
  );

  it.each(SINGLE_LEGS)(
    "accepts the same construction once it also has $missing (control)",
    async ({ leg }) => {
      const run = await falseReply(leg, true);
      // The channel ran the injected config, or these would differ.
      expect(run.rebuilt0).toEqual(run.message0);

      await run.channel.readResponderMessage(run.reply);

      expect(run.channel.isEstablished()).toBe(true);
    },
  );
});
