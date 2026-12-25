import { useLayoutEffect, useRef, useState } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryFilters,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import { toast } from "sonner";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  TelegramChannelResponse,
  TelegramClaimAnswer,
  TelegramState,
} from "@traycer/protocol/environment/connector-telegram";
import type {
  BotConnectorSettingsFailure,
  BotConnectorSettingsRequest,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  BotConnectorSettingsError,
  botConnectorReadsOf,
  isBotConnectorOutage,
  refreshBotConnectorReads,
  retryBotConnectorRead,
  sendBotConnectorCall,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  liveSignIn,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useReadOnReturn } from "@/hooks/bot-connectors/use-read-on-return";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
  isBotConnectorRead,
  type BotConnectorReadScope,
} from "@/lib/query-keys";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";

const WAITING_POLL_MS = 3_000;

function otherBotReads(
  scope: BotConnectorReadScope,
  bot: ConnectorBotKey,
): QueryFilters {
  return {
    predicate: (query) =>
      isBotConnectorRead(query.queryKey, scope, bot) &&
      query.queryKey[1] !== "telegram",
  };
}

function botTelegramQueryOptions(args: {
  readonly viewer: BotConnectorViewer;
  readonly bot: ConnectorBotKey;
  readonly offered: boolean;
  readonly writing: boolean;
}) {
  const { viewer, bot, offered, writing } = args;
  return queryOptions<TelegramChannelResponse>({
    queryKey: botConnectorQueryKeys.telegram(viewer, bot),
    meta: signInReadMeta(viewer.userId, null),
    queryFn: async ({ client, queryKey }) => {
      const { telegram } = await sendBotConnectorRead(viewer, {
        op: "telegram.get",
        bot,
      });
      const before = client.getQueryData<TelegramChannelResponse>(queryKey);
      // Someone pressed Create in Telegram, or another person removed it here.
      if (
        before !== undefined &&
        (before.state.kind === "connected") !==
          (telegram.state.kind === "connected")
      )
        void refreshBotConnectorReads(client, otherBotReads(viewer, bot));
      return telegram;
    },
    enabled: viewer.ready && offered,
    retry: retryBotConnectorRead,
    // The server asks Telegram whether the bot still exists and may read its
    // groups, so every look at the row asks again.
    staleTime: 0,
    refetchInterval: (query) =>
      !writing && query.state.data?.state.kind === "waiting"
        ? WAITING_POLL_MS
        : false,
    // The person is in Telegram meanwhile, or on their phone.
    refetchIntervalInBackground: true,
  });
}

/** `GET /api/connector-bindings/channels/telegram`. */
function useBotTelegramQuery(
  bot: ConnectorBotKey,
  offered: boolean,
  writing: boolean,
): UseQueryResult<TelegramChannelResponse> {
  const viewer = useBotConnectorViewer();
  const query = useQuery(
    botTelegramQueryOptions({ viewer, bot, offered, writing }),
  );
  useReadOnReturn(query.refetch, viewer.ready && offered && !writing);
  return query;
}

interface PressedTelegramWrite {
  readonly queryClient: QueryClient;
  readonly client: BotConnectorSettingsClient;
  readonly drawn: BotConnectorSignIn;
  readonly bot: ConnectorBotKey;
}

function capturePress(
  viewer: BotConnectorViewer,
  queryClient: QueryClient,
  bot: ConnectorBotKey,
): PressedTelegramWrite {
  if (viewer.signIn === null)
    throw new BotConnectorSettingsError({ kind: "unauthorized" });
  return { queryClient, client: viewer.client, drawn: viewer.signIn, bot };
}

function originOf(pressed: PressedTelegramWrite): BotConnectorSignIn {
  const origin = liveSignIn(pressed.client, pressed.drawn);
  if (origin === null)
    throw new BotConnectorSettingsError({ kind: "unauthorized" });
  return origin;
}

function scopeOf(pressed: PressedTelegramWrite): BotConnectorReadScope {
  return { client: pressed.client, signIn: pressed.drawn };
}

/** Telegram's own read, which asks for the bot's others when it moves them. */
function telegramReadOf(
  scope: BotConnectorReadScope,
  bot: ConnectorBotKey,
): QueryFilters {
  return { queryKey: botConnectorQueryKeys.telegram(scope, bot), exact: true };
}

