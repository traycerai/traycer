import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import {
  createComposerEditorIncarnation,
  type ComposerEditorIncarnation,
} from "@/lib/composer/composer-editor-incarnation";
import { appLogger } from "@/lib/logger";
import { dictationCaptureConstraints } from "@/hooks/composer/dictation-capture-constraints";
import {
  useVoiceDictation,
  type UseVoiceDictation,
} from "@/hooks/composer/use-voice-dictation";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";
import type {
  DeviceDictationCallbacks,
  IDeviceDictationHost,
} from "@traycer-clients/shared/platform/runner-host";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  localEntry,
  personalRemoteEntry,
  poolEntry,
  teamSandboxEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";

// ---------------------------------------------------------------------------
// Module fakes. The hook's true external boundaries are the speech stream
// client (host transport), the runner host (permission IPC), and the Web
// Audio / getUserMedia browser APIs - everything else runs real.
// ---------------------------------------------------------------------------

const speech = vi.hoisted(() => {
  interface FakeSpeechCallbacks {
    readonly onReady: () => void;
    readonly onTranscript: (frame: {
      readonly text: string;
      readonly isFinal: boolean;
    }) => void;
    readonly onFlushed: () => void;
    readonly onError: (frame: {
      readonly message: string;
      readonly code: string;
    }) => void;
    readonly onConnectionStatus: (
      status: "connecting" | "open" | "closed",
      // Mirrors the real `StreamCloseReason | null`: a close can arrive with
      // no reason attached, which the hook must survive.
      reason: { readonly kind: string } | null,
    ) => void;
  }
  interface FakeSpeechOptions {
    readonly wsStreamClient: unknown;
    readonly language: string;
    readonly sampleRate: number;
    readonly callbacks: FakeSpeechCallbacks;
  }
  class FakeSpeechStreamClient {
    static instances: FakeSpeechStreamClient[] = [];
    readonly callbacks: FakeSpeechCallbacks;
    readonly sent: Uint8Array[] = [];
    flushCalls = 0;
    closeCalls = 0;
    constructor(options: FakeSpeechOptions) {
      this.callbacks = options.callbacks;
      FakeSpeechStreamClient.instances.push(this);
    }
    sendAudio(chunk: Uint8Array): void {
      this.sent.push(chunk);
    }
    flush(): void {
      this.flushCalls += 1;
    }
    close(): void {
      this.closeCalls += 1;
    }
  }
  return { FakeSpeechStreamClient };
});

vi.mock("@traycer-clients/shared/host-transport/speech-stream-client", () => ({
  SpeechStreamClient: speech.FakeSpeechStreamClient,
}));

const runnerHostState = vi.hoisted(
  (): {
    requestMicrophoneAccess: () => Promise<string>;
    deviceDictation: IDeviceDictationHost | null;
  } => ({
    requestMicrophoneAccess: () => Promise.resolve("granted"),
    deviceDictation: null,
  }),
);

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    requestMicrophoneAccess: () => runnerHostState.requestMicrophoneAccess(),
    deviceDictation: runnerHostState.deviceDictation,
  }),
}));

const streamRuntimeState = vi.hoisted(
  (): { wsStreamClient: object | null } => ({ wsStreamClient: {} }),
);

// The hook reads the person's SELECTED host, never the ambient stream: the
// selected host's directory entry decides whether it may carry the microphone,
// and its surface stream binding supplies the client.
const selectedHostState = vi.hoisted(
  (): { entry: HostDirectoryEntry | null } => ({ entry: null }),
);

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => selectedHostState.entry?.hostId ?? null,
  useDerivedEffectiveHostId: () => selectedHostState.entry?.hostId ?? null,
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => selectedHostState.entry,
}));

vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () =>
    streamRuntimeState.wsStreamClient === null
      ? null
      : { wsStreamClient: streamRuntimeState.wsStreamClient },
}));

// ---------------------------------------------------------------------------
// Browser API fakes (Web Audio + getUserMedia).
// ---------------------------------------------------------------------------

interface MinimalAudioProcessEvent {
  readonly inputBuffer: {
    getChannelData(channel: number): Float32Array;
  };
}

class FakeScriptProcessor {
  onaudioprocess: ((event: MinimalAudioProcessEvent) => void) | null = null;
  connectCalls = 0;
  disconnectCalls = 0;
  connect(): void {
    this.connectCalls += 1;
  }
  disconnect(): void {
    this.disconnectCalls += 1;
  }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  state = "running";
  readonly sampleRate = 16_000;
  readonly destination = {};
  processor: FakeScriptProcessor | null = null;
  constructor() {
    FakeAudioContext.instances.push(this);
  }
  createMediaStreamSource(_stream: unknown): {
    connect(target: unknown): void;
    disconnect(): void;
  } {
    return { connect: () => undefined, disconnect: () => undefined };
  }
  createScriptProcessor(
    _bufferSize: number,
    _inputs: number,
    _outputs: number,
  ): FakeScriptProcessor {
    const processor = new FakeScriptProcessor();
    this.processor = processor;
    return processor;
  }
  resume(): Promise<void> {
    this.state = "running";
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.state = "closed";
    return Promise.resolve();
  }
}

interface FakeMediaStream {
  getTracks(): Array<{ stop(): void }>;
}

function fakeMediaStream(): FakeMediaStream {
  return { getTracks: () => [{ stop: () => undefined }] };
}

// The composer's draft generation as the hook sees it. A test bumps `current`
// to say "the draft was sent (or replaced)"; reset to 0 before every test.
const draftBox: { current: number } = { current: 0 };
// The editor incarnation the composer reports; a remount replaces it.
const incarnationBox: { current: ComposerEditorIncarnation | null } = {
  current: null,
};

let getUserMediaImpl: () => Promise<FakeMediaStream> = () =>
  Promise.resolve(fakeMediaStream());
let getUserMediaCalls = 0;
let lastGetUserMediaConstraints: unknown = null;

const globalWithAudio = globalThis as { AudioContext?: unknown };
let originalAudioContext: unknown;
let originalMediaDevices: PropertyDescriptor | undefined;

function fireAudio(processor: FakeScriptProcessor, samples: number[]): void {
  processor.onaudioprocess?.({
    inputBuffer: { getChannelData: () => new Float32Array(samples) },
  });
}

