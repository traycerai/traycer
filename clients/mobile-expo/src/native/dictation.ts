/**
 * Dictation by the phone's own recognizer. It is told to work on the device
 * only, so audio never leaves the phone.
 */
import {
  ExpoSpeechRecognitionModule as Recognizer,
  type ExpoSpeechRecognitionErrorEvent,
} from "expo-speech-recognition";
import { AppState } from "react-native";

export interface DictationOptions {
  /** A language tag, or `"auto"` for the phone's own language. */
  readonly language: string;
  /** The microphone is open. */
  readonly onReady: () => void;
  /** Everything said so far. `final` comes once, and ends the session. */
  readonly onTranscript: (text: string, final: boolean) => void;
  /** How loud the speech is, from 0 to 1. */
  readonly onLevel: (level: number) => void;
  /** Ends the session. What was heard before it has already been reported. */
  readonly onError: (error: {
    readonly message: string;
    readonly permissionDenied: boolean;
  }) => void;
}

export interface Dictation {
  /** Stops listening; the last words arrive as the final transcript. */
  finish(): void;
  /** Stops listening and reports nothing more. */
  cancel(): void;
}

const QUIETEST = -2;
const LOUDEST = 10;
const DENIED: ReadonlySet<ExpoSpeechRecognitionErrorEvent["error"]> = new Set([
  "not-allowed",
  "service-not-allowed",
]);

async function supportedLocale(language: string): Promise<string | null> {
  const wanted = (
    language === "auto"
      ? new Intl.DateTimeFormat().resolvedOptions().locale
      : language
  ).replaceAll("_", "-");
  const { locales } = await Recognizer.getSupportedLocales({});
  if (locales.includes(wanted)) return wanted;
  const base = wanted.split("-")[0];
  return locales.find((locale) => locale.split("-")[0] === base) ?? null;
}

export async function dictationAvailable(language: string): Promise<boolean> {
  if (!Recognizer.isRecognitionAvailable()) return false;
  if (!Recognizer.supportsOnDeviceRecognition()) return false;
  return (await supportedLocale(language)) !== null;
}

/** The recognizer runs one session at a time. */
let live: Dictation | null = null;

export function startDictation(options: DictationOptions): Dictation {
  live?.cancel();
  let over = false;
  let listening = false;
  let finishing = false;
  let settled = "";
  let current = "";

  const said = () => `${settled}${current}`.trim();
  const end = () => {
    over = true;
    if (live === session) live = null;
    for (const subscription of subscriptions) subscription.remove();
  };
  const fail = (message: string, permissionDenied: boolean) => {
    if (over) return;
    end();
    options.onError({ message, permissionDenied });
  };
  const complete = () => {
    if (over) return;
    end();
    options.onTranscript(said(), true);
  };

  const subscriptions = [
    Recognizer.addListener("audiostart", () => {
      if (!over) options.onReady();
    }),
    Recognizer.addListener("result", ({ isFinal, results }) => {
      if (over) return;
      current = results[0]?.transcript ?? "";
      if (isFinal) {
        settled = `${settled}${current}`;
        current = "";
      }
      options.onTranscript(said(), false);
    }),
    Recognizer.addListener("volumechange", ({ value }) => {
      if (over) return;
      const level = (value - QUIETEST) / (LOUDEST - QUIETEST);
      options.onLevel(Math.min(1, Math.max(0, level)));
    }),
    Recognizer.addListener("error", ({ error, message }) => {
      // Silence is an empty transcript, not a failed dictation.
      if (error === "no-speech") complete();
      else fail(message, DENIED.has(error));
    }),
    Recognizer.addListener("end", () => {
      if (listening) complete();
    }),
    AppState.addEventListener("change", (state) => {
      if (state === "background") session.finish();
    }),
  ];

  const session: Dictation = {
    finish() {
      if (over || finishing) return;
      finishing = true;
      if (listening) Recognizer.stop();
      else complete();
    },
    cancel() {
      if (over) return;
      end();
      if (listening) Recognizer.abort();
    },
  };
  live = session;

  async function begin(): Promise<void> {
    const permission = await Recognizer.requestPermissionsAsync();
    if (over) return;
    if (!permission.granted) {
      fail("Dictation needs the microphone and speech recognition.", true);
      return;
    }
    const lang = await supportedLocale(options.language);
    if (over) return;
    if (lang === null) {
      fail("Dictation is not available in this language.", false);
      return;
    }
    listening = true;
    Recognizer.start({
      lang,
      continuous: true,
      interimResults: true,
      requiresOnDeviceRecognition: true,
      addsPunctuation: true,
      volumeChangeEventOptions: { enabled: true, intervalMillis: 100 },
    });
  }
  begin().catch((error: unknown) =>
    fail(error instanceof Error ? error.message : String(error), false),
  );
  return session;
}
