import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate, type UseNavigateResult } from "@tanstack/react-router";
import {
  floorOf,
  type FloorIndex,
  type TourScene,
  type TourStep,
  type WhatsNewOpening,
} from "@/components/whats-new/building/scene";
import { WhatsNewMaker } from "@/components/whats-new/whats-new-maker";
import { MascotFace } from "@/components/whats-new/mascot-face";
import { openChats, type OpenChat } from "@/components/whats-new/open-chats";
import { WhatsNewScene } from "@/components/whats-new/whats-new-scenes";
import { WhatsNewStage } from "@/components/whats-new/whats-new-stage";
import {
  END,
  FLOORS,
  FLOORS_UP,
  INTRO,
  MAKING,
  type FloorWords,
  type Words,
} from "@/components/whats-new/whats-new-words";
import { startNewTask } from "@/components/task-bots/new-conversation-actions";
import { isFramelessDesktop } from "@/components/layout/header/title-bar-drag";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useOnboardingTourOpenStore } from "@/stores/onboarding/onboarding-tour-open-store";
import {
  DEFAULT_BOT_NAME,
  changeWhatsNewBot,
  leaveWhatsNew,
  takeWhatsNewBot,
  useWhatsNewProgressStore,
  visitWhatsNewStop,
  whatsNewProgressFor,
  type WhatsNewBot,
} from "@/stores/onboarding/whats-new-progress-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  activateTabIntent,
  openExactEpicTabIntent,
} from "@/lib/tab-navigation";
import { cn } from "@/lib/utils";
import "@/styles/pixel-font.css";
import "./whats-new.css";

/** How long the whole building is in view, lit, before the last screen. */
const LIGHTING_MS = 3_000;
/** How long a floor is dark for somebody new, whose light needs no press. */
const DARK_MS = 1_300;
/** And for somebody upgrading, once they have turned the first light on. */
const VERSION_1_MS = 3_200;
/**
 * After a light came on by itself, the way on comes back this much later, with
 * the first of what the floor shows. A press until then was meant for the light.
 * `.whats-new-go[data-returns]` fades it in over the same time.
 */
const WAY_ON_RETURNS_MS = 2_000;

const ownsArrows = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  target.closest("input, textarea, [data-owns-arrows]") !== null;

/**
 * Something over the tour has the keys. The dialog the tour was opened from is
 * under it, and holds no focus.
 */
function focusIsOutside(tour: HTMLElement | null): boolean {
  const focused = document.activeElement;
  return (
    tour !== null &&
    focused !== null &&
    !tour.contains(focused) &&
    !focused.contains(tour)
  );
}

/**
 * The What's new tour: a building the person rides up, a floor per subject.
 * A floor is dark at first, with what version 1 already did for somebody who
 * used it, and its light turns that into 2.0.
 */
