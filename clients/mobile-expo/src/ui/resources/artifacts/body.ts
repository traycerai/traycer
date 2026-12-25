import {
  ArtifactStreamClient,
  type ArtifactUnavailableFrame,
} from "@traycer-clients/shared/host-transport/artifact-stream-client";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { fromByteArray, toByteArray } from "react-native-quick-base64";
import * as Y from "yjs";
import { openLane } from "../../../live/directory/lane";
import { createPlane, type Readable } from "../../../live/directory/plane";
import type { Remote } from "../../../live/directory/rpc";
import { openPresence, type Carets, type Presence } from "./document/presence";

/** An artifact's body document, kept in step while something reads it. */
export interface Body {
  readonly status: "loading" | "ready" | "unavailable";
  readonly fragment: Y.XmlFragment | null;
  /** Counts the changes to `fragment`, which keeps its identity. */
  readonly changes: number;
  /** The computer is still bringing its copy up to date. */
  readonly behind: boolean;
  readonly readOnly: boolean;
  readonly reason: ArtifactUnavailableFrame["reason"] | null;
  /** Where other people are. */
  readonly carets: Carets;
}

const NO_CARETS: Carets = new Map();
const LOADING: Body = {
  status: "loading",
  fragment: null,
  changes: 0,
  behind: false,
  readOnly: false,
  reason: null,
  carets: NO_CARETS,
};

/** How often a burst of edits is drawn. */
const FRAME_MS = 120;
/** How long a closed document stays connected for a change to arrive. */
const LAST_WRITE_MS = 15_000;

export type BodyChange = (fragment: Y.XmlFragment) => void;

export interface ArtifactBody extends Readable<Body> {
  /**
   * Changes the document at once and sends the change. Settles when the
   * computer has it, and rejects when it was not taken.
   */
  write(change: BodyChange): Promise<void>;
  /** Shows others which part this person is changing. */
  readonly stand: Presence["stand"];
}

interface Sent {
  /** This phone's clock in the document once the change is in. */
  readonly clock: number;
  readonly update: Uint8Array;
  readonly settle: (error: Error | null) => void;
}

/** What a stream holds while it is open. */
interface Session {
  readonly fragment: Y.XmlFragment;
  readonly send: (update: Uint8Array) => void;
  readonly say: (presence: Uint8Array) => void;
}

function sameCarets(a: Carets, b: Carets): boolean {
  return (
    a.size === b.size &&
    (a.size === 0 || JSON.stringify([...a]) === JSON.stringify([...b]))
  );
}

