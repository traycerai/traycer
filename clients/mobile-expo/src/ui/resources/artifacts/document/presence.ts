import { caretAwareness } from "@/editor-core/awareness/cursor-text-position";
import type { CollabUser } from "@/editor-core/awareness/derive-collab-user";
import { isRecord } from "@/lib/editor/prosemirror-json";
import {
  applyAwarenessUpdate,
  Awareness,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";
import * as Y from "yjs";
import { elementKey } from "./node";

/** Someone else whose cursor is in the document. */
export interface Caret {
  readonly id: number;
  readonly name: string;
  readonly color: string;
}

/** Who is where, by the key of the part their cursor is in. */
export type Carets = ReadonlyMap<string, readonly Caret[]>;

export interface Presence {
  readonly receive: (bytes: Uint8Array) => void;
  readonly carets: () => Carets;
  /** Says that this person is changing a part, or `null` when they stopped. */
  readonly stand: (user: CollabUser, element: Y.XmlElement | null) => void;
  /** Says it again, to a stream that has not heard it. */
  readonly repeat: () => void;
  readonly leave: () => void;
}

const RECEIVED = "received";

function partOf(
  fragment: Y.XmlFragment,
  position: unknown,
): Y.XmlElement | null {
  if (fragment.doc === null || !isRecord(position)) return null;
  const place = Y.createAbsolutePositionFromRelativePosition(
    Y.createRelativePositionFromJSON(position),
    fragment.doc,
  );
  if (place === null) return null;
  let at: unknown = place.type;
  if (at === fragment) at = fragment.get(place.index);
  while (at instanceof Y.AbstractType && at.parent !== fragment) at = at.parent;
  return at instanceof Y.XmlElement ? at : null;
}

/** The first text in a part, where a caret can stand. */
function textIn(element: Y.XmlElement): Y.XmlElement | Y.XmlText {
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) return child;
    if (child instanceof Y.XmlElement) return textIn(child);
  }
  return element;
}

export function openPresence(
  doc: Y.Doc,
  fragment: Y.XmlFragment,
  send: (bytes: Uint8Array) => void,
  onChange: () => void,
): Presence {
  const awareness = new Awareness(doc);
  awareness.setLocalState(null);
  const placed = caretAwareness(awareness, fragment);
  const say = (): void =>
    send(encodeAwarenessUpdate(awareness, [awareness.clientID]));
  const update = (_: unknown, origin: unknown): void => {
    if (origin === "local") say();
    else onChange();
  };
  awareness.on("update", update);

  function carets(): Carets {
    const found = new Map<string, Caret[]>();
    for (const [id, { user, cursor }] of placed.getStates()) {
      if (id === awareness.clientID || !isRecord(user) || !isRecord(cursor))
        continue;
      const { name, color } = user;
      const part = partOf(fragment, cursor.head);
      if (part === null || typeof name !== "string") continue;
      const key = elementKey(part);
      const here = found.get(key) ?? [];
      found.set(key, here);
      here.push({ id, name, color: typeof color === "string" ? color : "" });
    }
    return found;
  }

  return {
    receive: (bytes) => applyAwarenessUpdate(awareness, bytes, RECEIVED),
    carets,
    stand(user, element) {
      if (element === null) {
        if (awareness.getLocalState() !== null) awareness.setLocalState(null);
        return;
      }
      const at = Y.createRelativePositionFromTypeIndex(textIn(element), 0);
      if (awareness.getLocalState() === null) awareness.setLocalState({ user });
      placed.setLocalStateField("cursor", { anchor: at, head: at });
    },
    repeat() {
      if (awareness.getLocalState() !== null) say();
    },
    leave() {
      if (awareness.getLocalState() !== null) awareness.setLocalState(null);
      awareness.off("update", update);
      awareness.destroy();
    },
  };
}