export function WhatsNewPage(): ReactNode {
  const navigate = useNavigate();
  const userId = useAuthStore(accountUserId);
  const saved = useWhatsNewProgressStore((state) => state.progress);
  const progress = whatsNewProgressFor(saved, userId);
  /** As it is when the tour opens: a late answer never changes one in view. */
  const [opening] = useState(progress.opening ?? "new");
  const { bot } = progress;
  const setTourOpen = useOnboardingTourOpenStore((state) => state.setOpen);
  const setDrawn = useWhatsNewStore((state) => state.setDrawn);
  const [calm] = useState(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  /** The way up. The lit building is on the way to the end, not a stop. */
  const stops: readonly TourStep[] = ["intro", ...FLOORS_UP[opening], "end"];
  const [step, setStep] = useState<TourStep>(progress.stop ?? "intro");
  /** -1 off the way up. */
  const at = stops.indexOf(step);
  /** The light of the floor in view, and whether anybody turned it on. */
  const [light, setLight] = useState<"off" | "pressed" | "itself">("off");
  const lamp = light !== "off";
  const [own] = useState(() => (opening === "from-v1" ? openChats() : []));
  /** The last screen's bot maker: all of it for somebody new, else on request. */
  const [making, setMaking] = useState(opening === "new");
  const dressed = useRef(false);
  /** Turned on once by hand, the light comes on by itself on later floors. */
  const lightsFollow = useRef(false);
  const lightTimer = useRef(0);
  const litByItselfAt = useRef(0);
  const rootRef = useRef<HTMLElement | null>(null);
  const floor = floorOf(step);
  /** The floor in view still shows version 1. */
  const inVersion1 = floor !== null && opening === "from-v1" && !lamp;

  // Holds the notices that would float over the tour, and the cards about a
  // missing computer, which the tour doesn't need.
  useEffect(() => {
    setTourOpen(true);
    setDrawn(true);
    return () => {
      setTourOpen(false);
      setDrawn(false);
    };
  }, [setTourOpen, setDrawn]);

  const goTo = (next: TourStep): void => {
    setLight("off");
    if (next === "end" && at >= 0 && floor !== null && !calm) {
      setStep("lighting");
      return;
    }
    if (next !== "intro" && next !== "lighting") {
      visitWhatsNewStop(userId, next);
    }
    setStep(next);
  };
  const pressLamp = (on: boolean): void => {
    window.clearTimeout(lightTimer.current);
    lightsFollow.current = true;
    setLight(on ? "pressed" : "off");
  };
  const goOn = (): void => {
    if (inVersion1) {
      pressLamp(true);
      return;
    }
    const litFor = performance.now() - litByItselfAt.current;
    if (light === "itself" && litFor < WAY_ON_RETURNS_MS) return;
    goTo(at < 0 ? "end" : stops[at + 1]);
  };
  const leave = (): void => {
    leaveWhatsNew(userId);
    useWhatsNewStore.getState().close();
  };

  const arrive = useEffectEvent(() => goTo("end"));
  useEffect(() => {
    if (step !== "lighting") return;
    const timer = window.setTimeout(arrive, LIGHTING_MS);
    return () => window.clearTimeout(timer);
  }, [step]);
  useEffect(() => {
    if (floor === null) return;
    if (opening === "from-v1" && (calm || !lightsFollow.current)) return;
    const dark = opening === "new" ? DARK_MS : VERSION_1_MS;
    lightTimer.current = window.setTimeout(
      () => {
        // Somebody new had the way on all along.
        if (opening === "new") {
          setLight("pressed");
          return;
        }
        litByItselfAt.current = performance.now();
        setLight("itself");
      },
      calm ? 0 : dark,
    );
    return () => window.clearTimeout(lightTimer.current);
  }, [floor, opening, calm]);

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (focusIsOutside(rootRef.current)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      leave();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    if (ownsArrows(event.target)) return;
    if (step === "lighting") return;
    if (event.key === "ArrowRight" && step !== "end") {
      event.preventDefault();
      goOn();
    }
    if (event.key === "ArrowLeft" && step !== "intro") {
      event.preventDefault();
      goTo(at < 0 ? "end" : stops[at - 1]);
    }
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent): void => onKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const scene: TourScene = {
    opening,
    step,
    lamp,
    look: bot.look,
    friends: making ? [] : own.map(({ look }) => look),
    making,
  };
  const screen = step === "end" && making ? "making" : step;
  return (
    <main
      ref={rootRef}
      className="whats-new"
      data-step={step}
      aria-label={
        opening === "new" ? "A tour of Traycer" : "What's new in Traycer 2.0"
      }
    >
      <WhatsNewStage scene={scene} calm={calm} />
      <DragEdge />
      <div className="whats-new-content">
        {floor === null ? null : (
          <WhatsNewScene
            key={`scene-${String(floor)}`}
            floor={floor}
            lamp={lamp}
            bot={bot}
            own={own}
            onLamp={opening === "from-v1" ? pressLamp : null}
          />
        )}
        {screen === "lighting" ? null : (
          <Copy
            key={`words-${String(screen)}`}
            screen={screen}
            opening={opening}
            inVersion1={inVersion1}
          >
            {step === "end" ? (
              <End
                opening={opening}
                making={making}
                bot={bot}
                own={own}
                onBot={(next) => {
                  dressed.current = true;
                  changeWhatsNewBot(userId, named(next));
                }}
                onMake={() => setMaking(true)}
                onFloor={goTo}
                onChat={(chat) => {
                  leave();
                  openChat(navigate, chat);
                }}
                onLeave={() => {
                  // A bot the person made is kept for their next task.
                  if (dressed.current) takeWhatsNewBot(userId);
                  leave();
                }}
                onStart={() => {
                  takeWhatsNewBot(userId);
                  leave();
                  startNewTask({ replace: false });
                }}
              />
            ) : (
              <WayUp
                opening={opening}
                step={step}
                inVersion1={inVersion1}
                returns={light === "itself"}
                botName={bot.name}
                onGo={goOn}
                onStep={goTo}
              />
            )}
          </Copy>
        )}
        {screen === "end" ? <MovedBoard /> : null}
        {step === "end" ? null : (
          <button type="button" className="whats-new-leave" onClick={leave}>
            Start working <kbd>esc</kbd>
          </button>
        )}
      </div>
    </main>
  );
}

/** Shows a chat in the tab it is open in. */
function openChat(
  navigate: UseNavigateResult<string>,
  { id, epicId, tabId }: OpenChat,
): void {
  activateTabIntent(
    navigate,
    openExactEpicTabIntent({
      epicId,
      tabId,
      name: undefined,
      focus: {
        focusedAt: Date.now(),
        focusArtifactId: id,
        focusAgentPublicId: undefined,
        focusThreadId: undefined,
        migrationSource: undefined,
      },
    }),
    undefined,
  );
}

/** What moves a window without a title bar. */
function DragEdge(): ReactNode {
  if (!isFramelessDesktop()) return null;
  return <div className="whats-new-drag" aria-hidden="true" />;
}

/** A bot always has a name: an emptied field is the first one again. */
function named(bot: WhatsNewBot): WhatsNewBot {
  return { ...bot, name: bot.name.trim() || DEFAULT_BOT_NAME };
}

function floorWords(floor: FloorIndex, opening: WhatsNewOpening): FloorWords {
  const { upgraded, fresh } = FLOORS[floor];
  return opening === "new" ? fresh : upgraded;
}

/** Nothing is said while the whole building is in view. */
type Screen = Exclude<TourStep, "lighting"> | "making";

function wordsOf(screen: Screen, opening: WhatsNewOpening): Words {
  if (screen === "intro") return INTRO[opening];
  if (screen === "end") return END;
  if (screen === "making") return MAKING;
  return floorWords(screen, opening);
}

/** A screen's words, over the controls in `children`. */
function Copy(props: {
  readonly screen: Screen;
  readonly opening: WhatsNewOpening;
  readonly inVersion1: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { screen, opening } = props;
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  useLayoutEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);
  const floor = typeof screen === "number" ? screen : null;
  const words = wordsOf(screen, opening);
  return (
    <section
      className={cn(
        "whats-new-copy",
        screen === "intro" && "whats-new-copy-big",
        floor !== null && "whats-new-copy-floor",
      )}
    >
      <div
        className="whats-new-telling"
        data-tells={props.inVersion1 ? "before" : "now"}
      >
        {floor === null || opening === "new" ? null : (
          <p className="whats-new-before">
            <b>In version 1</b> {FLOORS[floor].before}
          </p>
        )}
        <div className="whats-new-now">
          {floor === null ? null : (
            <span className="whats-new-label">{FLOORS[floor].label}</span>
          )}
          <h1 ref={headingRef} tabIndex={-1}>
            {words.heading}
          </h1>
          <p>{words.text}</p>
          {floor === null ? null : (
            <p className="whats-new-start-here">
              {floorWords(floor, opening).start}
            </p>
          )}
        </div>
      </div>
      {props.children}
    </section>
  );
}

/** The next button, beside the way to any floor. */
function WayUp(props: {
  readonly opening: WhatsNewOpening;
  readonly step: TourStep;
  readonly inVersion1: boolean;
  /** The next button is on its way back, after a light nobody pressed. */
  readonly returns: boolean;
  readonly botName: string;
  readonly onGo: () => void;
  readonly onStep: (step: TourStep) => void;
}): ReactNode {
  const { opening, step, onStep } = props;
  const floors = FLOORS_UP[opening];
  const floor = floorOf(step);
  /** A floor off the way up is seen from the last screen, and goes back there. */
  const aside = floor !== null && !floors.includes(floor);
  return (
    <div className="whats-new-way">
      <button
        type="button"
        className="whats-new-go"
        data-returns={props.returns ? "" : undefined}
        onClick={props.onGo}
      >
        {aside
          ? `Back to ${props.botName}`
          : goLabel(step, opening, props.inVersion1)}
      </button>
      {floor === null || aside ? null : (
        <Floors floors={floors} floor={floor} onFloor={onStep} />
      )}
      {step === "intro" && opening === "from-v1" ? (
        <button
          type="button"
          className="whats-new-quiet"
          onClick={() => onStep("end")}
        >
          See what moved
        </button>
      ) : null}
    </div>
  );
}

function goLabel(
  step: TourStep,
  opening: WhatsNewOpening,
  inVersion1: boolean,
): string {
  if (inVersion1) return "Turn on the light";
  if (step === "intro") return "Show me around";
  if (step === 5) return "Light it all up";
  // The lift is about to pass two floors.
  return opening === "new" && step === 2 ? "Up to the roof" : "Next floor";
}

/** Where the person is in the building, and a way to any other floor. */
function Floors(props: {
  readonly floors: readonly FloorIndex[];
  readonly floor: FloorIndex | null;
  readonly onFloor: (floor: FloorIndex) => void;
}): ReactNode {
  return (
    <nav className="whats-new-floors" aria-label="Floors">
      {props.floors.map((each, i) => (
        <button
          key={each}
          type="button"
          aria-label={`Floor ${String(i + 1)}, ${FLOORS[each].label}`}
          aria-current={each === props.floor ? "step" : undefined}
          onClick={() => props.onFloor(each)}
        />
      ))}
    </nav>
  );
}

type Row = readonly [subject: string, now: string];

const MOVED: readonly Row[] = [
  ["Agents and terminal agents", "Now bots, history kept"],
  ["MCP servers", "Settings › Connectors"],
  ["Layout", "Settings › Appearance"],
  ["Notifications and sounds", "Settings › Alerts"],
  ["Home tab", "Now the start page"],
];

/** Only for somebody whose saved mode it was. */
const PERMISSIONS_REMOVED: Row = [
  "Supervised and Auto-accept edits",
  "Replaced by Auto",
];

/** Only for somebody new, whose lift passes these floors. */
const FLOORS_PASSED: ReadonlyArray<
  readonly [floor: FloorIndex, about: string]
> = [
  [3, "Teach every bot at once"],
  [4, "One setup for all your computers"],
];

const ALSO: readonly Row[] = [
  ["Calls", "Talk to a bot"],
  ["Dashboard", "What each task delivered"],
  ["Move a task", "Hand it to a team"],
];

/** Changes to what somebody upgrading knows. */
const ALSO_NEW: readonly Row[] = [
  ...ALSO,
  ["Focused view", "Just the messages meant for you"],
  ["Workers", "Your bots in 3D, workers behind each"],
  ["Side tab view", "Bots listed under each task"],
];

function useMovedRows(): readonly Row[] {
  const permissionsRemoved = useSettingsStore(
    (state) => state.defaultPermissionWasRemoved,
  );
  return permissionsRemoved ? [...MOVED, PERMISSIONS_REMOVED] : MOVED;
}

const MOVED_TITLE = "Where things moved";

/** The billboard under the sign. A window too small for it has the list below. */
function MovedBoard(): ReactNode {
  return (
    <section className="whats-new-panel whats-new-board">
      <h2>{MOVED_TITLE}</h2>
      <Rows rows={useMovedRows()} />
    </section>
  );
}

/** The person's own bots, and the way back to them. */
function Waiting(props: {
  readonly own: readonly OpenChat[];
  readonly onChat: (chat: OpenChat) => void;
  readonly onLeave: () => void;
  readonly onMake: () => void;
}): ReactNode {
  return (
    <>
      {props.own.length === 0 ? null : (
        <ul className="whats-new-own">
          {props.own.map((chat) => (
            <li key={chat.id}>
              <button type="button" onClick={() => props.onChat(chat)}>
                <MascotFace look={chat.look} />
                <span>{chat.name}</span>
                <em aria-hidden="true">Open</em>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="whats-new-way">
        <button type="button" className="whats-new-go" onClick={props.onLeave}>
          Go to my tasks
        </button>
        <button
          type="button"
          className="whats-new-quiet"
          onClick={props.onMake}
        >
          Make a new bot
        </button>
      </div>
    </>
  );
}

function Making(props: {
  readonly bot: WhatsNewBot;
  readonly leaveLabel: string;
  readonly onBot: (bot: WhatsNewBot) => void;
  readonly onLeave: () => void;
  readonly onStart: () => void;
}): ReactNode {
  return (
    <>
      <WhatsNewMaker bot={props.bot} onBot={props.onBot} />
      <div className="whats-new-way">
        <button type="button" className="whats-new-go" onClick={props.onStart}>
          New task with {props.bot.name}
        </button>
        <button
          type="button"
          className="whats-new-quiet"
          onClick={props.onLeave}
        >
          {props.leaveLabel}
        </button>
      </div>
    </>
  );
}

/** The last screen: what the person can do next, over what is good to know. */
function End(props: {
  readonly opening: WhatsNewOpening;
  /** Whether a bot is being made, rather than the person's own ones shown. */
  readonly making: boolean;
  readonly bot: WhatsNewBot;
  readonly own: readonly OpenChat[];
  readonly onBot: (bot: WhatsNewBot) => void;
  readonly onMake: () => void;
  readonly onFloor: (floor: FloorIndex) => void;
  readonly onChat: (chat: OpenChat) => void;
  readonly onLeave: () => void;
  readonly onStart: () => void;
}): ReactNode {
  const { opening, onLeave } = props;
  const moved = useMovedRows();
  return (
    <>
      {props.making ? (
        <Making
          bot={props.bot}
          leaveLabel={
            opening === "new" ? "Look around first" : "Go to my tasks"
          }
          onBot={props.onBot}
          onLeave={onLeave}
          onStart={props.onStart}
        />
      ) : (
        <Waiting
          own={props.own}
          onChat={props.onChat}
          onLeave={onLeave}
          onMake={props.onMake}
        />
      )}
      <div className="whats-new-more">
        {opening === "from-v1" ? (
          <More title={MOVED_TITLE} open>
            <Rows rows={moved} />
          </More>
        ) : (
          <More title="Two more floors in the building" open>
            <ul className="whats-new-list">
              {FLOORS_PASSED.map(([floor, about]) => (
                <li key={floor}>
                  <button type="button" onClick={() => props.onFloor(floor)}>
                    {FLOORS[floor].label} <span>{about} ›</span>
                  </button>
                </li>
              ))}
            </ul>
          </More>
        )}
        <More title="More to try" open={false}>
          <Rows rows={opening === "new" ? ALSO : ALSO_NEW} />
        </More>
      </div>
    </>
  );
}

function More(props: {
  readonly title: string;
  /** Whether it is open at first. */
  readonly open: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <details name="whats-new-more" open={props.open}>
      <summary>{props.title}</summary>
      {props.children}
    </details>
  );
}

function Rows(props: { readonly rows: readonly Row[] }): ReactNode {
  return (
    <ul className="whats-new-list">
      {props.rows.map(([subject, now]) => (
        <li key={subject}>
          {subject} <span>{now}</span>
        </li>
      ))}
    </ul>
  );
}
