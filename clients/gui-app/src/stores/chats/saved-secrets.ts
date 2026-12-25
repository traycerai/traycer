import { createStore } from "zustand/vanilla";
import { v4 as uuidv4 } from "uuid";
import {
  SECRET_NOT_READY_CODE,
  SECRET_PLACE_CHANGED_CODE,
} from "@traycer/protocol/host/agent/gui/secret-request-codes";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { ChatStreamClientHandle } from "./chat-session-store";

type ActionAck = Pick<
  Parameters<ChatStreamCallbacks["onActionAck"]>[0],
  "clientActionId" | "action" | "status" | "code"
>;

/** How long after a "not ready yet" the host is told again. */
const TELL_AGAIN_MS = 3_000;
/** How long one connection's host is told before the person decides again. */
const GIVE_UP_MS = 60_000;

/** A secret the app saved, or found saved, in the environment. */
export interface SavedSecret {
  readonly environmentId: string;
  readonly name: string;
}

interface Telling extends SavedSecret {
  /** The frame the host has not answered; `null` before one and between two. */
  readonly actionId: string | null;
  readonly sent: boolean;
  readonly giveUpAt: number;
  readonly timer: number | null;
}

interface View {
  /**
   * Whether programs on this host get its environment's secrets; `null` from
   * a host that doesn't say.
   */
  readonly environmentSecretsUsable: boolean | null;
  /** Whether the host takes the answer of a secret saved in the environment. */
  readonly canTell: boolean;
  /** The requests whose secret is saved and whose host is still to be told. */
  readonly telling: ReadonlySet<string>;
  /** Moves when the host refused an answer because it saves elsewhere now. */
  readonly placeChanges: number;
}

const NOTHING_SAVED: View = {
  environmentSecretsUsable: null,
  canTell: false,
  telling: new Set(),
  placeChanges: 0,
};

/** The view of a card whose chat has no live session. */
export const noSavedSecretsView = createStore<View>(() => NOTHING_SAVED);

/**
 * The secret requests answered by a save in the environment, one controller per
 * live chat and above its cards: a card can scroll away between the save and
 * the host's answer. It never holds a value.
 *
 * Not the store's pending actions: the host may have to be told several times,
 * and its "not ready yet" is no failure to show.
 */
export class SavedSecrets {
  readonly view = createStore<View>(() => NOTHING_SAVED);
  private readonly tellings = new Map<string, Telling>();

  constructor(
    private readonly deps: {
      readonly epicId: string;
      readonly chatId: string;
      /** The open connection whose line carries the answer, or `null`. */
      readonly client: () => ChatStreamClientHandle | null;
      readonly requestOpen: (requestId: string) => boolean;
      /** The secret is saved, but someone answered the request first. */
      readonly answeredByOther: (name: string) => void;
    },
  ) {}

  tell(requestId: string, saved: SavedSecret): void {
    // A host that can't be told leaves the request on the card, for the person.
    if (this.tellings.has(requestId) || !this.view.getState().canTell) return;
    this.keep(requestId, {
      ...saved,
      actionId: null,
      sent: false,
      giveUpAt: Date.now() + GIVE_UP_MS,
      timer: null,
    });
    this.send(requestId);
  }

  /** Whether the ack was one of these answers', with nothing left to report. */
  acknowledge(frame: ActionAck): boolean {
    if (
      frame.status === "rejected" &&
      frame.code === SECRET_PLACE_CHANGED_CODE
    ) {
      this.view.setState((view) => ({ placeChanges: view.placeChanges + 1 }));
    }
    if (frame.action !== "requestSecretSaved") return false;
    const entry = [...this.tellings].find(
      ([, telling]) => telling.actionId === frame.clientActionId,
    );
    if (entry === undefined) return true;
    const [requestId, telling] = entry;
    if (
      frame.status === "rejected" &&
      frame.code === SECRET_NOT_READY_CODE &&
      Date.now() + TELL_AGAIN_MS < telling.giveUpAt
    ) {
      this.keep(requestId, {
        ...telling,
        actionId: null,
        timer: window.setTimeout(() => this.send(requestId), TELL_AGAIN_MS),
      });
      return true;
    }
    this.drop(requestId);
    if (frame.status === "accepted") return true;
    switch (frame.code) {
      case "REQUEST_SETTLED":
      case "REQUEST_NOT_FOUND":
        this.deps.answeredByOther(telling.name);
        return true;
      case SECRET_NOT_READY_CODE:
      case SECRET_PLACE_CHANGED_CODE:
        return true;
      default:
        return false;
    }
  }

  /**
   * The connection is not open. One that is held keeps its answers to come;
   * any other loses them, and its host is told again on the next one.
   */
  paused(held: boolean): void {
    for (const [requestId, telling] of this.tellings) {
      this.keep(requestId, {
        ...telling,
        actionId: held ? telling.actionId : null,
        timer: null,
      });
    }
  }

  /** A held connection goes on. */
  resumed(): void {
    for (const [requestId, telling] of this.tellings) {
      if (telling.timer !== null) continue;
      const waiting = { ...telling, giveUpAt: Date.now() + GIVE_UP_MS };
      this.awaitAnswer(requestId, waiting);
      if (telling.actionId === null) this.send(requestId);
    }
  }

  /** A snapshot, once the store holds the requests it names. */
  snapshot(environmentSecretsUsable: boolean | null): void {
    const canTell = this.deps.client() !== null;
    this.view.setState({ environmentSecretsUsable, canTell });
    for (const [requestId, telling] of this.tellings) {
      if (telling.timer !== null || this.deps.requestOpen(requestId)) continue;
      this.drop(requestId);
      // A frame that went out may be what answered it.
      if (!telling.sent) this.deps.answeredByOther(telling.name);
    }
    if (canTell) this.resumed();
    // The host came back as one that can't be told.
    else this.dispose();
  }

  dispose(): void {
    for (const requestId of this.tellings.keys()) this.drop(requestId);
  }

  private send(requestId: string): void {
    const telling = this.tellings.get(requestId);
    if (telling === undefined) return;
    const client = this.deps.client();
    if (client === null) {
      this.keep(requestId, { ...telling, actionId: null, timer: null });
      return;
    }
    const clientActionId = uuidv4();
    this.awaitAnswer(requestId, {
      ...telling,
      actionId: clientActionId,
      sent: true,
    });
    client.sendAction({
      kind: "requestSecretSaved",
      hasBinaryPayload: false,
      epicId: this.deps.epicId,
      chatId: this.deps.chatId,
      clientActionId,
      requestId,
      environmentId: telling.environmentId,
    });
  }

  private awaitAnswer(requestId: string, telling: Telling): void {
    this.keep(requestId, {
      ...telling,
      timer: window.setTimeout(
        () => this.drop(requestId),
        telling.giveUpAt - Date.now(),
      ),
    });
  }

  private keep(requestId: string, telling: Telling): void {
    const timer = this.tellings.get(requestId)?.timer ?? null;
    if (timer !== null && timer !== telling.timer) window.clearTimeout(timer);
    this.tellings.set(requestId, telling);
    this.publish();
  }

  private drop(requestId: string): void {
    const timer = this.tellings.get(requestId)?.timer ?? null;
    if (timer !== null) window.clearTimeout(timer);
    this.tellings.delete(requestId);
    this.publish();
  }

  private publish(): void {
    const { telling } = this.view.getState();
    if (
      telling.size === this.tellings.size &&
      [...telling].every((requestId) => this.tellings.has(requestId))
    )
      return;
    this.view.setState({ telling: new Set(this.tellings.keys()) });
  }
}