interface TelegramClaimPress {
  readonly kind: "person" | "plain";
  readonly overLimit: boolean;
  /** Cancel was pressed before the code came. */
  readonly cancelled: () => boolean;
}

/**
 * `POST /api/connector-bindings/channels/telegram/claim`: one code, or null
 * for a claim cancelled meanwhile, whose setup is ended here.
 */
async function sendTelegramClaim(
  { kind, overLimit, cancelled }: TelegramClaimPress,
  pressed: PressedTelegramWrite,
): Promise<TelegramClaimAnswer | null> {
  try {
    const { code } = await sendBotConnectorCall(
      pressed.client,
      {
        op: "telegram.claim",
        write: { ...pressed.bot, kind, overLimit },
      },
      originOf(pressed),
    );
    if (!cancelled()) return code;
    await sendBotConnectorCall(
      pressed.client,
      {
        op: "telegram.cancel",
        write: { ...pressed.bot, setupId: code.setupId },
      },
      originOf(pressed),
    );
    return null;
  } finally {
    void refreshBotConnectorReads(
      pressed.queryClient,
      telegramReadOf(scopeOf(pressed), pressed.bot),
    );
  }
}

function useTelegramClaimMutation(
  bot: ConnectorBotKey,
): UseMutationResult<TelegramClaimAnswer | null, Error, TelegramClaimPress> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<
    TelegramClaimAnswer | null,
    Error,
    TelegramClaimPress,
    PressedTelegramWrite
  >(() => capturePress(viewer, queryClient, bot), {
    mutationKey: botConnectorMutationKeys.claimTelegram(viewer, bot),
    mutationFn: sendTelegramClaim,
  });
}

type TelegramWrite = Extract<
  BotConnectorSettingsRequest,
  {
    readonly op:
      | "telegram.cancel"
      | "telegram.finish"
      | "telegram.dismiss"
      | "telegram.remove"
      | "telegram.enable-groups"
      | "channels.update";
  }
>;

/**
 * Settles once the server has answered, whatever is read after that. Only a
 * bot that came to Telegram, left it or was switched moves its other reads.
 */
async function sendTelegramWrite(
  request: TelegramWrite,
  pressed: PressedTelegramWrite,
): Promise<void> {
  const { bot, queryClient } = pressed;
  const scope = scopeOf(pressed);
  const answer = await sendBotConnectorCall(
    pressed.client,
    request,
    originOf(pressed),
  );
  if (answer.op === "channels.update") {
    void refreshBotConnectorReads(queryClient, botConnectorReadsOf(scope, bot));
    return;
  }
  const { state } = answer;
  queryClient.setQueryData<TelegramChannelResponse>(
    botConnectorQueryKeys.telegram(scope, bot),
    (current) =>
      current && {
        canEdit: current.canEdit,
        state,
        notices: answer.op === "telegram.enable-groups" ? answer.notices : [],
      },
  );
  const wasConnected =
    answer.op === "telegram.remove" || answer.op === "telegram.enable-groups";
  void refreshBotConnectorReads(
    queryClient,
    wasConnected === (state.kind === "connected")
      ? telegramReadOf(scope, bot)
      : botConnectorReadsOf(scope, bot),
  );
}

function useTelegramWriteMutation(
  bot: ConnectorBotKey,
): UseMutationResult<void, Error, TelegramWrite> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<
    void,
    Error,
    TelegramWrite,
    PressedTelegramWrite
  >(() => capturePress(viewer, queryClient, bot), {
    mutationKey: botConnectorMutationKeys.writeTelegram(viewer, bot),
    mutationFn: sendTelegramWrite,
  });
}

/** A code this window holds, shown as a QR code or opened in Telegram. */
export interface TelegramCode {
  readonly url: string;
  readonly setupId: string;
  /** Server instants: the code's own end, and the last one of the setup. */
  readonly endsAt: number;
  readonly setupEndsAt: number;
  /** This computer's clock, to tell a read from before the claim. */
  readonly claimedAt: number;
}

/** What a press in this window shows until the server's own state does. */
type TelegramStep =
  | { readonly kind: "claiming" }
  | { readonly kind: "code"; readonly code: TelegramCode }
  | { readonly kind: "no_app" }
  | { readonly kind: "no_code" }
  | { readonly kind: "limit"; readonly count: number };