async function flushAsync(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

function lastSpeechClient() {
  const instance = speech.FakeSpeechStreamClient.instances.at(-1);
  if (instance === undefined) {
    throw new Error("no speech client was constructed");
  }
  return instance;
}

function lastAudioContext(): FakeAudioContext {
  const instance = FakeAudioContext.instances.at(-1);
  if (instance === undefined) {
    throw new Error("no audio context was constructed");
  }
  return instance;
}

beforeEach(() => {
  draftBox.current = 0;
  incarnationBox.current = null;
  speech.FakeSpeechStreamClient.instances = [];
  FakeAudioContext.instances = [];
  streamRuntimeState.wsStreamClient = {};
  selectedHostState.entry = localEntry;
  runnerHostState.requestMicrophoneAccess = () => Promise.resolve("granted");
  runnerHostState.deviceDictation = null;
  getUserMediaCalls = 0;
  lastGetUserMediaConstraints = null;
  getUserMediaImpl = () => Promise.resolve(fakeMediaStream());
  useSettingsStore.setState({ voiceInputEnabled: true });
  originalAudioContext = globalWithAudio.AudioContext;
  globalWithAudio.AudioContext = FakeAudioContext;
  originalMediaDevices = Object.getOwnPropertyDescriptor(
    navigator,
    "mediaDevices",
  );
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: (constraints: unknown) => {
        getUserMediaCalls += 1;
        lastGetUserMediaConstraints = constraints;
        return getUserMediaImpl();
      },
    },
  });
});

afterEach(() => {
  useSettingsStore.setState({ voiceInputEnabled: true });
  globalWithAudio.AudioContext = originalAudioContext;
  if (originalMediaDevices !== undefined) {
    Object.defineProperty(navigator, "mediaDevices", originalMediaDevices);
  } else {
    Reflect.deleteProperty(navigator, "mediaDevices");
  }
  vi.restoreAllMocks();
});

function renderDictation() {
  return renderHook(() =>
    useVoiceDictation({
      language: "en",
      onText: () => undefined,
      draftIdentity: () => ({
        incarnation: incarnationBox.current,
        generation: draftBox.current,
      }),
    }),
  );
}

