import type { IpcMainInvokeEvent } from "electron";
import { observeHostRegistrations } from "@traycer-clients/shared/host-client/host-registration";
import type { RegistrationSignal } from "../../ipc-contracts/platform-types";

interface DocumentState {
  recovery: boolean;
}
const documents = new WeakMap<object, DocumentState>();

// Electron can keep a frame across reload. A new document must announce
// support itself before it can receive the extended envelope.
export function hostDocument(event: IpcMainInvokeEvent) {
  const frame = event.senderFrame;
  if (
    !frame ||
    frame.isDestroyed?.() ||
    event.sender.isDestroyed?.() ||
    (event.sender.mainFrame && event.sender.mainFrame !== frame)
  )
    return null;
  const existing = documents.get(frame);
  if (existing) return existing;
  const state = { recovery: false };
  documents.set(frame, state);
  const clear = () => {
    documents.delete(frame);
    event.sender.removeListener("did-start-navigation", navigate);
    event.sender.removeListener("did-navigate", clear);
  };
  const navigate = (
    _event: Electron.Event,
    _url: string,
    inPlace: boolean,
    main: boolean,
  ) => {
    if (!main || inPlace) return;
    clear();
  };
  event.sender.on?.("did-start-navigation", navigate);
  // The outgoing document may have called again between start and commit.
  event.sender.on?.("did-navigate", clear);
  return state;
}

/** Resolved only after looking up the target window, immediately before send. */
export class HostDelivery {
  constructor(
    private readonly current: unknown,
    private readonly released: unknown,
  ) {}
  private excluded?: object;
  static except(payload: unknown, origin: object) {
    const delivery = new HostDelivery(payload, payload);
    delivery.excluded = origin;
    return delivery;
  }
  forFrame(frame: object | undefined): unknown {
    const document = frame && documents.get(frame);
    if (document && document === this.excluded) return undefined;
    return document?.recovery ? this.current : this.released;
  }
}

// Keep only main's last published decision per computer. A durable entry
// which has never been observed by this process gives a window no access.
const latest = new Map<string, RegistrationSignal>();
export function registrationSnapshot(): readonly RegistrationSignal[] {
  return [...latest.values()];
}

export function publishRegistrations(
  send: (delivery: HostDelivery) => void,
): () => void {
  let sequence = 0;
  const stop = observeHostRegistrations((store, registry, ids) => {
    const changes: RegistrationSignal[] = [];
    for (const hostId of ids) {
      const numbered = store.get(registry, hostId);
      const accepted = numbered?.accepted ?? store.legacy(registry, hostId);
      if (!accepted) continue;
      const signal: RegistrationSignal = {
        kind: "registration",
        registry,
        hostId,
        sequence: ++sequence,
        history: numbered ?? { accepted, pending: null },
      };
      latest.set(JSON.stringify([registry, hostId]), signal);
      changes.push(signal);
    }
    if (changes.length)
      send(new HostDelivery({ kind: "registrations", changes }, undefined));
  });
  return () => {
    stop();
    latest.clear();
  };
}
