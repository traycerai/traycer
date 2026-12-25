import { requireOptionalNativeModule, type NativeModule } from "expo";

interface Spoken {
  readonly id: string;
}

type SpeechEvents = {
  "Exponent.speakingDone": (event: Spoken) => void;
  "Exponent.speakingStopped": (event: Spoken) => void;
  "Exponent.speakingError": (event: Spoken) => void;
};

/** The phone's own voice. Nothing it reads leaves the phone. */
declare class Speech extends NativeModule<SpeechEvents> {
  speak(
    utteranceId: string,
    text: string,
    options: { readonly useApplicationAudioSession: boolean },
  ): Promise<void>;
  stop(): Promise<void>;
}

/** `null` in a build made before the app could speak. */
export const speech = requireOptionalNativeModule<Speech>("ExpoSpeech");
