import {
  isSetPiecesRowAvailable,
  isSoundtrackRecordingRowAvailable,
  isPlaybackControlsRowAvailable,
  isSoundtrackRowAvailable,
} from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

// The Music page. Its id still says notifications because ids are a
// compatibility surface (see the section table in `lib/settings-sections.ts`).
// It holds only the soundtrack - the chimes are on Alerts - so the page exists
// only where the soundtrack does.
export const APP_NOTIFICATIONS = defineSettingsSection("app-notifications", {
  page: {
    availableWhen: isSoundtrackRowAvailable,
    label: "Music",
    description:
      "A soundtrack that plays while you work. Changes save automatically.",
    keywords: ["sound", "audio", "volume", "music"],
  },
  soundtrack: {
    kind: "group",
    search: { anchor: "sounds-soundtrack" },
    label: "Soundtrack",
    description: null,
    breadcrumb: null,
    availableWhen: isSoundtrackRowAvailable,
    keywords: ["music", "ambient"],
  },
  soundtrackEnabled: {
    kind: "row",
    group: "soundtrack",
    search: { anchor: "sounds-soundtrack-music" },
    label: "Play music",
    description: null,
    availableWhen: isSoundtrackRowAvailable,
    keywords: ["soundtrack", "play"],
  },
  soundtrackPlaybackControls: {
    kind: "row",
    group: "soundtrack",
    search: { anchor: "sounds-soundtrack-playback-controls" },
    label: "Playback controls",
    description: "Shows previous, pause and next in a task's status bar.",
    availableWhen: isPlaybackControlsRowAvailable,
    keywords: ["music", "skip"],
  },
  soundtrackSetPieces: {
    kind: "row",
    group: "soundtrack",
    search: { anchor: "sounds-soundtrack-set-pieces" },
    label: "Set pieces",
    description: "Turn off to hear and record only generative music.",
    availableWhen: isSetPiecesRowAvailable,
    keywords: ["music", "composed", "generative", "recording"],
  },
  soundtrackVolume: {
    kind: "row",
    group: "soundtrack",
    search: { anchor: "sounds-soundtrack-volume" },
    label: "Volume",
    description: "How loud the music plays.",
    availableWhen: isSoundtrackRowAvailable,
    keywords: ["music", "loudness"],
  },
  soundtrackDirector: {
    kind: "row",
    group: "soundtrack",
    search: { anchor: "sounds-soundtrack-director" },
    label: "Music follows",
    description: "What the music changes with.",
    availableWhen: isSoundtrackRowAvailable,
    keywords: ["music", "activity"],
  },
  soundtrackRecording: {
    kind: "row",
    group: "soundtrack",
    search: { anchor: "sounds-soundtrack-recording" },
    label: "Record session",
    description: "Saves the music, and why it changed, to this computer.",
    availableWhen: isSoundtrackRecordingRowAvailable,
    keywords: ["recording", "music", "capture", "save", "audio file"],
  },
  // Drawn under the switch, and found through it.
  soundtrackRecordingLimit: {
    kind: "row",
    group: "soundtrack",
    search: { contributesTo: "soundtrackRecording" },
    label: "Stop after",
    description: null,
    availableWhen: isSoundtrackRecordingRowAvailable,
    keywords: ["length", "duration", "limit"],
  },
  soundtrackRecordingQuality: {
    kind: "row",
    group: "soundtrack",
    search: { contributesTo: "soundtrackRecording" },
    label: "Quality",
    description: "Compressed uses about 60 MB an hour, lossless about 700 MB.",
    availableWhen: isSoundtrackRecordingRowAvailable,
    keywords: ["lossless", "compressed", "wav", "size"],
  },
});
