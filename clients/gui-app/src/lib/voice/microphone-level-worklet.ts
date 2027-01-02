import {
  LEVEL_EVERY_MS,
  MICROPHONE_LEVEL_PROCESSOR,
} from "./microphone-level-protocol";

/**
 * How loud the microphone is, measured on the audio thread: a hidden window's
 * timers run once a second, and people call with the app in the background. Only
 * the level leaves this thread, never the sound.
 *
 * Loaded with `audioWorklet.addModule` from a same-origin asset that Vite
 * builds (`?worker&url` in `microphone-level.ts`).
 */

// The scope a worklet runs in, which the DOM library does not describe.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  processor: new () => AudioWorkletProcessor,
): void;

/**
 * The end of each stretch that is measured. A key press is loud for about 50 ms,
 * no longer than the gap between two measurements, so one of them at most has it.
 */
const MEASURED_MS = 50;

class MicrophoneLevelProcessor extends AudioWorkletProcessor {
  private readonly stretch = Math.round((sampleRate * LEVEL_EVERY_MS) / 1000);
  private readonly measured = Math.round((sampleRate * MEASURED_MS) / 1000);
  private frame = 0;
  private energy = 0;

  process(inputs: Float32Array[][]): boolean {
    // No channels while nothing is connected, or all of it is silent.
    for (const sample of inputs.at(0)?.at(0) ?? SILENT_QUANTUM) {
      this.frame += 1;
      if (this.frame > this.stretch - this.measured) {
        this.energy += sample * sample;
      }
      if (this.frame === this.stretch) {
        this.port.postMessage(Math.sqrt(this.energy / this.measured));
        this.frame = 0;
        this.energy = 0;
      }
    }
    return true;
  }
}

const SILENT_QUANTUM = new Float32Array(128);

registerProcessor(MICROPHONE_LEVEL_PROCESSOR, MicrophoneLevelProcessor);
