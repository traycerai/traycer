import { useSyncExternalStore, type ReactElement } from "react";
import { AvatarGroup, AvatarGroupCount } from "@/components/ui/avatar";
import { PersonAvatar } from "@/components/identity/person-avatar";
import { useBotIdentity } from "@/components/bots/bot-identity-context";
import { TracyGlyph } from "@/components/bots/tracy-glyph";
import {
  BotMascotFrame,
  type IdentityAvatarSize,
} from "@/components/bots/bot-mascot-frame";
import {
  MASCOT_AT_REST,
  MASCOT_WORKING_BEATS,
  type MascotExpression,
  type MascotLook,
  botMascot,
} from "@/lib/bots/mascot-mark";
import {
  botExpressionOn,
  useBotActivityForHost,
} from "@/hooks/bots/use-bot-activity";
import { useBotIsMain, useBotLook } from "@/hooks/bots/use-bot-appearance";

/** A bot's picture by its id. */
function IdentityAvatar(props: {
  readonly kind: "bot";
  readonly botId: string;
  readonly expression: MascotExpression;
  readonly size: IdentityAvatarSize;
  readonly testId: string;
}): ReactElement {
  return (
    <BotIdentityAvatar
      botId={props.botId}
      expression={props.expression}
      size={props.size}
      testId={props.testId}
    />
  );
}

/**
 * A bot's picture: what its settings chose, each choice falling back to the
 * one derived from its id.
 */
function BotIdentityAvatar(props: {
  readonly botId: string;
  readonly expression: MascotExpression;
  readonly size: IdentityAvatarSize;
  readonly testId: string;
}): ReactElement {
  const { botId, expression, size, testId } = props;
  const look = useBotLook(botId);
  const main = useBotIsMain(botId);
  const beat = useWorkingBeat(expression === "working");
  return (
    <BotMascotFrame
      mascot={botMascot(botId, look, main)}
      pose={{ expression, beat }}
      size={size}
      testId={testId}
    />
  );
}

/** How long each beat of a working mascot's eyes lasts. */
const WORKING_BEAT_MS = 500;

/**
 * The one beat every working mascot on the page is on, so they move
 * together off a single timer, which runs only while one is drawn. It stays
 * on the first beat for a person who asks for reduced motion, from the
 * moment they ask.
 */
const workingBeat = {
  beat: 0,
  readers: new Set<() => void>(),
  timer: null as number | null,
  reduced: null as MediaQueryList | null,
};

function moveWorkingBeat(beat: number): void {
  workingBeat.beat = beat;
  for (const reader of workingBeat.readers) reader();
}

function followReducedMotion(): void {
  if (workingBeat.timer !== null) window.clearInterval(workingBeat.timer);
  workingBeat.timer = null;
  if (workingBeat.reduced?.matches === true) {
    moveWorkingBeat(0);
    return;
  }
  workingBeat.timer = window.setInterval(() => {
    moveWorkingBeat((workingBeat.beat + 1) % MASCOT_WORKING_BEATS);
  }, WORKING_BEAT_MS);
}

function readWorkingBeat(onBeat: () => void): () => void {
  workingBeat.readers.add(onBeat);
  if (workingBeat.readers.size === 1) {
    workingBeat.reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    workingBeat.reduced.addEventListener("change", followReducedMotion);
    followReducedMotion();
  }
  return () => {
    workingBeat.readers.delete(onBeat);
    if (workingBeat.readers.size > 0) return;
    workingBeat.reduced?.removeEventListener("change", followReducedMotion);
    workingBeat.reduced = null;
    if (workingBeat.timer !== null) window.clearInterval(workingBeat.timer);
    workingBeat.timer = null;
    workingBeat.beat = 0;
  };
}

const readNoBeat = (): (() => void) => () => undefined;

/** The beat a mascot's eyes are on: the shared one while `working`. */
function useWorkingBeat(working: boolean): number {
  return useSyncExternalStore(
    working ? readWorkingBeat : readNoBeat,
    () => (working ? workingBeat.beat : 0),
    () => 0,
  );
}

