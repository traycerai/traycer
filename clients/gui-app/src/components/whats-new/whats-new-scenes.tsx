import type { ReactNode } from "react";
import {
  Bot,
  BotMessageSquare,
  Check,
  ChevronDown,
  Cloud,
  Factory,
  FileDiff,
  FileText,
  KeyRound,
  MessageSquare,
  MessagesSquare,
  Moon,
  MousePointer2,
  Plug,
  Plus,
  Smartphone,
  UserRound,
} from "lucide-react";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { ThreadGlyph } from "@/components/task-bots/thread-glyph";
import { mascotLook } from "@/components/whats-new/building/pixels";
import {
  TOUR_SERVICES,
  type FloorIndex,
} from "@/components/whats-new/building/scene";
import { MascotFace } from "@/components/whats-new/mascot-face";
import type { OpenChat } from "@/components/whats-new/open-chats";
import type { WhatsNewBot } from "@/stores/onboarding/whats-new-progress-store";
import { cn } from "@/lib/utils";

const CAT = mascotLook("cat", "#e3ad55", "none", "glasses");
const BLOB = mascotLook("blob", "#63c58e", "sprout", "none");

interface SceneProps {
  /** The person used version 1. */
  readonly upgrading: boolean;
  readonly bot: WhatsNewBot;
  /** The chats somebody upgrading had open. */
  readonly own: readonly OpenChat[];
}

const SCENES: Readonly<Record<FloorIndex, (props: SceneProps) => ReactNode>> = {
  0: BotsScene,
  1: ConnectorsScene,
  2: FactoryScene,
  3: SkillsScene,
  4: EnvironmentsScene,
  5: SandboxesScene,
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
}): ReactNode {
  const { floor, lamp, bot, own, onLamp } = props;
  const Scene = SCENES[floor];
  return (
    <div
      className="whats-new-window"
      data-floor={floor}
      data-lamp={lamp ? "on" : "off"}
    >
      <span className="whats-new-lamp" aria-hidden="true" />
      <div className="whats-new-scene" aria-hidden="true">
        <Scene bot={bot} own={own} upgrading={onLamp !== null} />
      </div>
      {onLamp === null ? null : (
        <button
          type="button"
          role="switch"
          aria-checked={lamp}
          aria-label="Show 2.0 instead of version 1"
          className="whats-new-switch"
          onClick={() => onLamp(!lamp)}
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

/* ---------------------------------------------------------------- 1 Bots */

/** An agent as version 1 listed it, and what it is in 2.0. */
function BotRow(props: {
  readonly title: string;
  readonly time: string;
  readonly look: ChatAppearance;
  readonly doing: string | null;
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
        {props.doing === null ? null : <small>{props.doing}</small>}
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
        title={upgrading ? "Rebuild the checkout" : bot.name}
        time="now"
        look={upgrading ? CAT : bot.look}
        old={upgrading ? <MessageSquare className="whats-new-old" /> : null}
        doing={upgrading ? "Working" : "Working on the checkout"}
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

/* ---------------------------------------------------------- 2 Connectors */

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
            <mark>@{bot.name}</mark> what broke last night?
          </p>
        </div>
        <div className="whats-new-post whats-new-answer">
          <Face look={bot.look} />
          <p>
            <b>{bot.name}</b>A test timed out. Shall I fix it?
          </p>
        </div>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------- 3 Factories */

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
            <span className="whats-new-reading">Starts by itself</span>
            <span className="whats-new-done">
              <Check /> Review posted
            </span>
          </span>
        </div>
      ))}
    </div>
  );
}

/* -------------------------------------------------------------- 4 Skills */

/** Another bot, which works by the skill too. */
const REVIEWERS = [
  { name: "Moss", look: BLOB },
  { name: "Ginger", look: CAT },
];

function SkillsScene(props: SceneProps): ReactNode {
  // Never in the colour of the person's own.
  const reviewer =
    REVIEWERS.find(({ look }) => look.color !== props.bot.look.color) ??
    REVIEWERS[0];
  return (
    <div className="whats-new-panel whats-new-skill">
      <header>
        <FileText /> How we review code
        <span className="whats-new-swap whats-new-tag">
          <span className="whats-new-old">
            {props.upgrading ? "Only on this Mac" : null}
          </span>
          <span className="whats-new-fresh">In your environment</span>
        </span>
      </header>
      <ul>
        <li>Read the tests first.</li>
        <li>Point out what is risky, skip the small things.</li>
        <li className="whats-new-fold whats-new-fold-new">
          <div>
            <span className="whats-new-learned">
              <Plus /> Try it on a phone screen too.
            </span>
          </div>
        </li>
      </ul>
      <div className="whats-new-fold whats-new-fold-new">
        <div>
          <div className="whats-new-suggests">
            <Face look={props.bot.look} />
            <span>{props.bot.name} suggests an edit</span>
            <span className="whats-new-swap whats-new-verdict">
              <span className="whats-new-accept">Accept</span>
              <span className="whats-new-accepted">
                <Check /> Accepted
              </span>
              <MousePointer2 className="whats-new-pointer" />
            </span>
          </div>
          <div className="whats-new-suggests whats-new-applies">
            <Face look={reviewer.look} />
            <span>
              <b>{reviewer.name}</b> The pay button is cut off on a phone.
            </span>
            <small>Next review</small>
          </div>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------- 5 Environments */

const SETUP = [
  { label: "Accounts", Icon: UserRound },
  { label: "Secrets", Icon: KeyRound },
  { label: "Skills", Icon: FileText },
  { label: "Connectors", Icon: Plug },
];

const COMPUTERS = [
  { name: "Your Mac", before: "Set up by hand" },
  { name: "Office PC", before: "Only signed in" },
  { name: "New laptop", before: "Nothing yet" },
];

function EnvironmentsScene(props: SceneProps): ReactNode {
  return (
    <div
      className={cn(
        "whats-new-panel whats-new-homes",
        !props.upgrading && "whats-new-homes-first",
      )}
    >
      <div className="whats-new-fold whats-new-fold-new">
        <div>
          <div className="whats-new-shelf">
            <header>Your environment</header>
            <div>
              {SETUP.map(({ label, Icon }) => (
                <span key={label}>
                  <Icon />
                  {label}
                </span>
              ))}
            </div>
          </div>
          <div className="whats-new-wires">
            {COMPUTERS.map(({ name }) => (
              <i key={name} />
            ))}
          </div>
        </div>
      </div>
      <div className="whats-new-computers">
        {COMPUTERS.map(({ name, before }) => (
          <div key={name} className="whats-new-computer">
            <span className="whats-new-screen">
              {SETUP.map(({ label, Icon }) => (
                <Icon key={label} />
              ))}
            </span>
            <span className="whats-new-keys" />
            {name}
            <small className="whats-new-swap">
              <span className="whats-new-old">
                {props.upgrading ? before : null}
              </span>
              <span className="whats-new-fresh">Has it all</span>
            </small>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ----------------------------------------------------------- 6 Sandboxes */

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

function SandboxesScene(props: SceneProps): ReactNode {
  return (
    <div className="whats-new-panel whats-new-night">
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
            {props.upgrading ? "Has to stay on" : "Your laptop"}
          </span>
          <span className="whats-new-fresh">Closed</span>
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
            <Face look={props.bot.look} /> The pull request is ready.
          </p>
          <p className="whats-new-you">
            <Smartphone /> <small>From your phone</small> Add a test for it.
          </p>
        </div>
      </div>
    </div>
  );
}
