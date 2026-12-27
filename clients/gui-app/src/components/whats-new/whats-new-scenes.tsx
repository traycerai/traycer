import {
  keepNoticesAbove,
  keepNoticesBelow,
} from "@/components/ui/notice-clearance";
import { useState, type CSSProperties, type ReactNode } from "react";
import {
  ArrowUp,
  Bot,
  BotMessageSquare,
  Captions,
  Check,
  ChevronDown,
  Cloud,
  Factory,
  FileDiff,
  FileText,
  Keyboard,
  MessageSquare,
  MessagesSquare,
  Mic,
  Moon,
  MousePointer2,
  Phone,
  Plug,
  Plus,
  RotateCcw,
  Smartphone,
  UserRound,
  Volume2,
} from "lucide-react";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { ThreadGlyph } from "@/components/task-bots/thread-glyph";
import { mascotLook } from "@/components/whats-new/building/pixels";
import {
  CALL,
  CALL_ENDS,
  CALL_STARTS,
  FLOOR,
  TOUR_SERVICES,
  type CallLine,
  type FloorIndex,
} from "@/components/whats-new/building/scene";
import { MascotFace } from "@/components/whats-new/mascot-face";
import { SANDBOX_REPLY } from "@/components/whats-new/whats-new-words";
import type { OpenChat } from "@/components/whats-new/open-chats";
import type { WhatsNewBot } from "@/stores/onboarding/whats-new-progress-store";
import { cn } from "@/lib/utils";

const CAT = mascotLook("cat", "#e3ad55", "none", "glasses");
const BLOB = mascotLook("blob", "#63c58e", "sprout", "none");
/** What the bot in the pictures is called. */
const BOT_NAME = "Pixel";

interface SceneProps {
  /** The person used version 1. */
  readonly upgrading: boolean;
  readonly bot: WhatsNewBot;
  /** The chats somebody upgrading had open. */
  readonly own: readonly OpenChat[];
  /** Plays the picture again; null where nothing moves. */
  readonly onReplay: (() => void) | null;
  /** Whether the bot in the sandbox was sent the message that wakes it. */
  readonly woken: boolean;
  readonly onWake: () => void;
}

const SCENES: Readonly<Record<FloorIndex, (props: SceneProps) => ReactNode>> = {
  [FLOOR.bots]: BotsScene,
  [FLOOR.calls]: CallsScene,
  [FLOOR.connectors]: ConnectorsScene,
  [FLOOR.factories]: FactoryScene,
  [FLOOR.environments]: EnvironmentsScene,
  [FLOOR.sandboxes]: SandboxesScene,
};

/**
 * The large picture of a floor. Its lamp is off while it shows what version 1
 * already did, and turning it on moves the same things into 2.0
 * (`whats-new.css` holds both ends, under `data-lamp`). Somebody who used
 * version 1 can work the lamp's switch. The words beside the picture say what
 * it shows, so it is a picture to a screen reader.
 */
export function WhatsNewScene(props: {
  readonly floor: FloorIndex;
  readonly lamp: boolean;
  readonly bot: WhatsNewBot;
  readonly own: readonly OpenChat[];
  readonly onLamp: ((lamp: boolean) => void) | null;
  /** The picture is shown as it ends, for a floor seen before. */
  readonly played: boolean;
  /** Plays the picture again; null where nothing moves. */
  readonly onReplay: (() => void) | null;
  readonly woken: boolean;
  readonly onWake: () => void;
}): ReactNode {
  const { floor, lamp, bot, own, onLamp, onReplay } = props;
  const [played, setPlayed] = useState(props.played);
  const Scene = SCENES[floor];
  return (
    <div
      className="whats-new-window"
      data-floor={floor}
      data-lamp={lamp ? "on" : "off"}
      data-played={played ? "" : undefined}
    >
      <span className="whats-new-lamp" aria-hidden="true" />
      <div className="whats-new-scene" aria-hidden="true">
        <Scene
          bot={bot}
          own={own}
          upgrading={onLamp !== null}
          onReplay={onReplay}
          woken={props.woken}
          onWake={props.onWake}
        />
      </div>
      {onLamp !== null || onReplay === null || !lamp ? null : (
        <button
          type="button"
          ref={keepNoticesBelow}
          className="whats-new-switch whats-new-replay"
          onClick={onReplay}
        >
          <RotateCcw aria-hidden="true" /> Play again
        </button>
      )}
      {onLamp === null ? null : (
        <button
          type="button"
          role="switch"
          aria-checked={lamp}
          aria-label="Show 2.0 instead of version 1"
          ref={keepNoticesBelow}
          className="whats-new-switch"
          onClick={() => {
            // Its light turned on by hand plays from the start.
            setPlayed(false);
            onLamp(!lamp);
          }}
        >
          <span>Version 1</span>
          <i />
          <span>2.0</span>
        </button>
      )}
    </div>
  );
}

