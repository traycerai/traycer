/** Where the reader left a chat: the first message on screen. */
export interface Place {
  readonly key: string;
  readonly rowId: string;
  readonly blockId: string | null;
  /** How far down the screen its top stood. */
  readonly y: number;
}

const LIMIT = 60;
const places = new Map<string, Place>();

export function leavePlace(chat: string, place: Place | null) {
  places.delete(chat);
  if (place === null) return;
  places.set(chat, place);
  if (places.size > LIMIT) {
    const oldest = places.keys().next().value;
    if (oldest !== undefined) places.delete(oldest);
  }
}

export function placeOf(chat: string): Place | null {
  return places.get(chat) ?? null;
}
