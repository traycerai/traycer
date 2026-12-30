import { z } from "zod";
import { holdAmbientAudioSession } from "@/lib/audio-session";
import { isChromiumBrowser } from "@/lib/chromium-browser";
import { isMobileApp, isWebApp } from "@/lib/mobile-app";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import classicUrl from "./chimes/classic.wav";
import prismUrl from "./chimes/prism.wav";
import rippleUrl from "./chimes/ripple.wav";
import emberUrl from "./chimes/ember.wav";
import orbitUrl from "./chimes/orbit.wav";
import riftUrl from "./chimes/rift.wav";
import coinUrl from "./chimes/coin.wav";
import bloopUrl from "./chimes/bloop.wav";
import cuckooUrl from "./chimes/cuckoo.wav";
import tadaUrl from "./chimes/ta-da.wav";
import beaconUrl from "./chimes/beacon.wav";
import silenceUrl from "./chimes/silence.wav?no-inline";

export const NOTIFICATION_CHIME_SOUNDS = [
  "classic",
  "prism",
  "ripple",
  "ember",
  "orbit",
  "rift",
  "coin",
  "bloop",
  "cuckoo",
  "ta-da",
  "beacon",
  "none",
] as const;

export type NotificationChimeSound = (typeof NOTIFICATION_CHIME_SOUNDS)[number];

export const DEFAULT_NOTIFICATION_CHIME_SOUND: NotificationChimeSound =
  "classic";

export const NOTIFICATION_CHIME_LABELS: Readonly<
  Record<NotificationChimeSound, string>
> = {
  classic: "Classic",
  prism: "Prism",
  ripple: "Ripple",
  ember: "Ember",
  orbit: "Orbit",
  rift: "Rift",
  coin: "Coin",
  bloop: "Bloop",
  cuckoo: "Cuckoo",
  "ta-da": "Ta-da",
  beacon: "Beacon",
  none: "None",
};

export const NOTIFICATION_CHIME_DESCRIPTIONS: Readonly<
  Record<NotificationChimeSound, string>
> = {
  classic: "A familiar, polished bell.",
  prism: "Bright and optimistic, with a three-note lift.",
  ripple: "A playful water-drop glide with a quiet echo.",
  ember: "Warm, calm, and deliberately subtle.",
  orbit: "An attentive two-note call with gentle width.",
  rift: "A restrained descending warning with a soft low resolve.",
  coin: "A tiny retro reward jingle.",
  bloop: "A comedic cartoon bubble bounce.",
  cuckoo: "A woody, two-note clock call.",
  "ta-da": "A syncopated mini-fanfare with a bright chord landing.",
  beacon: "A sci-fi sonar ping with a fading echo.",
  none: "Keep in-app notifications silent.",
};

export const NOTIFICATION_CHIME_EVENT_TYPES = [
  "needs_action",
  "failure",
  "done",
  "info",
] as const;

export type NotificationChimeEventType =
  (typeof NOTIFICATION_CHIME_EVENT_TYPES)[number];

export type NotificationChimeSoundsByEvent = Readonly<
  Record<NotificationChimeEventType, NotificationChimeSound>
>;

export const DEFAULT_NOTIFICATION_CHIME_SOUNDS: NotificationChimeSoundsByEvent =
  {
    needs_action: "orbit",
    failure: "rift",
    done: "prism",
    info: "ember",
  };

export function isNotificationChimeSound(
  value: unknown,
): value is NotificationChimeSound {
  return (
    typeof value === "string" &&
    NOTIFICATION_CHIME_SOUNDS.some((sound) => sound === value)
  );
}

export function isNotificationChimeSoundsByEvent(
  value: unknown,
): value is NotificationChimeSoundsByEvent {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return NOTIFICATION_CHIME_EVENT_TYPES.every((eventType) =>
    isNotificationChimeSound(candidate[eventType]),
  );
}

