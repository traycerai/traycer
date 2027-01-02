/**
 * The microphone level's worklet, run in a stand-in for the audio thread's
 * scope: the free global `sampleRate`, a base `AudioWorkletProcessor` with a
 * `port`, and `registerProcessor`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MICROPHONE_LEVEL_PROCESSOR } from "../microphone-level-protocol";

const QUANTUM = 128;
const RATE = 48_000;

interface Processor {
  process(inputs: Float32Array[][]): boolean;
}

let levels: number[];
let registered: { readonly name: string; readonly make: () => Processor };

async function loadProcessor(rate: number): Promise<Processor> {
  vi.stubGlobal("sampleRate", rate);
  await import("../microphone-level-worklet");
  return registered.make();
}

/** Hands over whole quanta until at least `samples` have been processed. */
function feed(
  processor: Processor,
  samples: number,
  valueAt: (sample: number) => number,
): void {
  for (let start = 0; start < samples; start += QUANTUM) {
    const channel = Float32Array.from({ length: QUANTUM }, (_, index) =>
      valueAt(start + index),
    );
    processor.process([[channel]]);
  }
}

beforeEach(() => {
  vi.resetModules();
  levels = [];
  class FakeProcessor {
    readonly port = {
      postMessage(level: number): void {
        levels.push(level);
      },
    };
  }
  vi.stubGlobal("AudioWorkletProcessor", FakeProcessor);
  vi.stubGlobal(
    "registerProcessor",
    (name: string, processor: new () => Processor) => {
      registered = { name, make: () => new processor() };
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the microphone level worklet", () => {
  it("posts the RMS of the sound once for each 100 ms", async () => {
    const processor = await loadProcessor(RATE);
    expect(registered.name).toBe(MICROPHONE_LEVEL_PROCESSOR);

    feed(processor, RATE, () => 0.5);

    expect(levels).toHaveLength(10);
    for (const level of levels) expect(level).toBeCloseTo(0.5);
  });

  it("hears a burst of 50 ms in one level at most, wherever it begins", async () => {
    const processor = await loadProcessor(RATE);
    const samplesPerMs = RATE / 1000;
    const offsets = Array.from({ length: 20 }, (_, index) => index * 5);
    // Each burst gets its own half second, so no level holds two of them.
    const spacing = 500 * samplesPerMs;
    const starts = offsets.map(
      (offset, index) => index * spacing + (100 + offset) * samplesPerMs,
    );

    feed(processor, offsets.length * spacing, (sample) =>
      starts.some(
        (start) => sample >= start && sample < start + 50 * samplesPerMs,
      )
        ? 0.5
        : 0,
    );

    const heard = offsets.map((offset, index) => ({
      offset,
      levels: levels
        .slice(index * 5, (index + 1) * 5)
        .filter((level) => level >= 0.01).length,
    }));
    expect(heard.filter((burst) => burst.levels > 1)).toEqual([]);
  });

  it.each([
    { source: "an input without channels", inputs: [[]] },
    { source: "no input at all", inputs: [] },
  ])("counts $source as silence", async ({ inputs }) => {
    const processor = await loadProcessor(RATE);

    for (let quantum = 0; quantum < RATE / QUANTUM; quantum += 1) {
      processor.process(inputs);
    }

    expect(levels).toEqual(Array.from({ length: 10 }, () => 0));
  });

  it("asks to be kept alive on every quantum, with sound or without", async () => {
    const processor = await loadProcessor(RATE);
    const sound = [[new Float32Array(QUANTUM).fill(0.5)]];

    // Past the first level, so that the quantum that posts it is among them.
    const answers = Array.from({ length: 40 }, () => [
      processor.process(sound),
      processor.process([[]]),
      processor.process([]),
    ]).flat();

    expect(answers).toEqual(Array.from({ length: 120 }, () => true));
    expect(levels).not.toEqual([]);
  });

  it("still posts ten levels a second at 44100 samples a second", async () => {
    const processor = await loadProcessor(44_100);

    feed(processor, 44_100, () => 0.5);

    expect(levels).toHaveLength(10);
  });
});