export function artifactBody(
  remote: Remote,
  epicId: string,
  artifactId: string,
  authorityEpoch: string,
): ArtifactBody {
  let session: Session | null = null;
  let sent: readonly Sent[] = [];
  let ended: (() => void) | null = null;
  let presence: Presence | null = null;

  function covered(clock: number): void {
    const done = sent.filter((change) => change.clock <= clock);
    sent = sent.filter((change) => change.clock > clock);
    for (const { settle } of done) settle(null);
    if (sent.length === 0) ended?.();
  }
  function refuse(message: string): void {
    const lost = sent;
    sent = [];
    for (const { settle } of lost) settle(new Error(message));
    ended?.();
  }

  const plane = createPlane<Body>(LOADING, (self) => {
    let doc: Y.Doc | null = null;
    let docGuid = "";
    let drawing: ReturnType<typeof setTimeout> | null = null;
    const patch = (next: Partial<Body>): void =>
      self.set({ ...self.get(), ...next });
    let edited = false;
    const caretsNow = (): Carets => {
      const last = self.get().carets;
      const next = presence?.carets() ?? NO_CARETS;
      return sameCarets(last, next) ? last : next;
    };
    const draw = (edit: boolean): void => {
      edited ||= edit;
      drawing ??= setTimeout(() => {
        drawing = null;
        const { changes, carets: last } = self.get();
        const carets = caretsNow();
        if (edited || carets !== last)
          patch({ changes: edited ? changes + 1 : changes, carets });
        edited = false;
      }, FRAME_MS);
    };
    const close = openLane(
      remote,
      (lane) => {
        const stream = new ArtifactStreamClient({
          wsStreamClient: remote.streamClient,
          epicId,
          artifactId,
          authorityEpoch,
          seedOfferProvider: () =>
            doc === null
              ? null
              : {
                  knownDocGuid: docGuid,
                  stateVectorBase64: fromByteArray(Y.encodeStateVector(doc)),
                },
          callbacks: {
            onDoc(frame, bytes) {
              if (!lane.current()) return;
              lane.received();
              if (doc === null || frame.docGuid !== docGuid) {
                refuse("The document was replaced.");
                presence?.leave();
                presence = null;
                doc?.destroy();
                doc = new Y.Doc({ guid: frame.docGuid });
                docGuid = frame.docGuid;
              }
              Y.applyUpdate(doc, bytes);
              const fragment = doc.getXmlFragment(
                artifactBodyFragmentName(artifactId),
              );
              session = {
                fragment,
                send: (update) => stream.applyUpdate(docGuid, update, null),
                say: (bytes) => stream.awareness(bytes),
              };
              if (presence === null)
                presence = openPresence(
                  doc,
                  fragment,
                  (bytes) => session?.say(bytes),
                  () => draw(false),
                );
              else presence.repeat();
              for (const { update } of sent) session.send(update);
              self.set({
                status: "ready",
                fragment,
                changes: self.get().changes + 1,
                behind: false,
                readOnly: frame.readOnly === true,
                reason: null,
                carets: caretsNow(),
              });
            },
            onDocUpdate(frame, bytes) {
              if (!lane.current() || frame.docGuid !== docGuid) return;
              lane.received();
              if (doc !== null) Y.applyUpdate(doc, bytes);
              draw(true);
            },
            onDocAck(frame) {
              if (!lane.current() || frame.docGuid !== docGuid) return;
              if (doc === null) return;
              covered(
                Y.decodeStateVector(
                  toByteArray(frame.coverageStateVectorBase64),
                ).get(doc.clientID) ?? 0,
              );
            },
            onAwareness(_, bytes) {
              if (lane.current()) presence?.receive(bytes);
            },
            onUnavailable(frame) {
              if (!lane.current()) return;
              lane.received();
              if (frame.terminal) refuse("The document is unavailable.");
              patch({
                status: frame.terminal ? "unavailable" : "loading",
                reason: frame.reason,
              });
            },
            onBodySync(frame) {
              if (lane.current()) patch({ behind: frame.state !== "synced" });
            },
            onSessionRecords: () => undefined,
            onPlacedRefused: () => undefined,
            onConnectionStatus: lane.status,
          },
        });
        return stream;
      },
      () => undefined,
    );
    return () => {
      presence?.leave();
      presence = null;
      const last = session;
      session = null;
      if (drawing !== null) clearTimeout(drawing);
      self.set(LOADING);
      const end = (): void => {
        ended = null;
        close();
        last?.fragment.doc?.destroy();
      };
      if (sent.length === 0) {
        end();
        return;
      }
      const patience = setTimeout(
        () => refuse("The computer did not answer."),
        LAST_WRITE_MS,
      );
      ended = () => {
        clearTimeout(patience);
        end();
      };
    };
  });

  return {
    get: plane.get,
    subscribe: plane.subscribe,
    stand: (user, element) => presence?.stand(user, element),
    write(change) {
      const open = session;
      const doc = open?.fragment.doc;
      if (!open || !doc || plane.get().readOnly)
        return Promise.reject(new Error("The document is unavailable."));
      const updates: Uint8Array[] = [];
      const collect = (update: Uint8Array): void => {
        updates.push(update);
      };
      doc.on("update", collect);
      try {
        doc.transact(() => change(open.fragment), "phone");
      } finally {
        doc.off("update", collect);
      }
      if (updates.length === 0) return Promise.resolve();
      plane.set({ ...plane.get(), changes: plane.get().changes + 1 });
      const update = Y.mergeUpdates(updates);
      return new Promise((resolve, reject) => {
        sent = [
          ...sent,
          {
            clock: Y.getState(doc.store, doc.clientID),
            update,
            settle: (error) => (error === null ? resolve() : reject(error)),
          },
        ];
        open.send(update);
      });
    },
  };
}

const NONE: ArtifactBody = {
  get: () => LOADING,
  subscribe: () => () => undefined,
  write: () => Promise.reject(new Error("The document is unavailable.")),
  stand: () => undefined,
};

/** `artifactId` is `null` for an artifact whose body is not a live document. */
export function useArtifactBody(
  remote: Remote,
  epicId: string,
  artifactId: string | null,
  authorityEpoch: string,
): Pick<ArtifactBody, "write" | "stand"> & { readonly body: Body } {
  const source = useMemo(
    () =>
      artifactId === null
        ? NONE
        : artifactBody(remote, epicId, artifactId, authorityEpoch),
    [remote, epicId, artifactId, authorityEpoch],
  );
  const body = useSyncExternalStore(source.subscribe, source.get);
  return { body, write: source.write, stand: source.stand };
}

/**
 * Asks the computer to keep an artifact's folder captured while it is on
 * screen, which an open body does and a page's files alone do not.
 */
export function useHeldFolder(
  remote: Remote,
  epicId: string,
  artifactId: string,
  authorityEpoch: string,
): void {
  useEffect(
    () =>
      artifactBody(remote, epicId, artifactId, authorityEpoch).subscribe(
        () => undefined,
      ),
    [remote, epicId, artifactId, authorityEpoch],
  );
}
