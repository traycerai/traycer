import {
  formatChordForDisplay,
  type ChordString,
} from "@/lib/keybindings/chord";
import { isMac } from "@/lib/keybindings/platform";

/** What a person types for a modifier, which the stored chord names once. */
function modifierNames(part: string): ReadonlyArray<string> {
  switch (part) {
    case "mod":
      return isMac() ? ["cmd", "command", "⌘"] : ["ctrl", "control"];
    case "ctrl":
      return ["ctrl", "control", "⌃"];
    case "alt":
      return ["alt", "option", "⌥"];
    case "shift":
      return ["shift", "⇧"];
    default:
      return [part];
  }
}

function keysOnly(text: string): string {
  return text.toLowerCase().replace(/[\s+]/g, "");
}

/**
 * Whether a shortcut answers a search: every word is in its name, or every
 * word is one of its keys ("ctrl k", "shift+t"). One letter names a key whole,
 * so "k" does not answer with every chord that has Backspace in it.
 */
export function shortcutMatches(
  query: string,
  label: string,
  chord: ChordString | null,
): boolean {
  const terms = query
    .toLowerCase()
    .split(/[\s+]+/)
    .filter((term) => term.length > 0);
  const name = label.toLowerCase();
  if (terms.every((term) => name.includes(term))) return true;
  if (chord === null) return false;
  // As the row shows them, which on a Mac runs the keys together: "⌘⇧K".
  const typed = keysOnly(query);
  if (
    typed.length > 1 &&
    keysOnly(formatChordForDisplay(chord)).startsWith(typed)
  )
    return true;
  const keys = chord.toLowerCase().split("+").flatMap(modifierNames);
  return terms.every((term) =>
    keys.some(
      (key) => key === term || (term.length > 1 && key.startsWith(term)),
    ),
  );
}
