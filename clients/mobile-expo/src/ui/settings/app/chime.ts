import type { AudioPlayer, AudioSource } from "expo-audio";
import type { NotificationChimeSound } from "@/lib/notifications/notification-chime";

type AudibleChime = Exclude<NotificationChimeSound, "none">;

const sounds: Readonly<Record<AudibleChime, AudioSource>> = {
  classic: require("../../../../../gui-app/src/lib/notifications/chimes/classic.wav"),
  prism: require("../../../../../gui-app/src/lib/notifications/chimes/prism.wav"),
  ripple: require("../../../../../gui-app/src/lib/notifications/chimes/ripple.wav"),
  ember: require("../../../../../gui-app/src/lib/notifications/chimes/ember.wav"),
  orbit: require("../../../../../gui-app/src/lib/notifications/chimes/orbit.wav"),
  rift: require("../../../../../gui-app/src/lib/notifications/chimes/rift.wav"),
  coin: require("../../../../../gui-app/src/lib/notifications/chimes/coin.wav"),
  bloop: require("../../../../../gui-app/src/lib/notifications/chimes/bloop.wav"),
  cuckoo: require("../../../../../gui-app/src/lib/notifications/chimes/cuckoo.wav"),
  "ta-da": require("../../../../../gui-app/src/lib/notifications/chimes/ta-da.wav"),
  beacon: require("../../../../../gui-app/src/lib/notifications/chimes/beacon.wav"),
};

let player: AudioPlayer | null = null;

/**
 * Plays a chime over whatever else is playing; the silent switch keeps it
 * quiet. A build without the audio module, or a phone with its audio in use,
 * stays silent.
 */
export async function playChime(sound: NotificationChimeSound): Promise<void> {
  if (sound === "none") return;
  try {
    const { createAudioPlayer, setAudioModeAsync } = await import("expo-audio");
    await setAudioModeAsync({
      playsInSilentMode: false,
      interruptionMode: "mixWithOthers",
    });
    if (player === null) player = createAudioPlayer(sounds[sound]);
    else player.replace(sounds[sound]);
    player.play();
  } catch {
    player = null;
  }
}