export function notificationChimeEventTypeForSeverities(
  severities: ReadonlyArray<string>,
): NotificationChimeEventType | null {
  if (severities.includes("needs_action")) return "needs_action";
  if (severities.includes("failure")) return "failure";
  if (severities.includes("done")) return "done";
  if (severities.includes("info")) return "info";
  return null;
}

type AudibleChime = Exclude<NotificationChimeSound, "none">;

const CHIME_URLS: Readonly<Record<AudibleChime, string>> = {
  classic: classicUrl,
  prism: prismUrl,
  ripple: rippleUrl,
  ember: emberUrl,
  orbit: orbitUrl,
  rift: riftUrl,
  coin: coinUrl,
  bloop: bloopUrl,
  cuckoo: cuckooUrl,
  "ta-da": tadaUrl,
  beacon: beaconUrl,
};

interface ChimePlayer {
  readonly audio: HTMLAudioElement;
  playing: boolean;
  warmed: boolean;
  operation: number;
  /** Gives back the ambient audio session the latest play on this element took. */
  releaseSession: () => void;
}

const players = new Map<AudibleChime, ChimePlayer>();

function getChimePlayer(sound: AudibleChime): ChimePlayer {
  let player = players.get(sound);
  if (player === undefined) {
    const audio = new window.Audio(CHIME_URLS[sound]);
    audio.preload = "auto";
    player = {
      audio,
      playing: false,
      warmed: false,
      operation: 0,
      releaseSession: () => undefined,
    };
    players.set(sound, player);
  }
  return player;
}

export function prepareNotificationChimeAudio(): void {
  if (typeof window === "undefined" || typeof window.Audio === "undefined")
    return;
  for (const sound of NOTIFICATION_CHIME_SOUNDS) {
    if (sound === "none") continue;
    try {
      const player = getChimePlayer(sound);
      if (player.playing || player.warmed) continue;
      const { audio } = player;
      const operation = ++player.operation;
      // A real silent file unlocks the same element on Safari too; playing a
      // muted chime would not grant permission for later audible playback.
      audio.src = silenceUrl;
      // Held on the player, so a chime that supersedes this warmup or a
      // disposal gives it back as well as the warmup's own settling.
      const releaseSession = holdAmbientAudioSession();
      player.releaseSession();
      player.releaseSession = releaseSession;
      const settleWarmup = (warmed: boolean): void => {
        releaseSession();
        if (players.get(sound) !== player || player.operation !== operation)
          return;
        if (warmed) player.warmed = true;
        audio.pause();
        audio.src = CHIME_URLS[sound];
        audio.load();
      };
      void audio.play().then(
        () => settleWarmup(true),
        () => settleWarmup(false),
      );
    } catch {
      // Notifications must remain usable when the audio device is unavailable.
    }
  }
}

/**
 * Whether the browser counts this event as the person's act. On a touch screen
 * it is the lift of the finger and not the press. True where a browser cannot
 * say.
 */
function pageIsActivated(): boolean {
  const browser: { readonly userActivation?: UserActivation } = navigator;
  return browser.userActivation?.isActive ?? true;
}

/**
 * Runs `run` once, on the person's next press or key anywhere in the window,
 * which is the moment audio is allowed to start. In a browser tab an event the
 * browser does not count is passed over, so the one try is not wasted. Answers
 * how to call it off.
 */
export function onNextAudioGesture(run: () => void): () => void {
  const removeListeners = (): void => {
    window.removeEventListener("pointerdown", runAndRemove, true);
    window.removeEventListener("pointerup", runAndRemove, true);
    window.removeEventListener("keydown", runAndRemove, true);
  };
  const web = isWebApp();
  const runAndRemove = (): void => {
    if (web && !pageIsActivated()) return;
    run();
    removeListeners();
  };
  window.addEventListener("pointerdown", runAndRemove, true);
  if (web) window.addEventListener("pointerup", runAndRemove, true);
  window.addEventListener("keydown", runAndRemove, true);
  return removeListeners;
}

