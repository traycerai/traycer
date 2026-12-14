import { randomUUID } from "node:crypto";

export interface ProofDocument {
  readonly id: number;
  readonly mainFrame: object | null;
  isDestroyed(): boolean;
  on(
    event: "did-start-navigation",
    listener: (
      _event: unknown,
      url: string,
      inPlace: boolean,
      mainFrame: boolean,
    ) => void,
  ): unknown;
  on(
    event: "did-fail-load",
    listener: (
      _event: unknown,
      code: number,
      description: string,
      url: string,
      mainFrame: boolean,
    ) => void,
  ): unknown;
  on(
    event: "did-navigate" | "render-process-gone" | "destroyed",
    listener: () => void,
  ): unknown;
  removeListener(
    event: "did-start-navigation",
    listener: (
      _event: unknown,
      url: string,
      inPlace: boolean,
      mainFrame: boolean,
    ) => void,
  ): unknown;
  removeListener(
    event: "did-fail-load",
    listener: (
      _event: unknown,
      code: number,
      description: string,
      url: string,
      mainFrame: boolean,
    ) => void,
  ): unknown;
  removeListener(
    event: "did-navigate" | "render-process-gone" | "destroyed",
    listener: () => void,
  ): unknown;
}

interface Slot<T> {
  readonly frame: object;
  readonly token: string;
  readonly keys: readonly string[];
  readonly documentId: number;
  readonly pendingId: string;
  readonly protected: boolean;
  evidence: T | null;
}

interface DocumentSlots<T> {
  readonly document: ProofDocument;
  readonly entries: Map<string, Slot<T>>;
  readonly stop: () => void;
}

/** One prepared return per pending ID and document, consumed before final checks. */
export class PendingReturnProofSlot<T extends object> {
  private readonly documents = new Map<number, DocumentSlots<T>>();
  private readonly keys = new Map<string, Set<Slot<T>>>();

  begin(
    document: ProofDocument,
    frame: object,
    pendingId: string,
    key: string,
  ): {
    readonly isCurrent: () => boolean;
    readonly publish: (evidence: T) => string | null;
    readonly cancel: () => void;
  } | null {
    return this.beginFor(document, frame, pendingId, [key], true);
  }

  /** Track one driver proof against both its pending and stage records. */
  beginPair(
    document: ProofDocument,
    frame: object,
    pendingId: string,
    pendingKey: string,
    stageKey: string,
  ): {
    readonly isCurrent: () => boolean;
    readonly publish: (evidence: T) => string | null;
    readonly cancel: () => void;
  } | null {
    if (pendingKey === stageKey) return null;
    return this.beginFor(
      document,
      frame,
      pendingId,
      [pendingKey, stageKey],
      true,
    );
  }

  /** Publish an owned successor only if no other operation claimed this slot. */
  beginPairIfAbsent(
    document: ProofDocument,
    frame: object,
    pendingId: string,
    pendingKey: string,
    stageKey: string,
  ): {
    readonly isCurrent: () => boolean;
    readonly publish: (evidence: T) => string | null;
    readonly cancel: () => void;
  } | null {
    if (pendingKey === stageKey) return null;
    return this.beginFor(
      document,
      frame,
      pendingId,
      [pendingKey, stageKey],
      false,
    );
  }