function Face(props: { readonly look: ChatAppearance }): ReactNode {
  return (
    <span className="whats-new-mascot">
      <MascotFace look={props.look} />
    </span>
  );
}

/* ---------------------------------------------------------------- Bots */

/** An agent as version 1 listed it, and what it is in 2.0. */
function BotRow(props: {
  readonly title: string;
  readonly time: string;
  readonly look: ChatAppearance;
  readonly doing: ReactNode;
  /** What stood for it in version 1. */
  readonly old: ReactNode;
  readonly workers: ReactNode;
}): ReactNode {
  return (
    <div className="whats-new-bot-row">
      <span className="whats-new-swap">
        {props.old}
        <Face look={props.look} />
      </span>
      <span className="whats-new-bot-name">
        <b>{props.title}</b>
        {props.doing}
      </span>
      {props.workers}
      <time>{props.time}</time>
    </div>
  );
}

/** Agents the first one started: its workers in 2.0. */
const CREW = ["Review the database changes", "Write the tests"];

/** What the list was called, and is called now. */
function BotsHeader(): ReactNode {
  return (
    <header>
      <ChevronDown />
      <span className="whats-new-swap">
        <MessagesSquare className="whats-new-old" />
        <Bot className="whats-new-fresh" />
      </span>
      <span className="whats-new-swap whats-new-swap-words">
        <span className="whats-new-old">Agents</span>
        <span className="whats-new-fresh">Bots</span>
      </span>
    </header>
  );
}

/** Somebody new sees where a bot comes from: a task they wrote. */
function FirstJob(): ReactNode {
  return (
    <>
      <header>
        <Plus /> New task
      </header>
      <p className="whats-new-you whats-new-first-job">
        Rebuild the checkout page.
      </p>
    </>
  );
}

/**
 * Somebody upgrading sees the chats they had open, each with the face its bot
 * has in the app, over an example that shows what a bot can have under it.
 */
