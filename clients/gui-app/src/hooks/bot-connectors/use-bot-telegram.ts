import { use, useEffect, useRef, useState } from "react";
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
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import {
  BotConnectorSettingsError,
  botConnectorReadsOf,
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
import { useBotChannelUpdateMutation } from "@/hooks/bot-connectors/use-bot-channel-update-mutation";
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
import { RunnerHostContext } from "@/providers/runner-host-context";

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
  const runner = use(RunnerHostContext);
  const query = useQuery(
    botTelegramQueryOptions({ viewer, bot, offered, writing }),
  );
  const { refetch } = query;
  const watched = viewer.ready && offered && !writing;
  useEffect(() => {
    if (!watched) return;
    const refresh = (): void => {
      void refetch({ cancelRefetch: false });
    };
    window.addEventListener("focus", refresh);
    const resumed = runner?.onSystemResumed((event) => {
      if (!event.screenLocked) refresh();
    });
    return () => {
      resumed?.dispose();
      window.removeEventListener("focus", refresh);
    };
  }, [watched, runner, refetch]);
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

function readsOf(pressed: PressedTelegramWrite): QueryFilters {
  return botConnectorReadsOf(
    { client: pressed.client, signIn: pressed.drawn },
    pressed.bot,
  );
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
    void refreshBotConnectorReads(pressed.queryClient, readsOf(pressed));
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

type TelegramStateRequest = Extract<
  BotConnectorSettingsRequest,
  {
    readonly op:
      | "telegram.cancel"
      | "telegram.finish"
      | "telegram.dismiss"
      | "telegram.remove"
      | "telegram.enable-groups";
  }
>;

/** The writes that answer with the bot's state, which is shown at once. */
async function sendTelegramState(
  request: TelegramStateRequest,
  pressed: PressedTelegramWrite,
): Promise<void> {
  try {
    const answer = await sendBotConnectorCall(
      pressed.client,
      request,
      originOf(pressed),
    );
    pressed.queryClient.setQueryData<TelegramChannelResponse>(
      botConnectorQueryKeys.telegram(
        { client: pressed.client, signIn: pressed.drawn },
        pressed.bot,
      ),
      (current) =>
        current && {
          canEdit: current.canEdit,
          state: answer.state,
          notices: answer.op === "telegram.enable-groups" ? answer.notices : [],
        },
    );
  } finally {
    void refreshBotConnectorReads(pressed.queryClient, readsOf(pressed));
  }
}

function useTelegramStateMutation(
  bot: ConnectorBotKey,
): UseMutationResult<void, Error, TelegramStateRequest> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<
    void,
    Error,
    TelegramStateRequest,
    PressedTelegramWrite
  >(() => capturePress(viewer, queryClient, bot), {
    mutationKey: botConnectorMutationKeys.writeTelegram(viewer, bot),
    mutationFn: sendTelegramState,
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

interface ClaimPress {
  cancelled: boolean;
  /** Settles once the claim, and the cancel it ends with, are over. */
  done: Promise<unknown> | null;
}

const NO_PICTURE = (): Promise<void> => Promise.resolve();

export interface BotTelegram {
  /** Null until the first read answers, and where Telegram isn't offered. */
  readonly standing: TelegramStanding | null;
  readonly notices: TelegramChannelResponse["notices"];
  readonly canEdit: boolean;
  /** The code this window holds for the setup that waits. */
  readonly code: TelegramCode | null;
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
  const states = useTelegramStateMutation(bot);
  const channel = useBotChannelUpdateMutation(bot, NO_PICTURE);
  const [held, setHeld] = useState<{
    readonly stamp: string;
    readonly step: TelegramStep;
  } | null>(null);
  const claiming = useRef<ClaimPress | null>(null);

  const answer = offered ? read.data : undefined;
  const canEdit = args.canEdit && answer?.canEdit === true;
  const mayWrite = useLiveFlag(canEdit);
  const step = standingStep(held?.stamp === stamp ? held.step : null, read);
  const standing = answer === undefined ? null : standingOf(answer.state, step);
  const code =
    step?.kind === "code" && standing?.kind === "waiting" ? step.code : null;

  const hold = (next: TelegramStep | null): void =>
    setHeld(next === null ? null : { stamp, step: next });

  const takeCode = async (
    press: ClaimPress,
    overLimit: boolean,
  ): Promise<TelegramCode | null> => {
    // A cancelled claim still ends its setup, which this one could join.
    await press.done;
    if (press.cancelled) return null;
    const claimed = claims.mutateAsync({
      kind: "person",
      overLimit,
      cancelled: () => press.cancelled,
    });
    press.done = claimed.catch(() => null);
    const made = await claimed;
    if (made === null) return null;
    const next: TelegramCode = {
      url: made.url,
      setupId: made.setupId,
      endsAt: made.codeEndsAt,
      setupEndsAt: made.setupEndsAt,
      claimedAt: Date.now(),
    };
    hold({ kind: "code", code: next });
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
        if (!press.cancelled) hold(stepAfter(failureOf(error)));
        return null;
      })
      .finally(() => {
        if (claiming.current === press) claiming.current = null;
      });
  };

  /** Shows `next` before the server answers, and what was there if it fails. */
  const act = async (
    kind: "finish" | "other",
    next: TelegramChannelResponse,
    failed: string,
    send: () => Promise<unknown>,
  ): Promise<void> => {
    if (!mayWrite()) return;
    const release = slot.take(kind);
    if (release === null) return;
    const queryKey = botConnectorQueryKeys.telegram(viewer, bot);
    const before = queryClient.getQueryData<TelegramChannelResponse>(queryKey);
    hold(null);
    void queryClient.cancelQueries({ queryKey, exact: true });
    queryClient.setQueryData<TelegramChannelResponse>(queryKey, next);
    try {
      await send();
    } catch {
      queryClient.setQueryData<TelegramChannelResponse>(queryKey, before);
      toast.error(failed);
    }
    release();
  };

  const toNone = (request: TelegramStateRequest, failed: string): void => {
    void act(
      "other",
      { canEdit, state: { kind: "none" }, notices: [] },
      failed,
      () => states.mutateAsync(request),
    );
  };

  return {
    standing,
    notices: answer?.notices ?? [],
    canEdit,
    code,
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
      void act("finish", answer, "Couldn’t connect. Try again.", () =>
        states.mutateAsync({
          op: "telegram.finish",
          write: { ...bot, setupId },
        }),
      );
    },
    dismiss: () => {
      if (step !== null) {
        hold(null);
        return;
      }
      const state = answer?.state;
      const failed = "Couldn’t dismiss. Try again.";
      if (state?.kind === "ran_out" || state?.kind === "unfinished")
        toNone(
          {
            op: "telegram.dismiss",
            write: { ...bot, setupId: state.setupId },
          },
          failed,
        );
      else if (state?.kind === "gone")
        toNone(
          {
            op: "telegram.dismiss",
            write: { ...bot, installKey: state.installKey },
          },
          failed,
        );
    },
    setEnabled: (enabled) => {
      if (answer?.state.kind !== "connected") return;
      const { installKey } = answer.state;
      void act(
        "other",
        { ...answer, state: { ...answer.state, enabled } },
        `Couldn’t turn Telegram ${enabled ? "on" : "off"}. Try again.`,
        () =>
          channel.mutateAsync({ provider: "telegram", installKey, enabled }),
      );
    },
    enableGroups: () => {
      if (answer?.state.kind !== "connected") return;
      const { installKey } = answer.state;
      void act(
        "other",
        {
          ...answer,
          notices: answer.notices.filter(
            (notice) => notice.kind !== "cannot_read_groups",
          ),
        },
        "Couldn’t turn it on. Try again.",
        () =>
          states.mutateAsync({
            op: "telegram.enable-groups",
            write: { ...bot, installKey },
          }),
      );
    },
    remove: () => {
      if (answer?.state.kind !== "connected") return;
      toNone(
        {
          op: "telegram.remove",
          write: { ...bot, installKey: answer.state.installKey },
        },
        "Couldn’t remove Telegram. Try again.",
      );
    },
  };
}
