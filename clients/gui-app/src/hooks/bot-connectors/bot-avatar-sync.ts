import { createContext, useContext } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  refreshBotConnectorReads,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  liveSignIn,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import type { MascotLook } from "@/lib/task-bots/mascot-mark";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { mascotPng } from "@/lib/task-bots/mascot-png";

/** How one picture step answered. */
export type BotAvatarStep<Value> =
  | { readonly kind: "done"; readonly value: Value }
  /** Nothing is known to have changed (503); the same step may be asked again. */
  | { readonly kind: "retry" }
  /** The settings moved since the picture was staged (409); stage it again. */
  | { readonly kind: "stale" }
  /** The server will not take it (400, 403, 404, 413); asking again cannot help. */
  | { readonly kind: "refused" };

/** A picture the server holds pending, and the settings revision it was staged against. */
export interface StagedBotPicture {
  readonly pictureId: string;
  readonly expectedUpdatedAt: string | null;
}

/**
 * PROVISIONAL: stands in for traycer-server's bot picture wire, a target with
 * no deployed route (s1-core-interfaces.md, "Bot picture user-session wire").
 * `stage` is `POST /api/connector-avatars/pending` with the bot key and the
 * PNG; the server mints a fresh picture id per call, so a lost answer leaves
 * an unreferenced pending object that expires. `commit` is
 * `PUT /api/connector-bindings/picture` naming that id under the revision it
 * was staged against; a retry answers done when the settings already name
 * it. The app provides no publisher, so no picture call is made yet.
 */
export interface BotAvatarPublisher {
  stage(
    upload: { readonly bot: ConnectorBotKey; readonly png: Uint8Array },
    origin: BotConnectorSignIn,
  ): Promise<BotAvatarStep<StagedBotPicture>>;
  commit(
    request: {
      readonly bot: ConnectorBotKey;
      readonly staged: StagedBotPicture;
    },
    origin: BotConnectorSignIn,
  ): Promise<BotAvatarStep<null>>;
}

/** The avatar wire below it; null (the app's default) sends nothing. */
export const BotAvatarPublisherContext =
  createContext<BotAvatarPublisher | null>(null);

/** Waits between attempts of one step, in milliseconds; then it stops. */
const RETRY_DELAYS_MS = [1_000, 4_000, 15_000, 60_000] as const;

/** One bot's picture on its way to the server, under one sign-in session. */
interface PendingAvatar {
  readonly bot: ConnectorBotKey;
  readonly client: BotConnectorSettingsClient;
  readonly drawn: BotConnectorSignIn;
  readonly png: Uint8Array;
  /** Once the bot's settings name the picture: their revision has moved. */
  readonly committed: () => void;
  /** Held from the server's answer until the settings write lands. */
  staged: StagedBotPicture | null;
  failures: number;
  timer: number | null;
  running: boolean;
}

/**
 * The bots' pictures on their way to one publisher. A bot holds one picture
 * at a time: a newer look supersedes it, and an answer for the older one
 * changes nothing; the same look again keeps it, with what was staged, and
 * resumes it if it ran out of retries. A picture is dropped once it is
 * published or refused, or its sign-in has moved.
 */
class BotAvatarSync {
  readonly #publisher: BotAvatarPublisher;
  readonly #pending = new Map<string, PendingAvatar>();

  constructor(publisher: BotAvatarPublisher) {
    this.#publisher = publisher;
  }

  publish(args: {
    readonly client: BotConnectorSettingsClient;
    readonly drawn: BotConnectorSignIn;
    readonly bot: ConnectorBotKey;
    readonly look: MascotLook;
    readonly committed: () => void;
  }): void {
    const key = JSON.stringify([
      args.bot.taskId,
      args.bot.botOwnerKey,
      args.bot.botChatId,
      args.drawn.identity,
      args.drawn.session,
    ]);
    const png = mascotPng(args.look);
    const held = this.#pending.get(key);
    if (held !== undefined && sameBytes(held.png, png)) {
      held.failures = 0;
      if (!held.running && held.timer === null) void this.#run(key, held);
      return;
    }
    if (held !== undefined && held.timer !== null) {
      window.clearTimeout(held.timer);
    }
    const pending: PendingAvatar = {
      bot: args.bot,
      client: args.client,
      drawn: args.drawn,
      png,
      committed: args.committed,
      staged: null,
      failures: 0,
      timer: null,
      running: false,
    };
    this.#pending.set(key, pending);
    void this.#run(key, pending);
  }

  async #run(key: string, pending: PendingAvatar): Promise<void> {
    pending.timer = null;
    pending.running = true;
    const answer = await this.#step(pending);
    pending.running = false;
    if (this.#pending.get(key) !== pending) return;
    if (answer === "next") {
      void this.#run(key, pending);
      return;
    }
    if (answer === "done") pending.committed();
    if (answer === "retry") {
      const delay = RETRY_DELAYS_MS.at(pending.failures);
      pending.failures += 1;
      // Out of retries, the picture stays held, stopped: the same look asked
      // for again resumes it where it stopped.
      if (delay !== undefined) {
        pending.timer = window.setTimeout(
          () => void this.#run(key, pending),
          delay,
        );
      }
      return;
    }
    this.#pending.delete(key);
  }

  /**
   * One step of a picture: stage it, else commit what was staged. A stale
   * commit drops what was staged, so the next attempt stages the picture
   * again against the settings as they are then.
   */
  async #step(
    pending: PendingAvatar,
  ): Promise<"next" | "done" | "retry" | "drop"> {
    const origin = liveSignIn(pending.client, pending.drawn);
    if (origin === null) return "drop";
    try {
      if (pending.staged === null) {
        const staged = await this.#publisher.stage(
          { bot: pending.bot, png: pending.png },
          origin,
        );
        if (staged.kind !== "done") return outcomeOf(staged);
        pending.staged = staged.value;
        pending.failures = 0;
        return "next";
      }
      const committed = await this.#publisher.commit(
        { bot: pending.bot, staged: pending.staged },
        origin,
      );
      if (committed.kind === "stale") pending.staged = null;
      return outcomeOf(committed);
    } catch {
      return "retry";
    }
  }
}

function outcomeOf(step: BotAvatarStep<unknown>): "done" | "retry" | "drop" {
  switch (step.kind) {
    case "done":
      return "done";
    case "retry":
    case "stale":
      return "retry";
    case "refused":
      return "drop";
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

const syncs = new WeakMap<BotAvatarPublisher, BotAvatarSync>();

function syncOf(publisher: BotAvatarPublisher): BotAvatarSync {
  const existing = syncs.get(publisher);
  if (existing !== undefined) return existing;
  const sync = new BotAvatarSync(publisher);
  syncs.set(publisher, sync);
  return sync;
}

/**
 * Sends `bot`'s mascot to the chat platforms it is connected to, under the
 * sign-in drawn now, without a control of its own; it outlives the surface
 * that asked. Does nothing while no avatar wire is provided.
 */
export function useBotAvatarPublish(
  bot: ConnectorBotKey,
): (look: MascotLook) => void {
  const publisher = useContext(BotAvatarPublisherContext);
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return (look) => {
    if (publisher === null || viewer.signIn === null) return;
    syncOf(publisher).publish({
      client: viewer.client,
      drawn: viewer.signIn,
      bot,
      look,
      // The picture and the audience share the settings revision, so the
      // audience read is asked again for the version a Save will name.
      committed: () =>
        void refreshBotConnectorReads(queryClient, {
          queryKey: botConnectorQueryKeys.audience(viewer, bot),
        }),
    });
  };
}
