/**
 * The microphone the `call-controller-microphone*` suites watch: a fake audio
 * context and worklet node whose port a test posts levels to, under the real
 * level watch.
 *
 * The levels must keep coming whenever time passes, as from a real microphone,
 * so these suites pass time through {@link hearLevels}.
 */
import {
  CALL,
  advance,
  dial,
  hearVoiceWithLevelDetection,
  readingMs,
  remoteSpeaking,
  stream,
  voiceSays,
  watchRealMicrophone,
} from "./call-controller-harness";
import { act } from "@testing-library/react";
import { vi, type Mock } from "vitest";
import { appLogger } from "@/lib/logger";
import { FIRST_HAND_OVER_DELAY_MS } from "@/lib/voice/call";
import { LEVEL_EVERY_MS } from "@/lib/voice/microphone-level-protocol";

export const QUIET = 0.001;
export const SPEECH = 0.05;
export const MUTED = 0;

export class FakeAudioNode {
  readonly connect = vi.fn<() => void>();
  readonly disconnect = vi.fn<() => void>();
}

export class FakeWorkletNode extends FakeAudioNode {
  readonly port: {
    onmessage: ((event: MessageEvent<number>) => void) | null;
  } = { onmessage: null };
}

export class FakeAudioContext extends EventTarget {
  state: AudioContextState = "running";
  readonly source = new FakeAudioNode();
  readonly resume = vi.fn<() => Promise<void>>(() => Promise.resolve());
  readonly close = vi.fn<() => Promise<void>>(() => Promise.resolve());
  readonly createMediaStreamSource = () => this.source;

  constructor(readonly audioWorklet: { readonly addModule: Mock }) {
    super();
  }
}

export interface FakeMicrophone {
  readonly contexts: ReadonlyArray<FakeAudioContext>;
  readonly nodes: ReadonlyArray<FakeWorkletNode>;
  readonly devices: EventTarget;
  readonly getUserMedia: Mock<() => Promise<typeof stream>>;
  readonly addModule: Mock<() => Promise<void>>;
}

let current: FakeMicrophone | null = null;

export function microphone(): FakeMicrophone {
  if (current === null) throw new Error("installMicrophone did not run");
  return current;
}

/** After `setUpCall`, whose plain `mediaDevices` this replaces. */
export function installMicrophone(): void {
  const contexts: FakeAudioContext[] = [];
  const nodes: FakeWorkletNode[] = [];
  const devices = new EventTarget();
  const getUserMedia = vi.fn<() => Promise<typeof stream>>(() =>
    Promise.resolve(stream),
  );
  const addModule = vi.fn<() => Promise<void>>(() => Promise.resolve());
  vi.stubGlobal(
    "AudioContext",
    class extends FakeAudioContext {
      constructor() {
        super({ addModule });
        contexts.push(this);
      }
    },
  );
  vi.stubGlobal(
    "AudioWorkletNode",
    class extends FakeWorkletNode {
      constructor() {
        super();
        nodes.push(this);
      }
    },
  );
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: Object.assign(devices, { getUserMedia }),
  });
  watchRealMicrophone();
  current = { contexts, nodes, devices, getUserMedia, addModule };
}

export function audioContext(): FakeAudioContext {
  const found = microphone().contexts.at(-1);
  if (found === undefined) throw new Error("no audio context was made");
  return found;
}

export function workletNode(): FakeWorkletNode {
  const found = microphone().nodes.at(-1);
  if (found === undefined) throw new Error("no worklet node was made");
  return found;
}

/** One level after each stretch of the time that passes. */
export async function hearLevels(level: number, ms: number): Promise<void> {
  if (ms % LEVEL_EVERY_MS !== 0) throw new Error(`${ms} ms is no whole level`);
  for (let passed = 0; passed < ms; passed += LEVEL_EVERY_MS) {
    await advance(LEVEL_EVERY_MS);
    act(() => {
      // Nothing listens where the worklet never loaded.
      microphone()
        .nodes.at(-1)
        ?.port.onmessage?.(new MessageEvent("message", { data: level }));
    });
  }
}

/** Long enough in quiet for the level to have shown that it can tell. */
export const PROVING_MS = 1_100;

/**
 * A live call past the voice's first wait, whose two level watches are both
 * trusted.
 */
export async function dialHearing(): Promise<void> {
  await dial(CALL);
  await hearLevels(QUIET, FIRST_HAND_OVER_DELAY_MS);
  hearVoiceWithLevelDetection();
  await hearLevels(QUIET, PROVING_MS);
}

/**
 * The voice says `line` aloud to its end while `pass` lets the time go by, as
 * the case's microphone has it then.
 */
export async function readAloud(
  line: string,
  pass: (ms: number) => Promise<void>,
): Promise<void> {
  hearVoiceWithLevelDetection();
  remoteSpeaking(true);
  voiceSays(line);
  await pass(Math.ceil(readingMs(line) / LEVEL_EVERY_MS) * LEVEL_EVERY_MS);
  remoteSpeaking(false);
}

/** What a call logs at its end if there was nothing to count. */
export const NOTHING_COUNTED = {
  textsHeld: 0,
  endedByLimit: 0,
  longestHoldMs: 0,
  wasReliable: false,
  cutReadings: 0,
  untimedReadings: 0,
  soundsPastVoice: 0,
  fencedYeses: 0,
};

/** The counts that calls log from now on, one entry to a line. */
export function watchCounts(): () => ReadonlyArray<unknown> {
  const info = vi.spyOn(appLogger, "info");
  return () =>
    info.mock.calls
      .filter(([message]) => message === "[voice] counted in the call")
      .map(([, counts]) => counts);
}