/**
 * One mascot a bot's settings offer, as the bot would draw it if chosen,
 * looking ahead.
 */
export function BotMascotPreview(props: {
  readonly mascot: MascotLook;
  readonly size: IdentityAvatarSize;
}): ReactElement {
  return (
    <BotMascotFrame
      mascot={props.mascot}
      pose={MASCOT_AT_REST}
      size={props.size}
      testId="bot-mascot-preview"
    />
  );
}

/**
 * The bot's picture: the surface's bot (`BotIdentityContext`) by its id, or
 * the Tracy glyph outside one.
 */
export function BotAvatar(props: {
  readonly size: IdentityAvatarSize;
}): ReactElement {
  return <ExpressiveBotAvatar size={props.size} expression="idle" />;
}

/**
 * The surface's bot with its eyes on what it is doing: where a surface says
 * what the bot is doing now, beside that.
 */
export function ExpressiveBotAvatar(props: {
  readonly size: IdentityAvatarSize;
  readonly expression: MascotExpression;
}): ReactElement {
  const identity = useBotIdentity();
  if (identity === null) {
    return <TracyGlyph size={props.size} className={undefined} />;
  }
  return (
    <IdentityAvatar
      kind="bot"
      botId={identity.botId}
      expression={props.expression}
      size={props.size}
      testId="bot-avatar"
    />
  );
}

/**
 * A listed bot's picture with its eyes on what the bot is doing, as a
 * channel's row in the sidebar draws it. It reads the bot through `hostId`
 * on the subscription every other reader of that bot there shares.
 */
export function LiveBotAvatar(props: {
  readonly botId: string;
  readonly hostId: string;
  readonly size: IdentityAvatarSize;
}): ReactElement {
  const activity = useBotActivityForHost(props.botId, props.hostId);
  return (
    <IdentityAvatar
      kind="bot"
      botId={props.botId}
      expression={botExpressionOn("row", activity)}
      size={props.size}
      testId="bot-avatar"
    />
  );
}

/**
 * A named bot's picture without a live activity reading, for mentions and
 * search results.
 */
export function NamedBotAvatar(props: {
  readonly botId: string;
  readonly size: IdentityAvatarSize;
}): ReactElement {
  return (
    <IdentityAvatar
      kind="bot"
      botId={props.botId}
      expression="idle"
      size={props.size}
      testId="bot-avatar"
    />
  );
}

/** One picture of a stack: a person or the bot. */
export type StackedIdentity =
  | {
      readonly kind: "person";
      readonly userId: string | null;
      readonly name: string;
      readonly avatarUrl: string | null;
    }
  | { readonly kind: "bot" };

/**
 * Overlapping pictures, each on a ring of the page behind it, the first
 * `max` of them and "+N" for the rest.
 */
export function AvatarStack(props: {
  readonly identities: ReadonlyArray<StackedIdentity>;
  readonly max: number;
  readonly size: "xs" | "sm" | "default";
  readonly label: string;
  readonly testId: string;
}): ReactElement | null {
  const { identities, max, size, label, testId } = props;
  if (identities.length === 0) return null;
  const shown = identities.slice(0, max);
  const rest = identities.length - shown.length;
  return (
    <AvatarGroup role="img" aria-label={label} data-testid={testId}>
      {shown.map((identity, index) =>
        identity.kind === "bot" ? (
          <BotAvatar key="bot" size={size} />
        ) : (
          <PersonAvatar
            // A stack never lists one person twice; the index keeps two
            // unnamed members apart.
            key={identity.userId ?? `member-${String(index)}`}
            userId={identity.userId}
            name={identity.name}
            avatarUrl={identity.avatarUrl}
            size={size}
          />
        ),
      )}
      {rest > 0 ? (
        <AvatarGroupCount data-testid={`${testId}-more`}>
          +{rest}
        </AvatarGroupCount>
      ) : null}
    </AvatarGroup>
  );
}
