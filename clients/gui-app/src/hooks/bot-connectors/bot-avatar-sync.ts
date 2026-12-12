import { createContext, useContext } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { ConnectorBotAudienceResponse } from "@traycer/protocol/environment/connector-bot-audience";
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
import {
  forgetBotPicture,
  forgetBotPictures,
  keepBotPicture,
  keptBotPictures,
} from "@/hooks/bot-connectors/bot-avatar-pending";
import type { MascotLook } from "@/lib/task-bots/mascot-mark";
import {
  botConnectorQueryKeys,
  type BotConnectorReadScope,
} from "@/lib/query-keys";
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

/** The picture a bot's settings name, and their version (null: no settings yet). */
export interface BotPictureRead {
  readonly pictureId: string | null;
  readonly updatedAt: string | null;
}

/**
 * PROVISIONAL: stands in for traycer-server's bot picture wire, a target with
 * no deployed route (s1-core-interfaces.md, "Bot picture user-session wire").
 * `stage` is `POST /api/connector-avatars/pending` with the bot key and the
 * PNG; the server mints a fresh picture id per call, so a lost answer leaves
 * an unreferenced pending object that expires. `commit` is
 * `PUT /api/connector-bindings/picture` naming that id under the revision it
 * was staged against; an id no longer pending answers stale. `read` is
 * `GET /api/connector-bindings/picture`. The app provides no publisher, so
 * no picture call is made yet.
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
  read(
    request: { readonly bot: ConnectorBotKey },
    origin: BotConnectorSignIn,
  ): Promise<BotAvatarStep<BotPictureRead>>;
}

/** The avatar wire below it; null (the app's default) sends nothing. */
export const BotAvatarPublisherContext =
  createContext<BotAvatarPublisher | null>(null);

/** Waits between attempts of one step, in milliseconds; then it stops. */
const RETRY_DELAYS_MS = [1_000, 4_000, 15_000, 60_000] as const;

/** The settings version a picture is known current at; null: no settings yet. */
interface KnownRevision {
  readonly value: string | null;
}

/** One bot's picture on its way to the server, under one sign-in session. */
interface PendingAvatar {
  readonly bot: ConnectorBotKey;
  readonly client: BotConnectorSettingsClient;
  readonly drawn: BotConnectorSignIn;
  readonly look: MascotLook;
  readonly png: Uint8Array;
  /** Once the bot's settings name the picture: their revision has moved. */
  readonly committed: () => void;
  /** Held from the server's answer until the settings write lands. */
  staged: StagedBotPicture | null;
  /**
   * The version the picture is known current at: the staged token, else the
   * version read when the look was saved; null when unknown. Only a picture
   * with a known version is kept across a reload.
   */
  revision: KnownRevision | null;
  /**
   * A commit went out without a known answer, or the picture was kept across
   * a reload: the settings are read before anything is sent again.
   */
  unsure: boolean;
  /**
   * Kept across a reload: its look may since have been replaced elsewhere,
   * so it goes on only while the settings are where it left them.
   */
  restored: boolean;
  failures: number;
  timer: number | null;
  running: boolean;
}

type StepAnswer = "next" | "done" | "retry" | "drop";

function pendingKey(bot: ConnectorBotKey, drawn: BotConnectorSignIn): string {
  return JSON.stringify([
    bot.taskId,
    bot.botOwnerKey,
    bot.botChatId,
    drawn.identity,
    drawn.session,
  ]);
}

function sameSession(
  a: BotConnectorSignIn | null,
  b: BotConnectorSignIn | null,
): boolean {
  return (
    a !== null &&
    b !== null &&
    a.identity === b.identity &&
    a.session === b.session
  );
}

/**
 * The bots' pictures on their way to one publisher. A bot holds one picture
 * at a time: a newer look supersedes it, and an answer for the older one
 * changes nothing; the same look again keeps it, with what was staged, and
 * resumes it if it ran out of retries. A picture is dropped once it is
 * published or refused, or its sign-in has moved.
 *
 * Each picture is also kept in the person's local storage, written before
 * the step it guards (the look before staging, the staged id and token
 * before the settings write), so a reload resumes it for the same account
 * and bot, never another. A sign-in that ends in this app forgets them.
 */
