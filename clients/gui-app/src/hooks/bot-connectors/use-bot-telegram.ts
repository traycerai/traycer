import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryFilters,
  type QueryKey,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import { toast } from "sonner";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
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
import { sendRecordedPicture } from "@/hooks/bot-connectors/bot-picture-upload";
import {
  liveSignIn,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useReadOnReturn } from "@/hooks/bot-connectors/use-read-on-return";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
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
const UNSETTLED_POLL_MS = 15_000;
const MINUTE_MS = 60_000;
const CODE_LIFE_MS = 10 * MINUTE_MS;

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

/**
 * How soon to read again: something in Telegram can still change what the row
 * shows. While the window is hidden only a code that is out is followed; the
 * person's return reads the rest.
 */
function askAgainIn(
  answer: TelegramChannelResponse | undefined,
): number | false {
  if (answer === undefined) return false;
  const { state, notices } = answer;
  if (state.kind === "waiting") return WAITING_POLL_MS;
  const unsettled =
    state.kind === "ran_out" ||
    state.kind === "unfinished" ||
    notices.length > 0;
  return unsettled && !document.hidden ? UNSETTLED_POLL_MS : false;
}

export function botTelegramQueryOptions(args: {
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
      writing ? false : askAgainIn(query.state.data),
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

const COULD_NOT_CANCEL = "Couldn’t cancel. Try again.";

/** Cancel was pressed before the code came, and the setup it made still waits. */
class LateCancelError extends Error {
  constructor(
    readonly made: TelegramClaimAnswer,
    cause: unknown,
  ) {
    super("The claimed Telegram setup couldn't be cancelled.", { cause });
  }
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
    ).catch((error: unknown) => {
      throw new LateCancelError(code, error);
    });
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

/**
 * A cancelled claim still ends its setup, which one started meanwhile could
 * join, so every view of the bot knows of it until that is over.
 */
function useEndingTelegramClaim(bot: ConnectorBotKey): {
  readonly ending: boolean;
  readonly end: (made: Promise<unknown>) => void;
} {
  const viewer = useBotConnectorViewer();
  const mutationKey = botConnectorMutationKeys.endTelegramClaim(viewer, bot);
  const { mutate } = useMutation({
    mutationKey,
    mutationFn: (made: Promise<unknown>) => made.catch(() => null),
    networkMode: "always",
  });
  return { ending: useIsMutatingOf({ mutationKey }) > 0, end: mutate };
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

interface TelegramWriteCall {
  readonly request: TelegramWrite;
  /** A function, so that the mutation cache holds no sign-in. */
  readonly pressed: () => PressedTelegramWrite;
  /** Remove waits behind this write, and reads Telegram again itself. */
  readonly skipTelegramRefresh: () => boolean;
}

/**
 * Settles once the server has answered, whatever is read after that. Only a
 * bot that came to Telegram, left it or was switched moves its other reads.
 */
async function sendTelegramWrite(
  { request, skipTelegramRefresh }: TelegramWriteCall,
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
    void refreshBotConnectorReads(
      queryClient,
      skipTelegramRefresh()
        ? otherBotReads(scope, bot)
        : botConnectorReadsOf(scope, bot),
    );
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
  const sameConnection = wasConnected === (state.kind === "connected");
  if (skipTelegramRefresh()) {
    if (!sameConnection)
      void refreshBotConnectorReads(queryClient, otherBotReads(scope, bot));
    return;
  }
  void refreshBotConnectorReads(
    queryClient,
    sameConnection
      ? telegramReadOf(scope, bot)
      : botConnectorReadsOf(scope, bot),
  );
}

function useTelegramWriteMutation(
  bot: ConnectorBotKey,
): UseMutationResult<void, Error, TelegramWriteCall> {
  const viewer = useBotConnectorViewer();
  return usePressCapturedMutation<
    void,
    Error,
    TelegramWriteCall,
    PressedTelegramWrite
  >((call) => call.pressed(), {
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

function heldCodeOf(made: TelegramClaimAnswer): TelegramCode {
  return {
    url: made.url,
    setupId: made.setupId,
    endsAt: made.codeEndsAt,
    setupEndsAt: made.setupEndsAt,
    claimedAt: Date.now(),
  };
}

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

/**
 * When this window gives a code up: after the ten minutes Telegram gives it,
 * counted on this computer's clock, which may not agree with the server's.
 */
function codeExpiresAt({ claimedAt }: TelegramCode): number {
  return claimedAt + CODE_LIFE_MS;
}

/** The code still belongs to the setup the server waits for. */
function codeStands(
  code: TelegramCode,
  read: UseQueryResult<TelegramChannelResponse>,
): boolean {
  if (Date.now() >= codeExpiresAt(code)) return false;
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

/** Whether a read made since this hook mounted has answered for `stamp`. */
function useFetchedAfterMount(args: {
  readonly queryClient: QueryClient;
  readonly queryKey: QueryKey;
  readonly stamp: string;
  readonly offered: boolean;
  readonly read: UseQueryResult<TelegramChannelResponse>;
}): boolean {
  const { queryClient, queryKey, stamp, offered, read } = args;
  const updates =
    queryClient.getQueryState<TelegramChannelResponse>(queryKey)
      ?.dataUpdateCount ?? 0;
  const [mounted, setMounted] = useState(() => ({ stamp, updates }));
  if (mounted.stamp !== stamp) setMounted({ stamp, updates });
  return (
    offered &&
    (read.isFetchedAfterMount || read.dataUpdatedAt > 0) &&
    mounted.stamp === stamp &&
    updates > mounted.updates
  );
}

function removalRead(
  read: UseQueryResult<TelegramChannelResponse>,
): BotTelegram["removalRead"] {
  if (read.isFetching || read.isPending) return "reading";
  return read.isError ? "failed" : "ready";
}

/** A claim still out, with nothing on screen for it, keeps the presses off. */
function isTelegramBusy(
  holder: string | null,
  claimsOut: number,
  idle: boolean,
): boolean {
  return holder !== null || (claimsOut > 0 && idle);
}

/** The unanswered read when it failed, and its Retry, which keeps its place. */
function useUnreadTelegram(
  read: UseQueryResult<TelegramChannelResponse>,
  offered: boolean,
  answered: boolean,
): BotTelegram["unread"] {
  const [retrying, setRetrying] = useState(false);
  const failed = read.isError && isBotConnectorOutage(read.error);
  if (!offered || answered || !(retrying || failed)) return null;
  return {
    fetching: retrying,
    retry: () => {
      setRetrying(true);
      void read.refetch().finally(() => setRetrying(false));
    },
  };
}

function notifyWriteFailure(
  request: TelegramWrite,
  error: unknown,
  failed: string,
): void {
  // Nothing to try again: another Telegram bot is there now.
  if (request.op === "telegram.remove" && failureOf(error).kind === "stale")
    toast.info("Another Telegram bot is connected now.");
  else toast.error(failed);
}

interface ClaimPress {
  /** The bot and viewer it was pressed for. */
  readonly stamp: string;
  cancelled: boolean;
  /** Shown until the code is here; null keeps the code on screen. */
  meanwhile: TelegramStep | null;
  /** What it makes, for a press that takes a renewal over. */
  code: Promise<TelegramCode | null> | null;
  /** Settles once the claim, and the cancel it ends with, are over. */
  done: Promise<unknown> | null;
}

/** Cancel was pressed while a link to copy was being made. */
export class TelegramLinkCancelledError extends Error {
  constructor() {
    super("The Telegram setup was cancelled while its link was made.");
  }
}

interface LinkPress {
  readonly stamp: string;
  cancelled: boolean;
}

/** A link to copy that is being made, for every press until it is here. */
interface PendingLink extends LinkPress {
  readonly link: Promise<string>;
}

export interface BotTelegram {
  /** Null until the first read answers, and where Telegram isn't offered. */
  readonly standing: TelegramStanding | null;
  /** Nothing is known yet, and the first answer is on its way. */
  readonly reading: boolean;
  /** Includes a fresh check of a previously connected bot. */
  readonly removalRead: "reading" | "failed" | "ready";
  /** A read made since this hook mounted has answered. */
  readonly isFetchedAfterMount: boolean;
  /**
   * The read failed and there is nothing to show; null while it hasn't, and for
   * a refusal.
   */
  readonly unread: {
    readonly fetching: boolean;
    readonly retry: () => void;
  } | null;
  /** The same until a read made since this hook mounted has answered. */
  readonly unreadSinceMount: BotTelegram["unread"];
  readonly notices: TelegramChannelResponse["notices"];
  readonly canEdit: boolean;
  /** The code this window holds for the setup that waits. */
  readonly code: TelegramCode | null;
  /** One was asked for here and hasn't come yet. */
  readonly claiming: boolean;
  /** A write is out: no other is taken until it answers, but Remove waits. */
  readonly busy: boolean;
  readonly finishing: boolean;
  /** Remove was confirmed while another write is still out. */
  readonly removing: boolean;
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
  /** `dismiss`, running `onDone` once the setup is dismissed. */
  readonly dismissWith: (onDone: () => void) => void;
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
  /** The look a list of bots carried, for a bot whose task isn't open. */
  readonly listedLook: ChatAppearance | null | undefined;
}): BotTelegram {
  const { bot, offered, listedLook } = args;
  const viewer = useBotConnectorViewer();
  const queryKey = botConnectorQueryKeys.telegram(viewer, bot);
  // Another bot or viewer starts clean.
  const stamp = hashAppQueryKey(queryKey);
  const queryClient = useQueryClient();
  const slot = useWriteSlot<"finish" | "other">();
  const read = useBotTelegramQuery(bot, offered, slot.holder !== null);
  const isFetchedAfterMount = useFetchedAfterMount({
    queryClient,
    queryKey,
    stamp,
    offered,
    read,
  });
  const claims = useTelegramClaimMutation(bot);
  const { ending, end } = useEndingTelegramClaim(bot);
  const writes = useTelegramWriteMutation(bot);
  const [held, setHeld] = useState<{
    readonly stamp: string;
    readonly step: TelegramStep;
  } | null>(null);
  const [claimsOut, setClaimsOut] = useState(0);
  const claiming = useRef<ClaimPress | null>(null);
  const copying = useRef<PendingLink | null>(null);
  /** Settles once the write that is out has answered. */
  const out = useRef<Promise<void> | null>(null);
  const queuedRemove = useRef<{
    readonly stamp: string;
    readonly run: () => void;
  } | null>(null);
  const [removingQueued, setRemovingQueued] = useState<string | null>(null);
  const unread = useUnreadTelegram(read, offered, read.data !== undefined);
  const unreadSinceMount = useUnreadTelegram(
    read,
    offered,
    isFetchedAfterMount,
  );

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
  const waitsFor = standing?.kind === "waiting" ? step : null;
  const code = waitsFor?.kind === "code" ? waitsFor.code : null;

  useEffect(() => {
    if (code === null) return;
    const delay = Math.max(0, codeExpiresAt(code) - Date.now());
    const timer = window.setTimeout(() => {
      setHeld((now) =>
        now?.stamp === stamp &&
        now.step.kind === "code" &&
        now.step.code === code
          ? null
          : now,
      );
    }, delay);
    return () => window.clearTimeout(timer);
  }, [code, stamp]);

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
    const wanted = (): boolean => !press.cancelled && mayWrite();
    // The Telegram bot is made with the picture the server holds by then.
    if (press.meanwhile !== null)
      await sendRecordedPicture({ viewer, bot, wanted, listedLook });
    if (!wanted()) return null;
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
    const next = heldCodeOf(made);
    settle({ kind: "code", code: next });
    return next;
  };

  const takeLink = async (press: LinkPress): Promise<string> => {
    try {
      const made = await claims.mutateAsync({
        kind: "plain",
        overLimit: false,
        cancelled: () => press.cancelled,
      });
      if (made === null) throw new TelegramLinkCancelledError();
      return made.url;
    } catch (error) {
      if (!press.cancelled) throw error;
      if (error instanceof LateCancelError) toast.error(COULD_NOT_CANCEL);
      throw new TelegramLinkCancelledError();
    } finally {
      if (copying.current === press) copying.current = null;
    }
  };

  const claim = async (
    overLimit: boolean,
    meanwhile: ClaimPress["meanwhile"],
  ): Promise<TelegramCode | null> => {
    const before = claiming.current?.stamp === stamp ? claiming.current : null;
    if (!mayWrite()) return null;
    if (before?.cancelled === false) {
      // A code can end while its renewal is still out: that one is for the
      // press that asks for a new code then.
      if (meanwhile === null || before.meanwhile !== null) return null;
      before.meanwhile = meanwhile;
      setClaimsOut((count) => count + 1);
      hold(meanwhile);
      return before.code;
    }
    const press: ClaimPress = {
      stamp,
      cancelled: false,
      meanwhile,
      code: null,
      done: before?.done ?? null,
    };
    claiming.current = press;
    // A renewal holds no press off: New code may take it over.
    if (meanwhile !== null) {
      setClaimsOut((count) => count + 1);
      hold(meanwhile);
    }
    press.code = takeCode(press, overLimit)
      .catch((error: unknown) => {
        if (error instanceof LateCancelError) {
          toast.error(COULD_NOT_CANCEL);
          // Its code goes back up, so that Cancel can be pressed again.
          const code = heldCodeOf(error.made);
          setHeld((now) =>
            now === null ||
            (now.stamp === stamp && now.step.kind === "claiming")
              ? { stamp, step: { kind: "code", code } }
              : now,
          );
          return null;
        }
        // A code that couldn't be renewed is good until it ends.
        if (!press.cancelled && press.meanwhile !== null)
          settle(stepAfter(failureOf(error)));
        return null;
      })
      .finally(() => {
        if (press.meanwhile !== null) setClaimsOut((count) => count - 1);
        if (claiming.current === press) claiming.current = null;
        if (!mayWrite()) settle(null);
      });
    return press.code;
  };

  /** Shows `next` before the server answers, and what was there if it fails. */
  const act = (args: {
    readonly kind: "finish" | "other";
    readonly next: TelegramChannelResponse;
    readonly failed: string;
    readonly request: TelegramWrite;
    readonly captured: PressedTelegramWrite | null;
    readonly onDone: (() => void) | null;
  }): void => {
    const { kind, next, failed, request, captured, onDone } = args;
    // Remove was confirmed, and may have waited until the editor had closed.
    if (request.op !== "telegram.remove" && !mayWrite()) return;
    const pressed =
      captured ??
      (viewer.signIn === null ? null : capturePress(viewer, queryClient, bot));
    if (pressed === null) return;
    const release = slot.take(kind);
    if (release === null) return;
    const scope = scopeOf(pressed);
    const pressedKey = botConnectorQueryKeys.telegram(scope, pressed.bot);
    const before =
      pressed.queryClient.getQueryState<TelegramChannelResponse>(pressedKey);
    settle(null);
    void pressed.queryClient.cancelQueries({
      queryKey: pressedKey,
      exact: true,
    });
    pressed.queryClient.setQueryData<TelegramChannelResponse>(pressedKey, next);
    out.current = writes
      .mutateAsync({
        request,
        pressed: () => pressed,
        skipTelegramRefresh: () => queuedRemove.current !== null,
      })
      .then(() => {
        onDone?.();
      })
      .catch((error: unknown) => {
        // As old as it was, so that the code it stood for still counts.
        pressed.queryClient.setQueryData<TelegramChannelResponse>(
          pressedKey,
          before?.data,
          { updatedAt: before?.dataUpdatedAt },
        );
        // Its claim is cancelled, so nothing would end a step that waits.
        const kept =
          held?.stamp === stamp && held.step.kind !== "claiming" ? held : null;
        setHeld((now) => now ?? kept);
        notifyWriteFailure(request, error, failed);
        // The write may have landed all the same, unless Remove runs next.
        if (queuedRemove.current === null)
          void refreshBotConnectorReads(
            pressed.queryClient,
            telegramReadOf(scope, pressed.bot),
          );
      })
      .finally(() => {
        const queued = queuedRemove.current;
        queuedRemove.current = null;
        out.current = null;
        release();
        if (queued !== null) {
          setRemovingQueued((now) => (now === queued.stamp ? null : now));
          queued.run();
        }
      });
  };

  const toNone = (
    request: TelegramWrite,
    failed: string,
    captured: PressedTelegramWrite | null,
    onDone: (() => void) | null,
  ): void =>
    act({
      kind: "other",
      next: { canEdit, state: { kind: "none" }, notices: [] },
      failed,
      request,
      captured,
      onDone,
    });

  /** Lets a code still being made end its setup. */
  const endCode = (): void => {
    const press = claiming.current;
    if (press?.stamp !== stamp || press.cancelled) return;
    press.cancelled = true;
    if (press.code !== null) end(press.code);
  };

  const dismissSetup = (onDone: (() => void) | null): void => {
    endCode();
    if (answer === undefined) return;
    const request = dismissalOf(bot, answer.state, step);
    if (request === null) {
      hold(null);
      onDone?.();
    } else toNone(request, "Couldn’t dismiss. Try again.", null, onDone);
  };

  return {
    standing,
    reading: answer === undefined && !read.isError,
    removalRead: removalRead(read),
    isFetchedAfterMount,
    notices: answer?.notices ?? [],
    canEdit,
    unread,
    unreadSinceMount,
    code,
    claiming: waitsFor?.kind === "claiming",
    busy: ending || isTelegramBusy(slot.holder, claimsOut, step === null),
    finishing: slot.holder === "finish",
    removing: removingQueued === stamp,
    openCode: () =>
      code !== null && Date.now() < codeExpiresAt(code)
        ? Promise.resolve(code)
        : claim(false, { kind: "claiming" }),
    tryAnyway: () => claim(true, { kind: "claiming" }),
    renewCode: () => {
      void claim(false, null);
    },
    plainLink: () => {
      const pending = copying.current;
      if (pending?.stamp === stamp && !pending.cancelled) return pending.link;
      const press = { stamp, cancelled: false };
      const link = takeLink(press);
      copying.current = Object.assign(press, { link });
      return link;
    },
    needApp: () => hold({ kind: "no_app" }),
    cancel: () => {
      endCode();
      const copy = copying.current;
      if (copy?.stamp === stamp && !copy.cancelled) {
        copy.cancelled = true;
        end(copy.link);
      }
      const state = answer?.state;
      const setupId =
        code?.setupId ?? (state?.kind === "waiting" ? state.setupId : null);
      if (setupId === null) hold(null);
      else
        toNone(
          { op: "telegram.cancel", write: { ...bot, setupId } },
          COULD_NOT_CANCEL,
          null,
          null,
        );
    },
    finish: () => {
      if (answer?.state.kind !== "unfinished") return;
      const { setupId } = answer.state;
      act({
        kind: "finish",
        next: answer,
        failed: "Couldn’t connect. Try again.",
        request: { op: "telegram.finish", write: { ...bot, setupId } },
        captured: null,
        onDone: null,
      });
    },
    dismiss: () => dismissSetup(null),
    dismissWith: (onDone) => dismissSetup(onDone),
    setEnabled: (enabled) => {
      if (answer?.state.kind !== "connected") return;
      const { installKey } = answer.state;
      act({
        kind: "other",
        next: { ...answer, state: { ...answer.state, enabled } },
        failed: `Couldn’t turn Telegram ${enabled ? "on" : "off"}. Try again.`,
        request: {
          op: "channels.update",
          write: { ...bot, provider: "telegram", installKey, enabled },
        },
        captured: null,
        onDone: null,
      });
    },
    enableGroups: () => {
      if (answer?.state.kind !== "connected") return;
      const { installKey } = answer.state;
      act({
        kind: "other",
        next: {
          ...answer,
          notices: answer.notices.filter(
            (notice) => notice.kind !== "cannot_read_groups",
          ),
        },
        failed: "Couldn’t turn it on. Try again.",
        request: {
          op: "telegram.enable-groups",
          write: { ...bot, installKey },
        },
        captured: null,
        onDone: null,
      });
    },
    remove: () => {
      if (
        !mayWrite() ||
        answer?.state.kind !== "connected" ||
        viewer.signIn === null ||
        queuedRemove.current !== null
      )
        return;
      // The one on screen, also when another has come once this is sent.
      const { connectionId } = answer.state;
      const pressed = capturePress(viewer, queryClient, bot);
      const send = (): void =>
        toNone(
          { op: "telegram.remove", write: { ...pressed.bot, connectionId } },
          "Couldn’t remove Telegram. Try again.",
          pressed,
          null,
        );
      if (out.current === null) send();
      else {
        queuedRemove.current = { stamp, run: send };
        setRemovingQueued(stamp);
      }
    },
  };
}
