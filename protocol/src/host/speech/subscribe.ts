// Open one subscription per dictation session. The client segments utterances
// by mic start and stop, with no server-side voice activity detection. Only
// audio frames carry paired binary PCM16 mono bytes. A host worker decodes
// the utterance offline. Audio stays on the device. On flush, any final
// transcript precedes `flushed`, which can arrive even without text.
import { z } from "zod";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

const textFrameFields = {
  hasBinaryPayload: lazySchema(() => z.literal(false)),
} as const;

export const speechDictateOpenRequestSchema = lazySchema(() =>
  z.object({
    // BCP-47-ish language hint or "auto". Single-language models may ignore it.
    language: z.string(),
    // Report the actual AudioContext rate in Hz for host resampling. Browsers
    // may use the hardware rate even when the client requests 16 kHz.
    sampleRate: z.number().int().positive(),
  }),
);
export type SpeechDictateOpenRequest = z.infer<
  typeof speechDictateOpenRequestSchema
>;

export const speechDictateServerFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("ready"),
      ...textFrameFields,
      modelId: z.string(),
      sampleRate: z.number().int().positive(),
    }),
    z.object({
      kind: z.literal("transcript"),
      ...textFrameFields,
      text: z.string(),
      isFinal: z.boolean(),
    }),
    // Sent after a `flush`/`stop` once the host has finished transcribing all
    // buffered audio - the client waits for this before closing so a slow decode
    // never drops the final transcript.
    z.object({
      kind: z.literal("flushed"),
      ...textFrameFields,
    }),
    z.object({
      kind: z.literal("error"),
      ...textFrameFields,
      code: z.string(),
      message: z.string(),
    }),
  ]),
);
export type SpeechDictateServerFrame = z.infer<
  typeof speechDictateServerFrameSchema
>;

export const speechDictateClientFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    // Raw PCM16 mono bytes ride the paired binary WS frame - the only client
    // frame that carries a binary payload.
    z.object({
      kind: z.literal("audio"),
      hasBinaryPayload: z.literal(true),
    }),
    // Finalize the utterance (user pressed stop / released push-to-talk): the
    // host transcribes the buffered audio and replies `flushed`. The renderer
    // then closes the socket, which ends the session (onClose).
    z.object({
      kind: z.literal("flush"),
      ...textFrameFields,
    }),
  ]),
);
export type SpeechDictateClientFrame = z.infer<
  typeof speechDictateClientFrameSchema
>;

export const speechDictateV10 = defineStreamRpcContract({
  method: "speech.dictate",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: speechDictateOpenRequestSchema,
  serverFrameSchema: speechDictateServerFrameSchema,
  clientFrameSchema: speechDictateClientFrameSchema,
});