  private beginFor(
    document: ProofDocument,
    frame: object,
    pendingId: string,
    keys: readonly string[],
    replace: boolean,
  ): {
    readonly isCurrent: () => boolean;
    readonly publish: (evidence: T) => string | null;
    readonly cancel: () => void;
  } | null {
    if (document.isDestroyed() || document.mainFrame !== frame) return null;
    const documentId = document.id;
    let owner = this.documents.get(documentId);
    if (owner !== undefined && owner.document !== document) {
      this.forgetDocument(documentId);
      owner = undefined;
    }
    if (owner === undefined) {
      const ended = (): void => {
        if (this.documents.get(documentId) === created)
          this.forgetDocument(documentId);
      };
      const navigate = (
        _event: unknown,
        _url: string,
        inPlace: boolean,
        mainFrame: boolean,
      ): void => {
        if (mainFrame && !inPlace) ended();
      };
      const failed = (
        _event: unknown,
        code: number,
        _description: string,
        _url: string,
        mainFrame: boolean,
      ): void => {
        if (mainFrame && code !== -3) ended();
      };
      const stop = (): void => {
        if (document.isDestroyed()) return;
        document.removeListener("did-start-navigation", navigate);
        document.removeListener("did-fail-load", failed);
        document.removeListener("did-navigate", ended);
        document.removeListener("render-process-gone", ended);
        document.removeListener("destroyed", ended);
      };
      const created: DocumentSlots<T> = { document, entries: new Map(), stop };
      this.documents.set(documentId, created);
      document.on("did-start-navigation", navigate);
      document.on("did-fail-load", failed);
      document.on("did-navigate", ended);
      document.on("render-process-gone", ended);
      document.on("destroyed", ended);
      owner = created;
    }
    const old = owner.entries.get(pendingId);
    if (old !== undefined && (!replace || old.protected)) return null;
    if (old !== undefined) this.unindex(old);
    const slot: Slot<T> = {
      frame,
      token: randomUUID(),
      keys,
      documentId,
      pendingId,
      protected: !replace,
      evidence: null,
    };
    owner.entries.set(pendingId, slot);
    for (const key of keys) {
      const keyed = this.keys.get(key) ?? new Set<Slot<T>>();
      keyed.add(slot);
      this.keys.set(key, keyed);
    }
    const isCurrent = (): boolean =>
      !document.isDestroyed() &&
      document.mainFrame === frame &&
      this.documents.get(documentId)?.entries.get(pendingId) === slot;
    return {
      isCurrent,
      publish: (evidence) => {
        if (!isCurrent() || slot.evidence !== null) return null;
        slot.evidence = evidence;
        return slot.token;
      },
      cancel: () => {
        if (this.documents.get(documentId)?.entries.get(pendingId) === slot)
          this.forget(documentId, pendingId);
      },
    };
  }

  /** Recheck the exact published proof without consuming it. */
  read(
    document: ProofDocument,
    frame: object,
    pendingId: string,
    token: string,
  ): T | null {
    if (document.isDestroyed() || document.mainFrame !== frame) return null;
    const owner = this.documents.get(document.id);
    const slot = owner?.entries.get(pendingId);
    return owner?.document === document &&
      slot !== undefined &&
      slot.frame === frame &&
      slot.token === token
      ? slot.evidence
      : null;
  }

  take(
    document: ProofDocument,
    frame: object,
    pendingId: string,
    token: string,
  ): T | null {
    if (document.isDestroyed() || document.mainFrame !== frame) return null;
    const documentId = document.id;
    const owner = this.documents.get(documentId);
    const slot = owner?.entries.get(pendingId);
    if (
      owner?.document !== document ||
      slot === undefined ||
      slot.frame !== frame ||
      slot.token !== token
    )
      return null;
    const evidence = slot.evidence;
    this.forget(documentId, pendingId);
    return evidence;
  }

  /** A changed source invalidates only the active proofs for its exact storage key. */
  invalidate(keys: readonly string[], wholeStore: boolean): void {
    if (wholeStore) {
      this.dispose();
      return;
    }
    for (const key of keys) {
      const matches = this.keys.get(key);
      if (matches === undefined) continue;
      for (const slot of [...matches]) {
        if (
          this.documents.get(slot.documentId)?.entries.get(slot.pendingId) ===
          slot
        )
          this.forget(slot.documentId, slot.pendingId);
      }
    }
  }

  /** How many live proofs, in any document, cover this storage key. */
  holders(key: string): number {
    return this.keys.get(key)?.size ?? 0;
  }

  dispose(): void {
    for (const id of this.documents.keys()) this.forgetDocument(id);
  }

  private unindex(slot: Slot<T>): void {
    for (const key of slot.keys) {
      const keyed = this.keys.get(key);
      if (keyed === undefined) continue;
      keyed.delete(slot);
      if (keyed.size === 0) this.keys.delete(key);
    }
  }

  private forgetDocument(id: number): void {
    const owner = this.documents.get(id);
    if (owner === undefined) return;
    this.documents.delete(id);
    for (const slot of owner.entries.values()) this.unindex(slot);
    owner.stop();
  }

  private forget(id: number, pendingId: string): void {
    const owner = this.documents.get(id);
    if (owner === undefined) return;
    const slot = owner.entries.get(pendingId);
    if (slot === undefined) return;
    owner.entries.delete(pendingId);
    this.unindex(slot);
    if (owner.entries.size === 0) this.forgetDocument(id);
  }
}