/** How the bot stands in Telegram, as its row draws it. */
export type TelegramStanding =
  | Exclude<TelegramState, { readonly kind: "waiting" }>
  | { readonly kind: "waiting" }
  | { readonly kind: "no_app" }
  | { readonly kind: "no_code" }
  | { readonly kind: "limit"; readonly count: number };

/** One before it is connected, once someone has started to add it. */
export type TelegramSetupStanding = Exclude<
  TelegramStanding,
  { readonly kind: "none" | "connected" }
>;

function standingOf(
  state: TelegramState,
  step: TelegramStep | null,
): TelegramStanding {
  if (state.kind === "connected" || step === null) return state;
  switch (step.kind) {
    case "claiming":
    case "code":
      return { kind: "waiting" };
    case "no_app":
    case "no_code":
    case "limit":
      return step;
  }
}

/** The code still belongs to the setup the server waits for. */
function codeStands(
  code: TelegramCode,
  read: UseQueryResult<TelegramChannelResponse>,
): boolean {
  if (read.dataUpdatedAt <= code.claimedAt) return true;
  const state = read.data?.state;
  return state?.kind === "waiting" && state.setupId === code.setupId;
}

/** The step, unless it is a code the server no longer waits for. */
function standingStep(
  step: TelegramStep | null,
  read: UseQueryResult<TelegramChannelResponse>,
): TelegramStep | null {
  return step?.kind === "code" && !codeStands(step.code, read) ? null : step;
}

function failureOf(error: unknown): BotConnectorSettingsFailure {
  return error instanceof BotConnectorSettingsError
    ? error.failure
    : { kind: "unavailable" };
}

/** What a claim that made no code leaves on the row. */
function stepAfter(failure: BotConnectorSettingsFailure): TelegramStep | null {
  if (failure.kind === "telegram_limit")
    return { kind: "limit", count: failure.count };
  // It was connected meanwhile, which the read that follows shows.
  if (failure.kind === "telegram_connected") return null;
  return { kind: "no_code" };
}

/** What Dismiss sends; null where this window's own step is all there is. */
function dismissalOf(
  bot: ConnectorBotKey,
  state: TelegramState,
  step: TelegramStep | null,
): TelegramWrite | null {
  // A code that couldn't be made goes together with what it was to replace.
  const failed = step?.kind === "no_code" || step?.kind === "limit";
  if (step !== null && !failed) return null;
  const op = "telegram.dismiss";
  if (state.kind === "gone")
    return { op, write: { ...bot, installKey: state.installKey } };
  if (state.kind === "ran_out" || (state.kind === "unfinished" && !failed))
    return { op, write: { ...bot, setupId: state.setupId } };
  return null;
}

/** The first read when it failed, and its Retry, which keeps its place. */
function useUnreadTelegram(
  read: UseQueryResult<TelegramChannelResponse>,
  offered: boolean,
): BotTelegram["unread"] {
  const [retrying, setRetrying] = useState(false);
  const failed = read.isError && isBotConnectorOutage(read.error);
  if (!offered || read.data !== undefined || !(retrying || failed)) return null;
  return {
    fetching: retrying,
    retry: () => {
      setRetrying(true);
      void read.refetch().finally(() => setRetrying(false));
    },
  };
}

interface ClaimPress {
  cancelled: boolean;
  /** Settles once the claim, and the cancel it ends with, are over. */
  done: Promise<unknown> | null;
}

export interface BotTelegram {
  /** Null until the first read answers, and where Telegram isn't offered. */
  readonly standing: TelegramStanding | null;
  /** The first read failed; null while it hasn't, and for a refusal. */
  readonly unread: {
    readonly fetching: boolean;
    readonly retry: () => void;
  } | null;
  readonly notices: TelegramChannelResponse["notices"];
  readonly canEdit: boolean;
  /** The code this window holds for the setup that waits. */
  readonly code: TelegramCode | null;
  /** A write is out: no other is taken until it answers, but Remove waits. */
  readonly busy: boolean;
  readonly finishing: boolean;
  /** Asks for a code, unless this window holds one that still works. */
  readonly openCode: () => Promise<TelegramCode | null>;
  /** The same past the number of bots Telegram lets a person make. */
  readonly tryAnyway: () => Promise<TelegramCode | null>;
  /** A new code in place of the one on screen, which keeps working. */
  readonly renewCode: () => void;
  /** A link that records nobody, to hand to someone. */
  readonly plainLink: () => Promise<string>;
  /** Telegram isn't on this phone. */
  readonly needApp: () => void;
  readonly cancel: () => void;
  readonly finish: () => void;
  readonly dismiss: () => void;
  readonly setEnabled: (enabled: boolean) => void;
  readonly enableGroups: () => void;
  readonly remove: () => void;
}