describe("useVoiceDictation lifecycle", () => {
  it("does not open the microphone just because the hook is mounted", () => {
    renderDictation();
    expect(getUserMediaCalls).toBe(0);
    expect(FakeAudioContext.instances).toHaveLength(0);
  });

  it("does not open the microphone when voice input is off, even if start is called", () => {
    useSettingsStore.setState({ voiceInputEnabled: false });
    const { result } = renderDictation();
    act(() => {
      result.current.start();
      result.current.toggle();
    });
    expect(result.current.state).toBe("idle");
    expect(getUserMediaCalls).toBe(0);
    expect(FakeAudioContext.instances).toHaveLength(0);
    expect(speech.FakeSpeechStreamClient.instances).toHaveLength(0);
  });

  it("releases an open microphone when voice input is turned off", async () => {
    const stop = vi.fn();
    getUserMediaImpl = () => Promise.resolve({ getTracks: () => [{ stop }] });
    const { result } = renderDictation();
    act(() => {
      result.current.start();
    });
    await flushAsync();
    act(() => {
      lastSpeechClient().callbacks.onReady();
    });
    expect(result.current.state).toBe("recording");
    expect(stop).not.toHaveBeenCalled();

    act(() => {
      useSettingsStore.setState({ voiceInputEnabled: false });
    });
    expect(stop).toHaveBeenCalled();
    expect(result.current.state).toBe("idle");
  });

  it("opens the microphone with the platform dictation constraints", async () => {
    const { result } = renderDictation();
    act(() => {
      result.current.start();
    });
    await flushAsync();
    expect(lastGetUserMediaConstraints).toEqual({
      audio: dictationCaptureConstraints(),
    });
  });

  it("surfaces an error instead of wedging in requesting when the permission IPC rejects", async () => {
    runnerHostState.requestMicrophoneAccess = () =>
      Promise.reject(new Error("ipc channel dead"));
    const { result } = renderDictation();

    act(() => {
      result.current.start();
    });
    expect(result.current.state).toBe("requesting");
    await flushAsync();

    expect(result.current.state).toBe("error");
    expect(result.current.errorMessage).toContain(
      "Could not request microphone access",
    );
  });

  it("ignores a stale getUserMedia rejection from a cancelled session (newer session unaffected)", async () => {
    let rejectFirst: (error: Error) => void = () => undefined;
    getUserMediaImpl = () =>
      new Promise<FakeMediaStream>((_resolve, reject) => {
        rejectFirst = reject;
      });
    const { result } = renderDictation();

    act(() => {
      result.current.start();
    });
    await flushAsync();
    expect(result.current.state).toBe("requesting");

    act(() => {
      result.current.cancel();
    });
    expect(result.current.state).toBe("idle");

    // A fresh session with its own (still pending) acquisition.
    getUserMediaImpl = () => new Promise<FakeMediaStream>(() => undefined);
    act(() => {
      result.current.start();
    });
    await flushAsync();
    expect(result.current.state).toBe("requesting");

    // The abandoned session's acquisition now rejects - it must not fail the
    // newer session.
    rejectFirst(new Error("device disappeared"));
    await flushAsync();

    expect(result.current.state).toBe("requesting");
    expect(result.current.errorMessage).toBeNull();
  });

  it("does not show recording on speech readiness alone while the mic prompt is still pending", async () => {
    let resolveStream: (stream: FakeMediaStream) => void = () => undefined;
    getUserMediaImpl = () =>
      new Promise<FakeMediaStream>((resolve) => {
        resolveStream = resolve;
      });
    const { result } = renderDictation();

    act(() => {
      result.current.start();
    });
    await flushAsync();

    // Speech session becomes ready while the permission prompt is still up.
    act(() => {
      lastSpeechClient().callbacks.onReady();
    });
    expect(result.current.state).toBe("requesting");

    // The prompt resolves and the capture graph wires - NOW recording begins.
    resolveStream(fakeMediaStream());
    await flushAsync();
    expect(result.current.state).toBe("recording");
  });

  it("does not show recording on a wired capture graph alone, queues audio, and flushes it on speech readiness", async () => {
    const track = vi.spyOn(Analytics.getInstance(), "track");
    const { result } = renderDictation();

    act(() => {
      result.current.start();
    });
    await flushAsync();

    // Graph is wired but the speech session has not said ready.
    const processor = lastAudioContext().processor;
    expect(processor).not.toBeNull();
    if (processor === null) throw new Error("unreachable");
    expect(result.current.state).toBe("requesting");

    // Audio produced pre-ready is queued, not sent.
    act(() => {
      fireAudio(processor, [0.25, -0.25]);
      fireAudio(processor, [0.5, -0.5]);
    });
    expect(lastSpeechClient().sent).toHaveLength(0);

    act(() => {
      lastSpeechClient().callbacks.onReady();
    });
    expect(result.current.state).toBe("recording");
    // The queued chunks were flushed in order at the transition.
    expect(lastSpeechClient().sent).toHaveLength(2);
    // Post-ready audio is sent directly.
    act(() => {
      fireAudio(processor, [0.1, -0.1]);
    });
    expect(lastSpeechClient().sent).toHaveLength(3);
    expect(
      track.mock.calls.filter(
        ([event]) => event === AnalyticsEvent.VoiceDictationStarted,
      ),
    ).toHaveLength(1);
  });

  it("cannot route a stale queued audio callback into a new session after rapid cancel/restart", async () => {
    const { result } = renderDictation();

    act(() => {
      result.current.start();
    });
    await flushAsync();
    act(() => {
      lastSpeechClient().callbacks.onReady();
    });
    expect(result.current.state).toBe("recording");

    const firstProcessor = lastAudioContext().processor;
    expect(firstProcessor).not.toBeNull();
    if (firstProcessor === null) throw new Error("unreachable");
    // A queued browser audio task holds the handler closure even after
    // teardown detaches it from the node.
    const retainedCallback = firstProcessor.onaudioprocess;
    expect(retainedCallback).not.toBeNull();

    act(() => {
      result.current.cancel();
    });
    // Teardown detached the callback from the node itself.
    expect(firstProcessor.onaudioprocess).toBeNull();

    act(() => {
      result.current.start();
    });
    await flushAsync();
    act(() => {
      lastSpeechClient().callbacks.onReady();
    });
    expect(result.current.state).toBe("recording");
    const secondClient = lastSpeechClient();
    expect(secondClient.sent).toHaveLength(0);

    // The stale task fires anyway: the generation pin must drop its PCM
    // instead of routing it into the new session's client.
    act(() => {
      retainedCallback?.({
        inputBuffer: { getChannelData: () => new Float32Array([0.7, -0.7]) },
      });
    });
    expect(secondClient.sent).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Failure-class observability. Two field reports (oss #945, #1003) were
// root-caused only by elimination because `fail()` wrote no log line at all.
// These cover the classes a support bundle actually turns on - the transport
// pair, the host error frame, the mic split, and the two paths that used to
// emit their own warn - plus the two rules that make a class worth trusting:
// a line describes THIS attempt (never the previous one), and an attempt
// produces exactly one class (a late-resolving capture task must not overwrite
// the cause that killed the session). They do not exhaust all ten classes;
// `fail()` writing the line centrally is what makes the rest structural rather
// than test-enforced.
// ---------------------------------------------------------------------------

describe("useVoiceDictation failure logging", () => {
  // Returns an accessor rather than the spy itself: naming a vitest spy's type
  // needs `ReturnType<typeof ...>`, which this repo bans (and which does not
  // type-check for an overloaded `spyOn`). Inference keeps it honest.
  function spyOnFailureLog() {
    const spy = vi
      .spyOn(appLogger, "error")
      .mockImplementation(() => undefined);
    return {
      failures: () =>
        spy.mock.calls.filter((call) => call[0] === "[voice-dictation] failed"),
      restore: () => {
        spy.mockRestore();
      },
    };
  }

  it("names not_connected when dictation starts with no host stream client", () => {
    streamRuntimeState.wsStreamClient = null;
    const log = spyOnFailureLog();
    const { result } = renderDictation();

    act(() => {
      result.current.start();
    });

    const logs = log.failures();
    expect(logs).toHaveLength(1);
    expect(logs[0][1]).toMatchObject({
      failureClass: "not_connected",
      hasStreamClient: false,
      connectionStatus: "none",
    });
    expect(result.current.failureClass).toBe("not_connected");
  });

  it("refuses to stream the microphone when the selected host is the pool", () => {
    selectedHostState.entry = poolEntry;
    const log = spyOnFailureLog();
    const { result } = renderDictation();

    act(() => {
      result.current.start();
    });

    expect(log.failures()).toHaveLength(1);
    expect(log.failures()[0][1]).toMatchObject({
      failureClass: "not_connected",
      hasStreamClient: false,
    });
    expect(speech.FakeSpeechStreamClient.instances).toHaveLength(0);
  });

  it.each([
    ["personal remote host", personalRemoteEntry],
    ["team's sandbox", teamSandboxEntry],
  ])("streams the microphone to a selected %s", async (_label, entry) => {
    selectedHostState.entry = entry;
    const { result } = renderDictation();

    await act(async () => {
      result.current.start();
      await Promise.resolve();
    });

    expect(speech.FakeSpeechStreamClient.instances).toHaveLength(1);
  });

  it("names connection_lost, with the close reason, when the stream drops mid-recording", async () => {
    const log = spyOnFailureLog();
    const { result } = renderDictation();

    act(() => {
      result.current.start();
    });
    await flushAsync();
    act(() => {
      lastSpeechClient().callbacks.onReady();
    });
    expect(result.current.state).toBe("recording");

    act(() => {
      lastSpeechClient().callbacks.onConnectionStatus("closed", {
        kind: "fatalError",
      });
    });

    const logs = log.failures();
    expect(logs).toHaveLength(1);
    expect(logs[0][1]).toMatchObject({
      failureClass: "connection_lost",
      state: "recording",
      connectionStatus: "closed",
      closeReason: "fatalError",
      sessionReady: true,
    });
    expect(result.current.failureClass).toBe("connection_lost");
  });

  it("does not throw when the close carries no reason", async () => {
    const log = spyOnFailureLog();
    const { result } = renderDictation();

    act(() => {
      result.current.start();
    });
    await flushAsync();
    act(() => {
      lastSpeechClient().callbacks.onReady();
    });

    act(() => {
      // A reasonless close - the diagnostic must not crash the failure path
      // it is meant to describe.
      lastSpeechClient().callbacks.onConnectionStatus("closed", null);
    });

    expect(log.failures()[0][1]).toMatchObject({
      failureClass: "connection_lost",
      closeReason: "none",
    });
  });

  it("names host_error_frame and carries the host's own error code", async () => {
    const log = spyOnFailureLog();
    const { result } = renderDictation();

    act(() => {
      result.current.start();
    });
    await flushAsync();

    act(() => {
      lastSpeechClient().callbacks.onError({
        message: "the on-device model is not installed",
        code: "MODEL_NOT_READY",
      });
    });

    const logs = log.failures();
    expect(logs).toHaveLength(1);
    expect(logs[0][1]).toMatchObject({
      failureClass: "host_error_frame",
      hostErrorCode: "MODEL_NOT_READY",
    });
    expect(result.current.failureClass).toBe("host_error_frame");
  });

  it("splits a denied getUserMedia from any other mic-open failure", async () => {
    const denial = new Error("blocked");
    denial.name = "NotAllowedError";
    getUserMediaImpl = () => Promise.reject(denial);
    const deniedLog = spyOnFailureLog();
    const denied = renderDictation();

    act(() => {
      denied.result.current.start();
    });
    await flushAsync();

    expect(deniedLog.failures()[0][1]).toMatchObject({
      failureClass: "permission_denied_browser",
    });
    deniedLog.restore();

    getUserMediaImpl = () => Promise.reject(new Error("device in use"));
    const otherLog = spyOnFailureLog();
    const other = renderDictation();

    act(() => {
      other.result.current.start();
    });
    await flushAsync();

    expect(otherLog.failures()[0][1]).toMatchObject({
      failureClass: "mic_open_failed",
    });
  });

  it("logs exactly one line when getUserMedia fails, not the warn it used to emit", async () => {
    const warnSpy = vi
      .spyOn(appLogger, "warn")
      .mockImplementation(() => undefined);
    const log = spyOnFailureLog();
    getUserMediaImpl = () => Promise.reject(new Error("device in use"));
    const { result } = renderDictation();

    act(() => {
      result.current.start();
    });
    await flushAsync();

    expect(log.failures()).toHaveLength(1);
    expect(
      warnSpy.mock.calls.filter((call) =>
        call[0].startsWith("[voice-dictation] microphone stream"),
      ),
    ).toHaveLength(0);
  });

  it("logs exactly one line when the audio context cannot be constructed", async () => {
    // The other path that used to emit its own warn. Both constructor forms
    // must throw: the hook retries without the sample-rate hint before giving
    // up, and only the second failure reaches fail().
    const warnSpy = vi
      .spyOn(appLogger, "warn")
      .mockImplementation(() => undefined);
    const log = spyOnFailureLog();
    globalWithAudio.AudioContext = function ThrowingAudioContext(): never {
      throw new Error("no audio device");
    };
    const { result } = renderDictation();

    act(() => {
      result.current.start();
    });
    await flushAsync();

    const failures = log.failures();
    expect(failures).toHaveLength(1);
    expect(failures[0][1]).toMatchObject({
      failureClass: "audio_context_create_failed",
    });
    expect(
      warnSpy.mock.calls.filter((call) =>
        call[0].startsWith("[voice-dictation] audio context creation"),
      ),
    ).toHaveLength(0);
  });

  it("describes THIS attempt, not the previous one, when a retry finds no host", async () => {
    // A stale `connectionStatus`/`msSinceRecordingStart` would send triage
    // after the wrong session - worse than no diagnostic at all.
    const { result, rerender } = renderDictation();

    // Attempt 1: record for real, then let the session close normally.
    act(() => {
      result.current.start();
    });
    await flushAsync();
    act(() => {
      lastSpeechClient().callbacks.onReady();
    });
    expect(result.current.state).toBe("recording");
    // Record a live status BEFORE tearing down: after cancel() the hook has
    // dropped its client reference and ignores further status callbacks, so a
    // status fired post-cancel would leave the ref null and this test would
    // assert "none" vacuously - passing even without the reset.
    act(() => {
      lastSpeechClient().callbacks.onConnectionStatus("open", null);
    });
    act(() => {
      result.current.cancel();
    });

    // Attempt 2: the host link is gone.
    streamRuntimeState.wsStreamClient = null;
    rerender();
    const log = spyOnFailureLog();
    act(() => {
      result.current.start();
    });

    const failures = log.failures();
    expect(failures).toHaveLength(1);
    expect(failures[0][1]).toMatchObject({
      failureClass: "not_connected",
      connectionStatus: "none",
      msSinceRecordingStart: null,
    });
  });

  it("clears the failure class when a new attempt starts", async () => {
    streamRuntimeState.wsStreamClient = null;
    const { result, rerender } = renderDictation();

    act(() => {
      result.current.start();
    });
    expect(result.current.failureClass).toBe("not_connected");

    // The host link comes back. `rerender` is what feeds the hook the new
    // client - mutating the module state alone leaves the previous render's
    // closure holding the null one, which is exactly the stale-session bug
    // the generation pin exists to prevent.
    streamRuntimeState.wsStreamClient = {};
    rerender();
    act(() => {
      result.current.start();
    });
    await flushAsync();

    expect(result.current.failureClass).toBeNull();
    expect(result.current.state).toBe("requesting");
  });

  it("does not carry a denied attempt's microphone remedy into a host-link failure", async () => {
    // `permissionDenied` drives the composer's "Open Settings" action. Since
    // the failure class now rides the PUBLIC Report Issue prefill, a stale flag
    // produces one self-contradicting report: code `not_connected`, next to a
    // button that opens microphone settings.
    runnerHostState.requestMicrophoneAccess = () => Promise.resolve("denied");
    const { result, rerender } = renderDictation();

    act(() => {
      result.current.start();
    });
    await flushAsync();
    expect(result.current.failureClass).toBe("permission_denied_os");
    expect(result.current.permissionDenied).toBe(true);

    // The host link is gone by the time the user retries.
    streamRuntimeState.wsStreamClient = null;
    rerender();
    act(() => {
      result.current.start();
    });

    expect(result.current.failureClass).toBe("not_connected");
    expect(result.current.permissionDenied).toBe(false);
  });

  it("does not let a late microphone acquisition overwrite the failure that killed the session", async () => {
    // The host can fail a session while the permission prompt is still up.
    // `startAudioGraph` captured the AudioContext before that await, so the
    // resumed task would find it closed and report `audio_context_not_running`
    // over the real cause - burying the class this whole change exists to
    // deliver.
    let resolveStream: (stream: FakeMediaStream) => void = () => undefined;
    getUserMediaImpl = () =>
      new Promise<FakeMediaStream>((resolve) => {
        resolveStream = resolve;
      });
    const log = spyOnFailureLog();
    const { result } = renderDictation();

    act(() => {
      result.current.start();
    });
    await flushAsync();
    // The prompt is genuinely still pending - otherwise the race under test
    // never happens and this would pass vacuously.
    expect(result.current.state).toBe("requesting");

    act(() => {
      lastSpeechClient().callbacks.onError({
        message: "the on-device model is not installed",
        code: "MODEL_NOT_READY",
      });
    });
    expect(result.current.failureClass).toBe("host_error_frame");

    // The prompt the user was still looking at now resolves.
    resolveStream(fakeMediaStream());
    await flushAsync();

    expect(log.failures()).toHaveLength(1);
    expect(result.current.failureClass).toBe("host_error_frame");
  });
});

// ---------------------------------------------------------------------------
// A late final. The host answers a flush with the transcript and then
// `flushed`; on a cold model load plus a long utterance that can take longer
// than the UI is willing to wait. The fallback returns the UI to idle after
// FINALIZE_FALLBACK_MS but leaves the session open, so a transcript that is
// merely late still lands in the composer - it used to be discarded with the
// session - and the cap closes a host that never answers at all.
//
// The constants are module-private in the hook, so the values are repeated
// here: a change to either is a change to what these tests assert.
// ---------------------------------------------------------------------------

const FINALIZE_FALLBACK_MS = 15_000;
const LATE_FINAL_CAP_MS = 60_000;
const FALLBACK_LOG = "[voice-dictation] no flushed within fallback; waiting";

describe("useVoiceDictation late final transcript", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function renderWithText() {
    const onText = vi.fn<(text: string) => void>();
    const rendered = renderHook(() =>
      useVoiceDictation({
        language: "en",
        onText,
        draftIdentity: () => ({
          incarnation: incarnationBox.current,
          generation: draftBox.current,
        }),
      }),
    );
    return { ...rendered, onText };
  }

  /** Lets pending promises settle without needing a real timer to fire. */
  async function settleFake(): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }

  function advance(ms: number): void {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  }

  /**
   * Records, then stops with fake timers armed: the state is "transcribing",
   * the host has been asked to flush, and the fallback timer is running.
   */
  async function recordThenStop(result: {
    readonly current: UseVoiceDictation;
  }) {
    act(() => {
      result.current.start();
    });
    await flushAsync();
    const client = lastSpeechClient();
    act(() => {
      client.callbacks.onReady();
    });
    expect(result.current.state).toBe("recording");
    vi.useFakeTimers();
    act(() => {
      result.current.stop();
    });
    expect(result.current.state).toBe("transcribing");
    expect(client.flushCalls).toBe(1);
    return client;
  }

  /** Stops a session that is already recording, with fake timers armed. */
  function recordThenStopAfterStart(result: {
    readonly current: UseVoiceDictation;
  }) {
    const client = lastSpeechClient();
    act(() => {
      client.callbacks.onReady();
    });
    expect(result.current.state).toBe("recording");
    vi.useFakeTimers();
    act(() => {
      result.current.stop();
    });
    return client;
  }

  it("goes idle after the fallback but keeps the session open", async () => {
    const warn = vi
      .spyOn(appLogger, "warn")
      .mockImplementation(() => undefined);
    const { result } = renderWithText();
    const client = await recordThenStop(result);

    advance(FINALIZE_FALLBACK_MS - 1);
    expect(result.current.state).toBe("transcribing");

    advance(1);
    expect(result.current.state).toBe("idle");
    // Idle for the UI, but the stream is still there for the late final.
    expect(client.closeCalls).toBe(0);
    expect(
      warn.mock.calls.filter((call) => call[0] === FALLBACK_LOG),
    ).toHaveLength(1);
  });

  it("keeps sessionOpen true from the start through the fallback's idle, until flushed ends the session", async () => {
    vi.spyOn(appLogger, "warn").mockImplementation(() => undefined);
    const { result } = renderWithText();
    expect(result.current.sessionOpen).toBe(false);
    act(() => {
      result.current.start();
    });
    await flushAsync();
    expect(result.current.sessionOpen).toBe(true);
    const client = recordThenStopAfterStart(result);

    advance(FINALIZE_FALLBACK_MS);
    expect(result.current.state).toBe("idle");
    expect(result.current.sessionOpen).toBe(true);

    act(() => {
      client.callbacks.onFlushed();
    });
    expect(result.current.sessionOpen).toBe(false);
  });

  it("ends sessionOpen when the late-final cap closes a session that never got a final", async () => {
    vi.spyOn(appLogger, "warn").mockImplementation(() => undefined);
    const { result } = renderWithText();
    await recordThenStop(result);
    advance(FINALIZE_FALLBACK_MS);
    advance(LATE_FINAL_CAP_MS - 1);
    expect(result.current.sessionOpen).toBe(true);

    advance(1);

    expect(result.current.sessionOpen).toBe(false);
  });

  it("inserts a transcript that arrives after the fallback, then closes on flushed", async () => {
    vi.spyOn(appLogger, "warn").mockImplementation(() => undefined);
    const { result, onText } = renderWithText();
    const client = await recordThenStop(result);
    advance(FINALIZE_FALLBACK_MS);
    expect(result.current.state).toBe("idle");

    act(() => {
      client.callbacks.onTranscript({ text: "late words", isFinal: true });
    });

    expect(onText).toHaveBeenCalledTimes(1);
    expect(onText).toHaveBeenCalledWith("late words");
    expect(result.current.state).toBe("idle");

    act(() => {
      client.callbacks.onFlushed();
    });
    expect(client.closeCalls).toBe(1);
    // The cap timer was cleared with the session: nothing fires later.
    advance(LATE_FINAL_CAP_MS * 2);
    expect(client.closeCalls).toBe(1);
  });

  it("does not insert a late final when the draft was sent after the fallback, but keeps the session for its flushed", async () => {
    vi.spyOn(appLogger, "warn").mockImplementation(() => undefined);
    const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
    const { result, onText } = renderWithText();
    const client = await recordThenStop(result);
    advance(FINALIZE_FALLBACK_MS);
    expect(result.current.state).toBe("idle");
    expect(client.closeCalls).toBe(0);

    // The person sent the draft while the decode was still running.
    draftBox.current += 1;
    act(() => {
      client.callbacks.onTranscript({
        text: "next message words",
        isFinal: true,
      });
    });

    expect(onText).not.toHaveBeenCalled();
    // Not inserted, but not closed either: the host's `flushed` still
    // records the outcome of this decode, text and all.
    expect(client.closeCalls).toBe(0);
    expect(result.current.state).toBe("idle");

    act(() => {
      client.callbacks.onFlushed();
    });
    expect(client.closeCalls).toBe(1);
    expect(onText).not.toHaveBeenCalled();
    const succeeded = trackSpy.mock.calls.filter(
      ([event]) => event === AnalyticsEvent.VoiceTranscriptionSucceeded,
    );
    expect(succeeded).toHaveLength(1);
    expect(succeeded[0][1]).toMatchObject({ had_text: true });

    // Nothing is left armed once the session closed.
    advance(LATE_FINAL_CAP_MS * 2);
    expect(client.closeCalls).toBe(1);
  });

  it("does not insert a final that arrives while transcribing once the draft was sent, and the flushed still closes the session", async () => {
    const { result, onText } = renderWithText();
    const client = await recordThenStop(result);
    expect(result.current.state).toBe("transcribing");

    draftBox.current += 1;
    act(() => {
      client.callbacks.onTranscript({ text: "wrong draft", isFinal: true });
    });

    expect(onText).not.toHaveBeenCalled();
    expect(client.closeCalls).toBe(0);
    expect(result.current.state).toBe("transcribing");

    act(() => {
      client.callbacks.onFlushed();
    });
    expect(client.closeCalls).toBe(1);
    expect(result.current.state).toBe("idle");
  });

  it("reports had_text false for a whitespace-only final, which the editor would not insert", async () => {
    const track = vi.spyOn(Analytics.getInstance(), "track");
    const { result } = renderWithText();
    const client = await recordThenStop(result);
    act(() => {
      client.callbacks.onTranscript({ text: "   ", isFinal: true });
      client.callbacks.onFlushed();
    });
    const succeeded = track.mock.calls.filter(
      ([event]) => event === AnalyticsEvent.VoiceTranscriptionSucceeded,
    );
    expect(succeeded).toHaveLength(1);
    expect(succeeded[0][1]).toMatchObject({ had_text: false });
  });

  it("classifies a start with no host stream client after a completed dictation as a capture failure", async () => {
    const { result, rerender } = renderWithText();
    const client = await recordThenStop(result);
    act(() => {
      client.callbacks.onFlushed();
    });
    expect(result.current.state).toBe("idle");

    // The host went away between two dictations.
    streamRuntimeState.wsStreamClient = null;
    rerender();
    const track = vi.spyOn(Analytics.getInstance(), "track");
    act(() => {
      result.current.start();
    });
    const events = track.mock.calls.map(([event]) => event);
    expect(events).toContain(AnalyticsEvent.VoiceCaptureFailed);
    expect(events).not.toContain(AnalyticsEvent.VoiceTranscriptionFailed);
  });

  it("does not insert a final after the editor was remounted, even at the same generation", async () => {
    vi.spyOn(appLogger, "warn").mockImplementation(() => undefined);
    incarnationBox.current = createComposerEditorIncarnation();
    const { result, onText } = renderWithText();
    const client = await recordThenStop(result);
    advance(FINALIZE_FALLBACK_MS);

    // A fresh editor starts at generation 0 again - the generation matches,
    // the incarnation does not.
    incarnationBox.current = createComposerEditorIncarnation();
    act(() => {
      client.callbacks.onTranscript({ text: "old editor", isFinal: true });
    });
    expect(onText).not.toHaveBeenCalled();

    act(() => {
      client.callbacks.onFlushed();
    });
    expect(client.closeCalls).toBe(1);
  });

  it("still inserts a final that arrives while transcribing when the draft is unchanged", async () => {
    const { result, onText } = renderWithText();
    const client = await recordThenStop(result);

    act(() => {
      client.callbacks.onTranscript({ text: "same draft", isFinal: true });
    });

    expect(onText).toHaveBeenCalledTimes(1);
    expect(onText).toHaveBeenCalledWith("same draft");
    expect(client.closeCalls).toBe(0);
    expect(result.current.state).toBe("transcribing");
  });

  it("does not compare a live recording's finals against a previous session's draft", async () => {
    vi.spyOn(appLogger, "warn").mockImplementation(() => undefined);
    const { result, onText } = renderWithText();
    const first = await recordThenStop(result);
    advance(FINALIZE_FALLBACK_MS);
    expect(result.current.state).toBe("idle");

    // A new dictation starts after the draft changed; the recorded stop value
    // belonged to the first session and must not gate this one.
    draftBox.current += 1;
    act(() => {
      result.current.start();
    });
    await settleFake();
    const second = lastSpeechClient();
    expect(second).not.toBe(first);
    act(() => {
      second.callbacks.onReady();
    });
    expect(result.current.state).toBe("recording");

    draftBox.current += 1;
    act(() => {
      second.callbacks.onTranscript({ text: "while recording", isFinal: true });
    });
    expect(onText).toHaveBeenCalledWith("while recording");
    expect(second.closeCalls).toBe(0);
  });

  it("does not flush a second time when stop is called after the fallback went idle", async () => {
    vi.spyOn(appLogger, "warn").mockImplementation(() => undefined);
    const { result } = renderWithText();
    const client = await recordThenStop(result);
    advance(FINALIZE_FALLBACK_MS);
    expect(result.current.state).toBe("idle");
    expect(client.flushCalls).toBe(1);

    // A hotkey released after the fallback fired.
    act(() => {
      result.current.stop();
    });

    expect(client.flushCalls).toBe(1);
    expect(result.current.state).toBe("idle");
    expect(client.closeCalls).toBe(0);

    // The cap timer was not restarted by the stop: it still fires on schedule
    // from the fallback, not from the second stop.
    advance(LATE_FINAL_CAP_MS);
    expect(client.closeCalls).toBe(1);
  });

  it("reports a host error frame after the fallback as a transcription failure, not a capture failure", async () => {
    vi.spyOn(appLogger, "warn").mockImplementation(() => undefined);
    vi.spyOn(appLogger, "error").mockImplementation(() => undefined);
    const track = vi.spyOn(Analytics.getInstance(), "track");
    const { result } = renderWithText();
    const client = await recordThenStop(result);
    advance(FINALIZE_FALLBACK_MS);
    expect(result.current.state).toBe("idle");

    act(() => {
      client.callbacks.onError({
        message: "decode failed",
        code: "DICTATION_FAILED",
      });
    });

    const events = track.mock.calls.map(([event]) => event);
    expect(events).toContain(AnalyticsEvent.VoiceTranscriptionFailed);
    expect(events).not.toContain(AnalyticsEvent.VoiceCaptureFailed);
    expect(result.current.state).toBe("error");
    expect(result.current.failureClass).toBe("host_error_frame");
  });

  it("closes the session once the cap passes with no final, and drops anything after", async () => {
    vi.spyOn(appLogger, "warn").mockImplementation(() => undefined);
    const { result, onText } = renderWithText();
    const client = await recordThenStop(result);
    advance(FINALIZE_FALLBACK_MS);

    advance(LATE_FINAL_CAP_MS - 1);
    expect(client.closeCalls).toBe(0);

    advance(1);
    expect(client.closeCalls).toBe(1);
    expect(result.current.state).toBe("idle");

    // The session is gone, so a transcript after the cap has nowhere to go.
    act(() => {
      client.callbacks.onTranscript({ text: "too late", isFinal: true });
    });
    expect(onText).not.toHaveBeenCalled();
  });

  it("closes a session left open for a late final when the host drops the stream", async () => {
    vi.spyOn(appLogger, "warn").mockImplementation(() => undefined);
    const { result } = renderWithText();
    const client = await recordThenStop(result);
    advance(FINALIZE_FALLBACK_MS);
    expect(client.closeCalls).toBe(0);

    act(() => {
      client.callbacks.onConnectionStatus("closed", null);
    });

    expect(client.closeCalls).toBe(1);
    expect(result.current.state).toBe("idle");
    advance(LATE_FINAL_CAP_MS * 2);
    expect(client.closeCalls).toBe(1);
  });

  it("finalises the leftover session when a new dictation starts, and keeps the old cap timer off the new one", async () => {
    vi.spyOn(appLogger, "warn").mockImplementation(() => undefined);
    const { result, onText } = renderWithText();
    const first = await recordThenStop(result);
    advance(FINALIZE_FALLBACK_MS);
    expect(result.current.state).toBe("idle");

    act(() => {
      result.current.start();
    });
    await settleFake();
    const second = lastSpeechClient();
    expect(second).not.toBe(first);
    expect(first.closeCalls).toBe(1);
    act(() => {
      second.callbacks.onReady();
    });
    expect(result.current.state).toBe("recording");

    // The first session's cap would have fired by now; it was cleared, so the
    // new recording is left alone.
    advance(LATE_FINAL_CAP_MS * 2);
    expect(second.closeCalls).toBe(0);
    expect(result.current.state).toBe("recording");

    // And the first session's late final does not land in the new recording.
    act(() => {
      first.callbacks.onTranscript({ text: "from before", isFinal: true });
    });
    expect(onText).not.toHaveBeenCalled();
  });

  it("does not arm the fallback's cap when flushed arrives in time", async () => {
    const warn = vi
      .spyOn(appLogger, "warn")
      .mockImplementation(() => undefined);
    const { result } = renderWithText();
    const client = await recordThenStop(result);

    act(() => {
      client.callbacks.onFlushed();
    });
    expect(result.current.state).toBe("idle");
    expect(client.closeCalls).toBe(1);

    advance(FINALIZE_FALLBACK_MS + LATE_FINAL_CAP_MS);
    expect(client.closeCalls).toBe(1);
    expect(
      warn.mock.calls.filter((call) => call[0] === FALLBACK_LOG),
    ).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// The funnel's "succeeded" fires on the host's `flushed`, which it sends even
// when the decode produced nothing, so the event carries what separates the
// two cases: whether any text reached the composer, and how long the person
// waited between stopping the mic and `flushed`.
// ---------------------------------------------------------------------------

describe("useVoiceDictation transcription analytics", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  async function recordThenStop(result: {
    readonly current: UseVoiceDictation;
  }) {
    act(() => {
      result.current.start();
    });
    await flushAsync();
    const client = lastSpeechClient();
    act(() => {
      client.callbacks.onReady();
    });
    vi.useFakeTimers();
    act(() => {
      result.current.stop();
    });
    return client;
  }

  function succeededProperties(track: { mock: { calls: unknown[][] } }) {
    return track.mock.calls
      .filter(([event]) => event === AnalyticsEvent.VoiceTranscriptionSucceeded)
      .map(([, properties]) => properties);
  }

  it("reports text received and a sub-second wait", async () => {
    const track = vi.spyOn(Analytics.getInstance(), "track");
    const { result } = renderDictation();
    const client = await recordThenStop(result);

    act(() => {
      vi.advanceTimersByTime(400);
      client.callbacks.onTranscript({ text: "hello", isFinal: true });
      client.callbacks.onFlushed();
    });

    expect(succeededProperties(track)).toEqual([
      {
        duration_bucket: "under_10s",
        had_text: true,
        decode_bucket: "under_1s",
      },
    ]);
  });

  it("reports a flush that returned no text as had_text false", async () => {
    const track = vi.spyOn(Analytics.getInstance(), "track");
    const { result } = renderDictation();
    const client = await recordThenStop(result);

    act(() => {
      vi.advanceTimersByTime(2_000);
      client.callbacks.onFlushed();
    });

    expect(succeededProperties(track)).toEqual([
      {
        duration_bucket: "under_10s",
        had_text: false,
        decode_bucket: "1_to_5s",
      },
    ]);
  });

  it("does not count an empty transcript as text", async () => {
    const track = vi.spyOn(Analytics.getInstance(), "track");
    const { result } = renderDictation();
    const client = await recordThenStop(result);

    act(() => {
      client.callbacks.onTranscript({ text: "", isFinal: true });
      client.callbacks.onFlushed();
    });

    expect(succeededProperties(track)).toMatchObject([{ had_text: false }]);
  });

  it.each([
    [999, "under_1s"],
    [1_000, "1_to_5s"],
    [5_000, "1_to_5s"],
    [5_001, "over_5s"],
  ] as const)("buckets a %i ms wait as %s", async (waitMs, expectedBucket) => {
    const track = vi.spyOn(Analytics.getInstance(), "track");
    vi.spyOn(appLogger, "warn").mockImplementation(() => undefined);
    const { result } = renderDictation();
    const client = await recordThenStop(result);

    act(() => {
      vi.advanceTimersByTime(waitMs);
      client.callbacks.onFlushed();
    });

    expect(succeededProperties(track)).toMatchObject([
      { decode_bucket: expectedBucket },
    ]);
  });

  it("still reports a flushed that arrives after the fallback, in the longest wait bucket, with its text", async () => {
    const track = vi.spyOn(Analytics.getInstance(), "track");
    vi.spyOn(appLogger, "warn").mockImplementation(() => undefined);
    const { result } = renderDictation();
    const client = await recordThenStop(result);

    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(result.current.state).toBe("idle");
    act(() => {
      client.callbacks.onTranscript({ text: "slow words", isFinal: true });
      client.callbacks.onFlushed();
    });

    // `duration_bucket` is measured from the start of recording to the event,
    // so the 20 s wait counts toward it as well.
    expect(succeededProperties(track)).toEqual([
      {
        duration_bucket: "10_to_30s",
        had_text: true,
        decode_bucket: "over_5s",
      },
    ]);
  });
});

// ---------------------------------------------------------------------------
// The shell's own recognizer (`IRunnerHost.deviceDictation`, the phone). The
// hook then needs no host stream client at all.
// ---------------------------------------------------------------------------

describe("useVoiceDictation with a device recognizer", () => {
  interface FakeDeviceSession {
    readonly callbacks: DeviceDictationCallbacks;
    readonly sent: Uint8Array[];
    flushCalls: number;
    closeCalls: number;
  }

  function installDeviceRecognizer(): FakeDeviceSession[] {
    const sessions: FakeDeviceSession[] = [];
    runnerHostState.deviceDictation = {
      isAvailable: () => Promise.resolve(true),
      open: ({ callbacks }) => {
        const session: FakeDeviceSession = {
          callbacks,
          sent: [],
          flushCalls: 0,
          closeCalls: 0,
        };
        sessions.push(session);
        return {
          sendAudio: (pcm) => {
            session.sent.push(pcm);
          },
          flush: () => {
            session.flushCalls += 1;
          },
          close: () => {
            session.closeCalls += 1;
          },
        };
      },
    };
    // The phone has no host stream to dictate through.
    streamRuntimeState.wsStreamClient = null;
    return sessions;
  }

  /** Recording needs the capture graph as well as the session's `onReady`. */
  async function captureGraphWired(): Promise<void> {
    await waitFor(() => {
      expect(lastAudioContext().processor).not.toBeNull();
    });
  }

  function lastSession(sessions: FakeDeviceSession[]): FakeDeviceSession {
    const session = sessions.at(-1);
    if (session === undefined) throw new Error("no device session was opened");
    return session;
  }

  it("records through the device session instead of failing for want of a host stream", async () => {
    const sessions = installDeviceRecognizer();
    const { result } = renderDictation();

    act(() => {
      result.current.start();
    });
    await captureGraphWired();
    expect(result.current.failureClass).toBeNull();
    expect(result.current.state).toBe("requesting");

    act(() => {
      lastSession(sessions).callbacks.onReady();
    });
    expect(result.current.state).toBe("recording");

    // Captured audio reaches the device session.
    const processor = lastAudioContext().processor;
    if (processor === null) throw new Error("capture graph was not wired");
    act(() => {
      fireAudio(processor, [0.5, -0.5]);
    });
    expect(lastSession(sessions).sent).toHaveLength(1);
  });

  it("flushes on stop and inserts the transcript before returning to idle", async () => {
    const sessions = installDeviceRecognizer();
    const onText = vi.fn<(text: string) => void>();
    const { result } = renderHook(() =>
      useVoiceDictation({
        language: "en",
        onText,
        draftIdentity: () => ({
          incarnation: incarnationBox.current,
          generation: draftBox.current,
        }),
      }),
    );
    act(() => {
      result.current.start();
    });
    await captureGraphWired();
    const { callbacks } = lastSession(sessions);
    act(() => {
      callbacks.onReady();
    });

    act(() => {
      result.current.stop();
    });
    expect(lastSession(sessions).flushCalls).toBe(1);
    expect(result.current.state).toBe("transcribing");

    act(() => {
      callbacks.onTranscript("hello phone");
      callbacks.onFlushed();
    });
    expect(onText).toHaveBeenCalledExactlyOnceWith("hello phone");
    expect(result.current.state).toBe("idle");
  });

  it.each([
    {
      permissionDenied: true,
      failureClass: "speech_recognition_denied",
    },
    {
      permissionDenied: false,
      failureClass: "device_recognizer_failed",
    },
  ] as const)(
    "classifies a recognizer error with permissionDenied=$permissionDenied as $failureClass",
    ({ permissionDenied, failureClass }) => {
      const sessions = installDeviceRecognizer();
      const { result } = renderDictation();
      act(() => {
        result.current.start();
      });

      act(() => {
        lastSession(sessions).callbacks.onError({
          message: "recognizer said no",
          permissionDenied,
        });
      });

      expect(result.current.failureClass).toBe(failureClass);
      expect(result.current.permissionDenied).toBe(permissionDenied);
      expect(result.current.errorMessage).toBe("recognizer said no");
      expect(result.current.state).toBe("error");
    },
  );
});

describe("useVoiceDictation and a call", () => {
  // One microphone: a call has it until it ends.
  function startCall(): void {
    act(() => {
      useVoiceSessionStore
        .getState()
        .sessionConnecting(
          { epicId: "epic-1", chatId: "chat-1", hostId: "host-1" },
          "CI bot",
        );
    });
  }

  /** A microphone that says when it is asked for and when it is let go. */
  function watchedMicrophone(answer: Promise<void>) {
    const asked = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const stopTrack = vi.fn(() => released.resolve());
    getUserMediaImpl = async () => {
      asked.resolve();
      await answer;
      return { getTracks: () => [{ stop: stopTrack }] };
    };
    return { asked: asked.promise, released: released.promise, stopTrack };
  }

  beforeEach(() => {
    useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
  });

  afterEach(() => {
    useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
  });

  it.each(["connecting", "live"] as const)(
    "does not open the microphone while a call is %s",
    (phase) => {
      const { result } = renderDictation();
      startCall();
      act(() => {
        useVoiceSessionStore.setState({ phase });
        result.current.start();
      });

      expect(result.current.state).toBe("idle");
      expect(getUserMediaCalls).toBe(0);
    },
  );

  it("stops a recording when a call starts, and still delivers its words", async () => {
    const microphone = watchedMicrophone(Promise.resolve());
    const onText = vi.fn<(text: string) => void>();
    const { result } = renderHook(() =>
      useVoiceDictation({
        language: "en",
        onText,
        draftIdentity: () => ({
          incarnation: incarnationBox.current,
          generation: draftBox.current,
        }),
      }),
    );
    await act(async () => {
      result.current.start();
      await microphone.asked;
    });
    act(() => {
      lastSpeechClient().callbacks.onReady();
    });
    expect(result.current.state).toBe("recording");

    startCall();
    await microphone.released;

    expect(result.current.state).toBe("transcribing");
    act(() => {
      lastSpeechClient().callbacks.onTranscript({
        text: "note to self",
        isFinal: true,
      });
      lastSpeechClient().callbacks.onFlushed();
    });
    expect(onText).toHaveBeenCalledExactlyOnceWith("note to self");
    expect(result.current.state).toBe("idle");
  });

  it("lets go of a capture still asking for the microphone when a call starts", async () => {
    const answer = Promise.withResolvers<void>();
    const microphone = watchedMicrophone(answer.promise);
    const { result } = renderDictation();
    await act(async () => {
      result.current.start();
      await microphone.asked;
    });
    expect(result.current.state).toBe("requesting");

    startCall();

    expect(result.current.state).toBe("idle");
    await act(async () => {
      answer.resolve();
      await microphone.released;
    });
    expect(result.current.state).toBe("idle");
  });
});
