import { Directory, File, Paths } from "expo-file-system";
import { onAccountLeft } from "../../auth/account-scope";

/** A picture of a page as it looked once it had settled. */
export interface Still {
  readonly uri: string;
  readonly height: number;
}

const KEPT = 24;
const root = new Directory(Paths.cache, "traycer-stills");
/** Pictures of pages by what they show, oldest use first. */
const stills = new Map<string, Still>();
let started = false;

/** An earlier run's pictures have no entry here, so nothing would show them. */
function begin(): void {
  if (started) return;
  if (root.exists) root.delete();
  root.create({ intermediates: true });
  started = true;
}

onAccountLeft(() => {
  stills.clear();
  // Whatever this can't delete, the next picture does.
  started = false;
  try {
    if (root.exists) root.delete();
  } catch {}
});

function erase(uri: string): void {
  const file = new File(uri);
  if (file.exists) file.delete();
}

/** Keeps the picture just written at `taken`, and says where it is now. */
export function keepStill(key: string, taken: Still): Still {
  let still: Still;
  try {
    begin();
    const picture = new File(taken.uri);
    const place = new File(root, picture.name);
    picture.moveSync(place);
    still = { uri: place.uri, height: taken.height };
  } catch (error) {
    erase(taken.uri);
    throw error;
  }
  const replaced = stills.get(key);
  if (replaced !== undefined) erase(replaced.uri);
  stills.delete(key);
  stills.set(key, still);
  for (const [oldest, { uri }] of stills) {
    if (stills.size <= KEPT) break;
    stills.delete(oldest);
    erase(uri);
  }
  return still;
}

/** Throws away a picture that came too late to be of use. */
export function dropStill(taken: Still): void {
  erase(taken.uri);
}

export function heldStill(key: string): Still | null {
  const still = stills.get(key);
  if (still === undefined) return null;
  stills.delete(key);
  // The system may empty the folder while the app is in the background.
  if (!new File(still.uri).exists) return null;
  stills.set(key, still);
  return still;
}
