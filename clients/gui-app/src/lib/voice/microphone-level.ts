import { appLogger, describeLogError } from "@/lib/logger";
import { SPEAKING_RMS } from "./audio-level";
import {
  LEVEL_EVERY_MS,
  MICROPHONE_LEVEL_PROCESSOR,
} from "./microphone-level-protocol";
import microphoneLevelWorkletUrl from "./microphone-level-worklet.ts?worker&url";

/** Loud measurements in a row that are a sound: a single key press is one. */
const LOUD_IN_A_ROW = 2;
/** Quiet ones in a row that show the microphone can tell quiet from sound. */
const QUIET_IN_A_ROW = 1_000 / LEVEL_EVERY_MS;
const CHECK_EVERY_MS = 250;
/** Checks in a row that found no measurement: one is a page that was busy. */
const MISSED_CHECKS = 2;

export interface MicrophoneLevelWatch {
  /** Whether the track carries the microphone: not while it is muted. */
  setCapturing(capturing: boolean): void;
  /** Stops watching: nothing is reported from here on. */
  stop(): void;
}

/**
 * Watches the track the call already has and reports with every measurement
 * whether the microphone picks up a sound, for as long as its word can be
 * trusted ({@link onHealthy}).
 *
 * It is trusted once it has shown a second of quiet, and while its context runs,
 * its measurements come on time and the track is not digital silence. A changed
 * microphone must show its quiet again. It is never trusted where the browser
 * has no audio context or refuses the worklet.
 */
export function watchMicrophoneLevel(
  stream: MediaStream,
  onSound: (sounding: boolean) => void,
  onHealthy: (healthy: boolean) => void,
): MicrophoneLevelWatch {
  let context: AudioContext;
  try {
    context = new AudioContext();
  } catch (error) {
    appLogger.warn("[voice] microphone level context failed", {
      error: describeLogError(error),
    });
    return { setCapturing: () => undefined, stop: () => undefined };
  }
  const source = context.createMediaStreamSource(stream);
  let node: AudioWorkletNode | null = null;
  let capturing = true;
  let stopped = false;
  let healthy = false;
  let hasShownQuiet = false;
  let loudRow = 0;
  let quietRow = 0;
  let missedChecks = 0;

  const reportHealth = (next: boolean): void => {
    if (next === healthy) return;
    healthy = next;
    onHealthy(healthy);
  };
  const startOver = (): void => {
    loudRow = 0;
    quietRow = 0;
    reportHealth(false);
  };
  const onLevel = (level: number): void => {
    if (!capturing) return;
    missedChecks = 0;
    if (level === 0) {
      startOver();
      return;
    }
    const isLoud = level >= SPEAKING_RMS;
    loudRow = isLoud ? loudRow + 1 : 0;
    quietRow = isLoud ? 0 : quietRow + 1;
    hasShownQuiet ||= quietRow >= QUIET_IN_A_ROW;
    reportHealth(hasShownQuiet && context.state === "running");
    if (healthy) onSound(loudRow >= LOUD_IN_A_ROW);
  };
  const onContextState = (): void => {
    if (context.state !== "running") startOver();
  };
  const onDeviceChange = (): void => {
    hasShownQuiet = false;
    startOver();
  };
  const warn = (what: string, error: unknown): void => {
    appLogger.warn(`[voice] microphone level ${what} failed`, {
      error: describeLogError(error),
    });
  };

  const load = async (): Promise<void> => {
    await context.audioWorklet.addModule(microphoneLevelWorkletUrl);
    if (stopped) return;
    node = new AudioWorkletNode(context, MICROPHONE_LEVEL_PROCESSOR, {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: "explicit",
    });
    node.port.onmessage = (event: MessageEvent<number>) => onLevel(event.data);
    source.connect(node);
  };
  void load().catch((error: unknown) => {
    // A context closed meanwhile refuses what it was still loading.
    if (!stopped) warn("worklet", error);
  });
  if (context.state === "suspended") {
    void context.resume().catch((error: unknown) => warn("resume", error));
  }
  context.addEventListener("statechange", onContextState);
  navigator.mediaDevices.addEventListener("devicechange", onDeviceChange);
  const check = setInterval(() => {
    missedChecks += 1;
    if (missedChecks >= MISSED_CHECKS) startOver();
  }, CHECK_EVERY_MS);

  return {
    setCapturing: (next) => {
      capturing = next;
      if (!capturing) startOver();
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      clearInterval(check);
      context.removeEventListener("statechange", onContextState);
      navigator.mediaDevices.removeEventListener(
        "devicechange",
        onDeviceChange,
      );
      source.disconnect();
      if (node !== null) node.port.onmessage = null;
      node?.disconnect();
      void context.close().catch((error: unknown) => warn("close", error));
    },
  };
}