class BotAvatarSync {
  readonly #publisher: BotAvatarPublisher;
  readonly #pending = new Map<string, PendingAvatar>();
  /** The sign-in each watched client was last seen under. */
  readonly #watched = new Map<
    BotConnectorSettingsClient,
    BotConnectorSignIn | null
  >();
  /** The sessions whose kept pictures were resumed. */
  readonly #restored = new Set<string>();

  constructor(publisher: BotAvatarPublisher) {
    this.#publisher = publisher;
  }

  publish(args: {
    readonly client: BotConnectorSettingsClient;
    readonly drawn: BotConnectorSignIn;
    readonly bot: ConnectorBotKey;
    readonly look: MascotLook;
    readonly revision: KnownRevision | null;
    readonly committed: () => void;
  }): void {
    this.#watch(args.client);
    const key = pendingKey(args.bot, args.drawn);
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
      look: args.look,
      png,
      committed: args.committed,
      staged: null,
      revision: args.revision,
      unsure: false,
      restored: false,
      failures: 0,
      timer: null,
      running: false,
    };
    this.#pending.set(key, pending);
    keep(pending);
    void this.#run(key, pending);
  }

  /**
   * Resumes the pictures kept for `drawn`'s account, once per session, and
   * watches `client`, so a sign-in that ends forgets its pictures.
   */
  restore(args: {
    readonly client: BotConnectorSettingsClient;
    readonly drawn: BotConnectorSignIn | null;
    readonly committed: (bot: ConnectorBotKey) => void;
  }): void {
    this.#watch(args.client);
    const { drawn } = args;
    if (drawn === null) return;
    const session = JSON.stringify([drawn.identity, drawn.session]);
    if (this.#restored.has(session)) return;
    this.#restored.add(session);
    for (const kept of keptBotPictures(drawn.identity)) {
      const key = pendingKey(kept.bot, drawn);
      if (this.#pending.has(key)) continue;
      let png: Uint8Array;
      try {
        png = mascotPng(kept.look);
      } catch {
        forgetBotPicture(drawn.identity, kept.bot);
        continue;
      }
      const pending: PendingAvatar = {
        bot: kept.bot,
        client: args.client,
        drawn,
        look: kept.look,
        png,
        committed: () => args.committed(kept.bot),
        staged: kept.staged,
        revision: { value: kept.revision },
        unsure: true,
        restored: true,
        failures: 0,
        timer: null,
        running: false,
      };
      this.#pending.set(key, pending);
      void this.#run(key, pending);
    }
  }

  #watch(client: BotConnectorSettingsClient): void {
    if (this.#watched.has(client)) return;
    this.#watched.set(client, client.signIn());
    // Lives as long as the client, which its auth service holds.
    client.subscribe(() => {
      const seen = this.#watched.get(client) ?? null;
      const now = client.signIn();
      this.#watched.set(client, now);
      if (seen === null || sameSession(seen, now)) return;
      forgetBotPictures(seen.identity);
      for (const [key, pending] of this.#pending) {
        if (pending.client !== client || !sameSession(pending.drawn, seen)) {
          continue;
        }
        if (pending.timer !== null) window.clearTimeout(pending.timer);
        this.#pending.delete(key);
      }
    });
  }

  async #run(key: string, pending: PendingAvatar): Promise<void> {
    pending.timer = null;
    pending.running = true;
    const answer = await this.#step(pending);
    pending.running = false;
    if (this.#pending.get(key) !== pending) return;
    if (answer === "done" || answer === "drop") {
      this.#pending.delete(key);
      forgetBotPicture(pending.drawn.identity, pending.bot);
      if (answer === "done") pending.committed();
      return;
    }
    keep(pending);
    if (answer === "next") {
      void this.#run(key, pending);
      return;
    }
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
  }

  /**
   * One step of a picture: settle what is unsure from the settings, else
   * stage it, else commit what was staged. A stale commit drops what was
   * staged, so the next attempt stages the picture again against the
   * settings as they are then.
   */
  async #step(pending: PendingAvatar): Promise<StepAnswer> {
    const origin = liveSignIn(pending.client, pending.drawn);
    if (origin === null) return "drop";
    try {
      if (pending.unsure) return await this.#settle(pending, origin);
      if (pending.staged === null) {
        const staged = await this.#publisher.stage(
          { bot: pending.bot, png: pending.png },
          origin,
        );
        if (staged.kind !== "done") return outcomeOf(staged);
        pending.staged = staged.value;
        pending.revision = { value: staged.value.expectedUpdatedAt };
        pending.failures = 0;
        return "next";
      }
      pending.unsure = true;
      const committed = await this.#publisher.commit(
        { bot: pending.bot, staged: pending.staged },
        origin,
      );
      // A retryable answer may still have landed; the settings tell.
      if (committed.kind !== "retry") pending.unsure = false;
      if (committed.kind === "stale") {
        pending.staged = null;
        pending.revision = null;
      }
      return outcomeOf(committed);
    } catch {
      return "retry";
    }
  }

  /**
   * Reads the bot's settings before sending again: they may already name
   * the picture. A picture kept across a reload goes on only while the
   * settings are at the version it was kept at.
   */
  async #settle(
    pending: PendingAvatar,
    origin: BotConnectorSignIn,
  ): Promise<StepAnswer> {
    const read = await this.#publisher.read({ bot: pending.bot }, origin);
    if (read.kind !== "done") return outcomeOf(read);
    const live = read.value;
    if (
      pending.staged !== null &&
      live.pictureId === pending.staged.pictureId
    ) {
      return "done";
    }
    if (
      pending.restored &&
      (pending.revision === null || pending.revision.value !== live.updatedAt)
    ) {
      return "drop";
    }
    pending.restored = false;
    pending.unsure = false;
    if (
      pending.staged !== null &&
      pending.staged.expectedUpdatedAt !== live.updatedAt
    ) {
      pending.staged = null;
      pending.revision = null;
    }
    return "next";
  }
}