/**
 * A bot's own Telegram bot: what the server says of it, the code this window
 * holds, and the presses, each of which shows at once.
 */
export function useBotTelegram(args: {
  readonly bot: ConnectorBotKey;
  readonly offered: boolean;
  readonly canEdit: boolean;
}): BotTelegram {
  const { bot, offered } = args;
  const viewer = useBotConnectorViewer();
  // Another bot or viewer starts clean.
  const stamp = hashAppQueryKey(botConnectorQueryKeys.telegram(viewer, bot));
  const queryClient = useQueryClient();
  const slot = useWriteSlot<"finish" | "other">();
  const read = useBotTelegramQuery(bot, offered, slot.holder !== null);
  const claims = useTelegramClaimMutation(bot);
  const writes = useTelegramWriteMutation(bot);
  const [held, setHeld] = useState<{
    readonly stamp: string;
    readonly step: TelegramStep;
  } | null>(null);
  const claiming = useRef<ClaimPress | null>(null);
  /** Settles once the write that is out has answered. */
  const out = useRef<Promise<void> | null>(null);
  const unread = useUnreadTelegram(read, offered);

  const answer = offered ? read.data : undefined;
  const canEdit = args.canEdit && answer?.canEdit === true;
  /** The bot and viewer who may be written for right now, if any. */
  const writable = useRef<string | null>(null);
  useLayoutEffect(() => {
    writable.current = canEdit ? stamp : null;
    return () => {
      writable.current = null;
    };
  }, [canEdit, stamp]);
  const mayWrite = (): boolean => writable.current === stamp;
  const step = standingStep(held?.stamp === stamp ? held.step : null, read);
  const standing = answer === undefined ? null : standingOf(answer.state, step);
  const code =
    step?.kind === "code" && standing?.kind === "waiting" ? step.code : null;

  const hold = (next: TelegramStep | null): void =>
    setHeld(next === null ? null : { stamp, step: next });

  /** `hold` for an answer, which may come after another bot took the place. */
  const settle = (next: TelegramStep | null): void =>
    setHeld((now) =>
      now?.stamp === stamp ? next && { stamp, step: next } : now,
    );

  const takeCode = async (
    press: ClaimPress,
    overLimit: boolean,
  ): Promise<TelegramCode | null> => {
    // A cancelled claim still ends its setup, which this one could join.
    await press.done;
    if (press.cancelled || !mayWrite()) return null;
    const claimed = claims.mutateAsync({
      kind: "person",
      overLimit,
      cancelled: () => press.cancelled,
    });
    press.done = claimed.catch(() => null);
    const made = await claimed;
    // The setup waits, but nothing opens by itself once the editor closed or
    // shows another bot or account.
    if (made === null || !mayWrite()) return null;
    const next: TelegramCode = {
      url: made.url,
      setupId: made.setupId,
      endsAt: made.codeEndsAt,
      setupEndsAt: made.setupEndsAt,
      claimedAt: Date.now(),
    };
    settle({ kind: "code", code: next });
    return next;
  };

  const claim = async (
    overLimit: boolean,
    /** Shown until the code is here; null keeps the code on screen. */
    meanwhile: TelegramStep | null,
  ): Promise<TelegramCode | null> => {
    const before = claiming.current;
    if (!mayWrite() || before?.cancelled === false) return null;
    const press: ClaimPress = {
      cancelled: false,
      done: before?.done ?? null,
    };
    claiming.current = press;
    if (meanwhile !== null) hold(meanwhile);
    return takeCode(press, overLimit)
      .catch((error: unknown) => {
        // A code that couldn't be renewed is good until it ends.
        if (!press.cancelled && meanwhile !== null)
          settle(stepAfter(failureOf(error)));
        return null;
      })
      .finally(() => {
        if (claiming.current === press) claiming.current = null;
        if (!mayWrite()) settle(null);
      });
  };

  /** Shows `next` before the server answers, and what was there if it fails. */
  const act = (
    kind: "finish" | "other",
    next: TelegramChannelResponse,
    failed: string,
    request: TelegramWrite,
  ): void => {
    // Remove was confirmed, and may have waited until the editor had closed.
    if (request.op !== "telegram.remove" && !mayWrite()) return;
    const release = slot.take(kind);
    if (release === null) return;
    const queryKey = botConnectorQueryKeys.telegram(viewer, bot);
    const before = queryClient.getQueryState<TelegramChannelResponse>(queryKey);
    settle(null);
    void queryClient.cancelQueries({ queryKey, exact: true });
    queryClient.setQueryData<TelegramChannelResponse>(queryKey, next);
    out.current = writes
      .mutateAsync(request)
      .catch((error: unknown) => {
        // As old as it was, so that the code it stood for still counts.
        queryClient.setQueryData<TelegramChannelResponse>(
          queryKey,
          before?.data,
          { updatedAt: before?.dataUpdatedAt },
        );
        setHeld((now) => now ?? held);
        // Nothing to try again: another Telegram bot is there now.
        if (
          request.op !== "telegram.remove" ||
          failureOf(error).kind !== "stale"
        )
          toast.error(failed);
        // The write may have landed all the same.
        void refreshBotConnectorReads(queryClient, telegramReadOf(viewer, bot));
      })
      .finally(() => {
        out.current = null;
        release();
      });
  };

  const toNone = (request: TelegramWrite, failed: string): void =>
    act(
      "other",
      { canEdit, state: { kind: "none" }, notices: [] },
      failed,
      request,
    );

  return {
    standing,
    notices: answer?.notices ?? [],
    canEdit,
    unread,
    code,
    busy: slot.holder !== null,
    finishing: slot.holder === "finish",
    openCode: () =>
      code !== null && code.endsAt > Date.now()
        ? Promise.resolve(code)
        : claim(false, { kind: "claiming" }),
    tryAnyway: () => claim(true, { kind: "claiming" }),
    renewCode: () => {
      void claim(false, null);
    },
    plainLink: async () => {
      const made = await claims.mutateAsync({
        kind: "plain",
        overLimit: false,
        cancelled: () => false,
      });
      if (made === null)
        throw new BotConnectorSettingsError({ kind: "unavailable" });
      return made.url;
    },
    needApp: () => hold({ kind: "no_app" }),
    cancel: () => {
      if (claiming.current !== null) claiming.current.cancelled = true;
      const state = answer?.state;
      const setupId =
        code?.setupId ?? (state?.kind === "waiting" ? state.setupId : null);
      if (setupId === null) hold(null);
      else
        toNone(
          { op: "telegram.cancel", write: { ...bot, setupId } },
          "Couldn’t cancel. Try again.",
        );
    },
    finish: () => {
      if (answer?.state.kind !== "unfinished") return;
      const { setupId } = answer.state;
      act("finish", answer, "Couldn’t connect. Try again.", {
        op: "telegram.finish",
        write: { ...bot, setupId },
      });
    },
    dismiss: () => {
      if (answer === undefined) return;
      const request = dismissalOf(bot, answer.state, step);
      if (request === null) hold(null);
      else toNone(request, "Couldn’t dismiss. Try again.");
    },
    setEnabled: (enabled) => {
      if (answer?.state.kind !== "connected") return;
      const { installKey } = answer.state;
      act(
        "other",
        { ...answer, state: { ...answer.state, enabled } },
        `Couldn’t turn Telegram ${enabled ? "on" : "off"}. Try again.`,
        {
          op: "channels.update",
          write: { ...bot, provider: "telegram", installKey, enabled },
        },
      );
    },
    enableGroups: () => {
      if (answer?.state.kind !== "connected") return;
      const { installKey } = answer.state;
      act(
        "other",
        {
          ...answer,
          notices: answer.notices.filter(
            (notice) => notice.kind !== "cannot_read_groups",
          ),
        },
        "Couldn’t turn it on. Try again.",
        { op: "telegram.enable-groups", write: { ...bot, installKey } },
      );
    },
    remove: () => {
      if (!mayWrite() || answer?.state.kind !== "connected") return;
      // The one on screen, also when another has come once this is sent.
      const { connectionId } = answer.state;
      const send = (): void =>
        toNone(
          { op: "telegram.remove", write: { ...bot, connectionId } },
          "Couldn’t remove Telegram. Try again.",
        );
      if (out.current === null) send();
      else void out.current.then(send);
    },
  };
}