/**
 * WebKit browsers allow `play()` without a gesture only on an element that has
 * already played inside one, so a chime that arrives later would stay silent
 * there. Chromium unlocks the whole page with the first gesture, and the
 * installed app's web view needs none at all.
 */
function unlocksAudioPerElement(): boolean {
  if (isMobileApp()) return false;
  return (
    /AppleWebKit\//.test(window.navigator.userAgent) && !isChromiumBrowser()
  );
}

/**
 * Unlocks every chime element on the person's first press or key, only where
 * the browser needs it. Nothing plays before that gesture: a silent play at
 * startup takes the device's audio and stops whatever the person is listening
 * to. HTML media rather than an `AudioContext`, whose native constructor can
 * block this thread for 20 seconds on a Mac with no output.
 */
export function installNotificationChimeAudioWarmup(): () => void {
  if (typeof window === "undefined" || !unlocksAudioPerElement()) {
    return () => undefined;
  }
  return onNextAudioGesture(prepareNotificationChimeAudio);
}

function releaseAudio(audio: HTMLAudioElement): void {
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
}

export function disposeNotificationChimeAudio(): void {
  for (const player of players.values()) {
    releaseAudio(player.audio);
    player.releaseSession();
  }
  players.clear();
}

const chimeListeners = new Set<(chimeSeconds: number) => void>();

const CHIME_CHANNEL_NAME = persistKey(STORE_KEYS.notificationChimesChannel);
const relayedChimeSchema = z.object({ chimeSeconds: z.number() });
let chimeChannel: BroadcastChannel | null = null;

/**
 * A chime plays in the window in front, and what follows it may be in another:
 * the soundtrack plays in one window at a time. A channel delivers to every
 * window but the sender, which hears its own chime directly, so each window
 * hears each playback once.
 */
function openChimeChannel(): BroadcastChannel | null {
  if (chimeChannel !== null || typeof BroadcastChannel === "undefined") {
    return chimeChannel;
  }
  chimeChannel = new BroadcastChannel(CHIME_CHANNEL_NAME);
  chimeChannel.addEventListener("message", (event: MessageEvent<unknown>) => {
    const chime = relayedChimeSchema.safeParse(event.data);
    if (!chime.success) return;
    for (const listener of chimeListeners) listener(chime.data.chimeSeconds);
  });
  return chimeChannel;
}

/**
 * Hears every chime that starts in any of the app's windows, with how long it
 * lasts, for good.
 */
export function listenToNotificationChimes(
  listener: (chimeSeconds: number) => void,
): void {
  chimeListeners.add(listener);
  openChimeChannel();
}

export function playNotificationChimeSound(
  sound: NotificationChimeSound,
): void {
  if (
    sound === "none" ||
    typeof window === "undefined" ||
    typeof window.Audio === "undefined"
  )
    return;
  try {
    const player = getChimePlayer(sound);
    const { audio } = player;
    const operation = ++player.operation;
    player.playing = true;
    // Supersede an in-flight silent warmup without letting its promise pause
    // the notification (a settings preview can happen in the same gesture).
    if (!player.warmed) audio.src = CHIME_URLS[sound];
    // Repeated instances of one sound restart its unlocked element; distinct sounds overlap.
    audio.currentTime = 0;
    // Taken before the restarted play's hold is given back, so a restart
    // never sees the session fall back to the default between the two.
    const releaseSession = holdAmbientAudioSession();
    player.releaseSession();
    player.releaseSession = releaseSession;
    const release = (): void => {
      releaseSession();
      if (player.operation === operation) player.playing = false;
    };
    audio.onended = release;
    audio.onerror = release;
    void audio.play().then(() => {
      if (player.operation !== operation) return;
      player.warmed = true;
      // Known by now: an element that has started playing has read its length.
      for (const listener of chimeListeners) listener(audio.duration);
      openChimeChannel()?.postMessage({ chimeSeconds: audio.duration });
    }, release);
  } catch {
    // Autoplay and missing devices must not interrupt notification delivery.
  }
}