/** Keeps the picture across a reload while its version is known. */
function keep(pending: PendingAvatar): void {
  if (pending.revision === null) {
    forgetBotPicture(pending.drawn.identity, pending.bot);
    return;
  }
  keepBotPicture(pending.drawn.identity, {
    bot: pending.bot,
    look: pending.look,
    revision: pending.revision.value,
    staged: pending.staged,
  });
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

/** The picture and the audience share the settings revision. */
function refreshAudience(
  queryClient: QueryClient,
  scope: BotConnectorReadScope,
  bot: ConnectorBotKey,
): void {
  void refreshBotConnectorReads(queryClient, {
    queryKey: botConnectorQueryKeys.audience(scope, bot),
  });
}

/**
 * Resumes the pictures kept for `scope`'s sign-in from an earlier run, once
 * per session, and forgets its pictures once that sign-in ends.
 */
export function restoreBotAvatars(
  publisher: BotAvatarPublisher,
  queryClient: QueryClient,
  scope: {
    readonly client: BotConnectorSettingsClient;
    readonly signIn: BotConnectorSignIn | null;
  },
): void {
  syncOf(publisher).restore({
    client: scope.client,
    drawn: scope.signIn,
    committed: (bot) => refreshAudience(queryClient, scope, bot),
  });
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
    // The audience read carries the settings version the look is saved
    // against; without it, the picture is kept only once it is staged.
    const audience = queryClient.getQueryData<ConnectorBotAudienceResponse>(
      botConnectorQueryKeys.audience(viewer, bot),
    );
    syncOf(publisher).publish({
      client: viewer.client,
      drawn: viewer.signIn,
      bot,
      look,
      revision: audience === undefined ? null : { value: audience.updatedAt },
      committed: () => refreshAudience(queryClient, viewer, bot),
    });
  };
}