function BotsScene(props: SceneProps): ReactNode {
  const { upgrading, own, bot } = props;
  return (
    <div
      className={cn(
        "whats-new-panel whats-new-bots",
        !upgrading && "whats-new-bots-first",
      )}
    >
      {upgrading ? <BotsHeader /> : <FirstJob />}
      {own.map(({ id, name, look }) => (
        <BotRow
          key={id}
          title={name}
          time="Yours"
          look={look}
          doing={null}
          old={<MessageSquare className="whats-new-old" />}
          workers={null}
        />
      ))}
      {own.length === 0 ? null : (
        <p className="whats-new-example">An example</p>
      )}
      <BotRow
        title="Rebuild the checkout"
        time="now"
        look={upgrading ? CAT : bot.look}
        old={upgrading ? <MessageSquare className="whats-new-old" /> : null}
        doing={
          <small>
            <span className="whats-new-busy">Working</span>
            {upgrading ? null : <span className="whats-new-ready">Done</span>}
          </small>
        }
        workers={
          <span className="whats-new-workers">
            <i>
              <BotMessageSquare />
            </i>
            <i>
              <BotMessageSquare />
            </i>
            2 workers
          </span>
        }
      />
      {upgrading ? (
        <div className="whats-new-fold whats-new-fold-old">
          <div>
            {CREW.map((title) => (
              <div key={title} className="whats-new-bot-row whats-new-child">
                <MessageSquare className="whats-new-old" />
                <span className="whats-new-bot-name">{title}</span>
                <time>4m</time>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      <div className="whats-new-fold whats-new-fold-new">
        <div>
          <div className="whats-new-crew">
            {CREW.map((title) => (
              <span key={title}>
                <BotMessageSquare />
                {title}
                <em>Worker</em>
              </span>
            ))}
          </div>
          <div className="whats-new-bot-row whats-new-child whats-new-thread">
            <ThreadGlyph />
            <span className="whats-new-bot-name">Where is this code used?</span>
            <em>Thread, answered</em>
          </div>
          {upgrading ? null : (
            <div className="whats-new-bot-row whats-new-changes">
              <FileDiff />
              <span className="whats-new-bot-name">4 files changed</span>
              <ins>+182</ins>
              <del>−37</del>
              <span className="whats-new-review">Ready for review</span>
            </div>
          )}
        </div>
      </div>
      {upgrading && own.length === 0 ? (
        <BotRow
          title="Fix the failing build"
          time="10m"
          look={BLOB}
          doing={null}
          old={<MessageSquare className="whats-new-old" />}
          workers={null}
        />
      ) : null}
    </div>
  );
}

/* --------------------------------------------------------------- Calls */

const HOW = {
  bot: { spoken: Volume2, typed: Volume2 },
  you: { spoken: Mic, typed: Keyboard },
} as const;

/** Who is heard, while the line at `line` is said. */
function Speaking(props: { readonly line: CallLine }): ReactNode {
  const { by, at: from, lasts } = props.line;
  return (
    <span
      className="whats-new-speaking"
      data-by={by}
      style={
        {
          "--at": `${String(from)}s`,
          "--lasts": `${String(lasts)}s`,
        } as CSSProperties
      }
    >
      <Wave /> {by === "bot" ? "Bot speaking" : "You speaking"}
    </span>
  );
}

function Wave(): ReactNode {
  return (
    <span className="whats-new-wave">
      <i />
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

/** A bot's chat, and the call that goes on in it. */
function CallsScene(props: SceneProps): ReactNode {
  const { upgrading, bot, onReplay } = props;
  return (
    <div
      className="whats-new-panel whats-new-call"
      style={
        {
          "--starts": `${String(CALL_STARTS)}s`,
          "--lasts": `${String(CALL_ENDS - CALL_STARTS)}s`,
        } as CSSProperties
      }
    >
      <header>
        <Face look={bot.look} /> Fix sign-in <small>Sample call</small>
      </header>
      <p className="whats-new-you">Sign-in freezes if I mistype my password.</p>
      <div className="whats-new-talk">
        {upgrading ? (
          <div className="whats-new-dictated">
            <p className="whats-new-you">
              <Mic /> Does it work on a phone too?
            </p>
            <p>Yes. I tried it on one.</p>
            <small>You spoke. It typed back.</small>
          </div>
        ) : null}
        <ol className="whats-new-said">
          {CALL.map(({ by, how, line, at: from }) => {
            const Icon = HOW[by][how];
            return (
              <li
                key={line}
                data-by={by}
                data-how={how}
                style={{ "--at": `${String(from)}s` } as CSSProperties}
              >
                <Icon /> <span>{line}</span>
              </li>
            );
          })}
        </ol>
      </div>
      <div className="whats-new-box-below">
        <span className="whats-new-typing">
          <span>Message the bot</span>
          {CALL.filter(({ how }) => how === "typed").map((typed) => (
            <b
              key={typed.line}
              style={{ "--at": `${String(typed.at)}s` } as CSSProperties}
            >
              {typed.line}
            </b>
          ))}
        </span>
        <div className="whats-new-tools">
          <span className="whats-new-before-call">
            <Mic />
            <span className="whats-new-verdict whats-new-phone">
              <button
                type="button"
                tabIndex={-1}
                ref={keepNoticesAbove}
                aria-label="Play the call"
                onClick={onReplay ?? undefined}
              >
                <Phone />
              </button>
              <MousePointer2 className="whats-new-pointer" />
            </span>
          </span>
          <span className="whats-new-in-call">
            <span className="whats-new-heard">
              <span>
                <Wave /> Listening
              </span>
              {CALL.filter(({ how }) => how === "spoken").map((line) => (
                <Speaking key={line.line} line={line} />
              ))}
            </span>
            <Mic />
            <Captions />
            <em>End</em>
          </span>
        </div>
      </div>
    </div>
  );
}

/** A button the person's pointer presses, and what it leaves. */
function Press(props: {
  readonly label: string;
  readonly done: string;
}): ReactNode {
  return (
    <span className="whats-new-swap whats-new-verdict whats-new-fresh">
      <span className="whats-new-accept">{props.label}</span>
      <span className="whats-new-accepted">
        <Check /> {props.done}
      </span>
      <MousePointer2 className="whats-new-pointer" />
    </span>
  );
}

/* ---------------------------------------------------------- Connectors */

function ConnectorsScene(props: SceneProps): ReactNode {
  const { bot, upgrading } = props;
  const slack = TOUR_SERVICES[0];
  return (
    <div className="whats-new-calls">
      {upgrading ? (
        <div className="whats-new-panel whats-new-asked">
          <header>
            <MessageSquare /> In Traycer
          </header>
          <p className="whats-new-you">
            Read #builds in Slack. What broke last night?
          </p>
          <p className="whats-new-tool">
            <img src={slack.mark} alt="" /> Read 14 messages in #builds
          </p>
          <p>A test timed out.</p>
        </div>
      ) : null}
      <div className="whats-new-panel whats-new-slack">
        <header>
          <img src={slack.mark} alt="" /> #builds
        </header>
        <div className="whats-new-post">
          <span className="whats-new-person">M</span>
          <p>
            <b>Maya</b>
            <mark>@{BOT_NAME}</mark> what broke last night?
          </p>
        </div>
        <div className="whats-new-post whats-new-answer">
          <Face look={bot.look} />
          <p>
            <b>{BOT_NAME}</b>A test timed out. Shall I fix it?
          </p>
        </div>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------- Factories */

const GITHUB = TOUR_SERVICES[4];
const PULL_REQUESTS = [414, 413, 412];

const FACTORY_NAME = "Factory: review new pull requests";

function FactoryScene(props: SceneProps): ReactNode {
  return (
    <div className="whats-new-panel whats-new-factory">
      {props.upgrading ? (
        <header>
          <span className="whats-new-swap">
            <MessagesSquare className="whats-new-old" />
            <Factory className="whats-new-fresh" />
          </span>
          <span className="whats-new-swap whats-new-swap-words">
            <span className="whats-new-old">In Traycer</span>
            <span className="whats-new-fresh">{FACTORY_NAME}</span>
          </span>
        </header>
      ) : (
        <header>
          <Factory /> {FACTORY_NAME}
        </header>
      )}
      {PULL_REQUESTS.map((number) => (
        <div key={number} className="whats-new-job">
          <img src={GITHUB.mark} alt="" />
          <span className="whats-new-job-title">
            Pull request #{number} <small>opened</small>
          </span>
          {props.upgrading ? (
            <span className="whats-new-you whats-new-start">
              Review pull request #{number}
            </span>
          ) : null}
          <span className="whats-new-started">
            <Face look={props.bot.look} />
            <span className="whats-new-reading">Reviewing…</span>
            <span className="whats-new-done">
              <Check /> Review posted
            </span>
          </span>
        </div>
      ))}
    </div>
  );
}

/* -------------------------------------------------------- Environments */

const SETUP = [
  { name: "Claude Code", kind: "Account", Icon: UserRound },
  { name: "Slack", kind: "Connector", Icon: Plug },
  { name: "Check phone layouts", kind: "Skill", Icon: FileText },
];

function Computer(props: {
  readonly name: string;
  /** How it was set up in version 1; null for somebody new. */
  readonly before: string | null;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="whats-new-computer">
      <span className="whats-new-screen">
        {SETUP.map(({ name, Icon }) => (
          <Icon key={name} />
        ))}
      </span>
      <span className="whats-new-keys" />
      {props.name}
      <small className="whats-new-swap">
        <span className="whats-new-old">{props.before}</span>
        {props.children}
      </small>
    </div>
  );
}

/**
 * What was set up once is on the shelf, and every computer has it: the cloud
 * by itself, the next one at a press. A bot there already works by the skill.
 */
function EnvironmentsScene(props: SceneProps): ReactNode {
  const { upgrading } = props;
  return (
    <div className="whats-new-panel whats-new-homes">
      <div className="whats-new-fold whats-new-fold-new">
        <div>
          <div className="whats-new-shelf">
            <header>Personal, set up once</header>
            <div>
              {SETUP.map(({ name, kind, Icon }) => (
                <span key={name}>
                  <Icon />
                  <b>{name}</b>
                  <small>{kind}</small>
                </span>
              ))}
            </div>
          </div>
          <div className="whats-new-wires">
            <i />
            <i />
            <i />
          </div>
        </div>
      </div>
      <div className="whats-new-computers">
        <Computer
          name="Your laptop"
          before={upgrading ? "Set up by hand" : null}
        >
          <span className="whats-new-fresh">Has everything</span>
        </Computer>
        <Computer
          name="Your desktop"
          before={upgrading ? "Set up again" : null}
        >
          <Press label="Move to Personal…" done="Has everything" />
        </Computer>
        <Computer name="Cloud computer" before={null}>
          <span className="whats-new-fresh">Has everything</span>
        </Computer>
      </div>
      <div className="whats-new-fold whats-new-fold-new">
        <div>
          <p className="whats-new-applies">
            <Face look={props.bot.look} />
            <span>Used “Check phone layouts”: the pay button is cut off.</span>
          </p>
        </div>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------- Sandboxes */

function Work(props: { readonly bot: WhatsNewBot }): ReactNode {
  return (
    <>
      <Face look={props.bot.look} />
      <span className="whats-new-work">
        <b />
        <b />
        <b />
      </span>
    </>
  );
}

/** The bot sleeps until the person sends it the message on their phone. */
function SandboxesScene(props: SceneProps): ReactNode {
  const { woken, onWake } = props;
  return (
    <div
      className="whats-new-panel whats-new-night"
      data-woken={woken ? "" : undefined}
    >
      <div className="whats-new-laptop">
        <Moon className="whats-new-moon" />
        <span className="whats-new-lid">
          <span>
            <Work bot={props.bot} />
          </span>
        </span>
        <span className="whats-new-keys" />
        <span className="whats-new-swap whats-new-swap-words">
          <span className="whats-new-old">
            {props.upgrading ? "Must stay on" : "Your laptop"}
          </span>
          <span className="whats-new-fresh">Laptop closed</span>
        </span>
      </div>
      <div className="whats-new-cloud">
        <span className="whats-new-box">
          <Work bot={props.bot} />
        </span>
        <span className="whats-new-states">
          <Cloud />
          <span className="whats-new-working">Sandbox, working</span>
          <span className="whats-new-asleep">Sandbox, asleep</span>
          <span className="whats-new-awake">Sandbox, awake</span>
        </span>
      </div>
      <div className="whats-new-fold whats-new-fold-new whats-new-news">
        <div>
          <p className="whats-new-from-bot">
            <Face look={props.bot.look} /> The sign-in fix is ready.
          </p>
          <button
            type="button"
            tabIndex={-1}
            className="whats-new-you whats-new-send"
            disabled={woken}
            onClick={onWake}
          >
            <Smartphone />{" "}
            <small>{woken ? "From your phone" : "Send to wake it"}</small> Test
            a wrong password.
            <i>
              <ArrowUp />
            </i>
          </button>
          <p className="whats-new-from-bot whats-new-reply">
            <Face look={props.bot.look} /> {SANDBOX_REPLY} <Check />
          </p>
        </div>
      </div>
    </div>
  );
}
