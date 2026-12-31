import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  useNavigate,
  useRouter,
  type UseNavigateResult,
} from "@tanstack/react-router";
import { toast } from "sonner";
import {
  FLOOR,
  floorOf,
  FLOORS_UP,
  isSetupStep,
  type FloorIndex,
  type SetupStep,
  type TourScene,
  type TourStep,
  type WhatsNewOpening,
} from "@/components/whats-new/building/scene";
import { escapeOwnedElsewhere } from "@/components/onboarding/guide-overlays";
import { WhatsNewGo } from "@/components/whats-new/whats-new-go";
import {
  WhatsNewLift,
  WhatsNewWhere,
} from "@/components/whats-new/whats-new-lift";
import { WhatsNewMaker } from "@/components/whats-new/whats-new-maker";
import { MascotFace } from "@/components/whats-new/mascot-face";
import { openChats, type OpenChat } from "@/components/whats-new/open-chats";
import { WhatsNewScene } from "@/components/whats-new/whats-new-scenes";
import { WhatsNewSetup } from "@/components/whats-new/whats-new-setup";
import { WhatsNewStage } from "@/components/whats-new/whats-new-stage";
import type { TourSetup } from "@/components/whats-new/tour-setup";
import {
  COMING_IN,
  END,
  FLOORS,
  INTRO,
  MAKING,
  SANDBOX_REPLY,
  SANDBOX_REQUEST,
  SANDBOXES_CLOSED,
  type FloorWords,
  type Words,
} from "@/components/whats-new/whats-new-words";
import { startNewTask } from "@/components/task-bots/new-conversation-actions";
import { useSandboxesAreClosed } from "@/hooks/whats-new/use-sandboxes-are-closed";
import { openingOnThisDevice } from "@/hooks/whats-new/use-whats-new-claim";
import { isFramelessDesktop } from "@/components/layout/header/title-bar-drag";
import { pickNeighborForClose } from "@/components/layout/tabs/use-neighbor-tab-picker";
import { keepNoticesAbove } from "@/components/ui/notice-clearance";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useOnboardingTourOpenStore } from "@/stores/onboarding/onboarding-tour-open-store";
import {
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
import { isSettingsPath } from "@/stores/tabs/kinds/settings";
import { tabResolveIntent } from "@/stores/tabs/registry";
import { getHeaderTabs } from "@/stores/tabs/use-header-tabs";
import {
  activateTabIntent,
  openExactEpicTabIntent,
} from "@/lib/tab-navigation";
import { LANDING_ROUTE } from "@/lib/routes";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import { cn } from "@/lib/utils";
import "@/styles/pixel-font.css";
import "./whats-new.css";

/** How long the whole building is in view, lit, before the last screen. */
const LIGHTING_MS = 3_000;
/** How long a floor is dark for somebody new, whose light needs no press. */
const DARK_MS = 1_300;

const ownsArrows = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest("[data-owns-arrows]") !== null;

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

interface TourInput {
  /** What is to be set up on the ground floor first; null when nothing is. */
  readonly setup: TourSetup | null;
  /** Whether the lift goes up afterwards, for somebody who hasn't been. */
  readonly rides: boolean;
}

type TourDestination = "app" | "new-task";

/** Where the person is in the building, and the ways on from there. */
interface Visit {
  /** The way up. The lit building is on the way to the end, not a stop. */
  readonly stops: readonly TourStep[];
  readonly step: TourStep;
  /** Where the step is on the way up; -1 while the building lights up. */
  readonly at: number;
  readonly floor: FloorIndex | null;
  /**
   * The light of the floor in view. Somebody upgrading turns each one on
   * themselves: only they know when they have read what version 1 did.
   */
  readonly lamp: boolean;
  /** The floors whose light has been on. */
  readonly lit: ReadonlySet<FloorIndex>;
  /** Counts the times a floor's picture was played again. */
  readonly round: number;
  /** The floor in view is playing again. */
  readonly again: boolean;
  readonly playAgain: () => void;
  /** Whether the message on the Sandboxes floor was sent. */
  readonly sent: boolean;
  readonly send: () => void;
  /** The way on sends that message first. */
  readonly sendsNext: boolean;
  /** The floor in view still shows version 1. */
  readonly inVersion1: boolean;
  readonly setLamp: (lamp: boolean) => void;
  readonly goTo: (step: TourStep) => void;
  readonly goOn: () => void;
  readonly goBack: () => void;
  readonly onBot: (bot: WhatsNewBot) => void;
  readonly leave: (destination: TourDestination) => void;
}

function stopsOf({ setup, rides }: TourInput): readonly TourStep[] {
  const toSetUp = setup === null ? [] : setup.steps;
  const floors = rides ? [...FLOORS_UP, "end" as const] : [];
  return ["intro", ...toSetUp, ...floors];
}

function useVisit(
  input: TourInput,
  opening: WhatsNewOpening,
  calm: boolean,
): Visit {
  const { setup, rides } = input;
  const userId = useAuthStore(accountUserId);
  const dressed = useRef(false);
  const stops = stopsOf(input);
  const [step, setStep] = useState<TourStep>(() => {
    const { progress } = useWhatsNewProgressStore.getState();
    const { stop } = whatsNewProgressFor(progress, userId);
    return setup === null && stop !== null ? stop : "intro";
  });
  const at = stops.indexOf(step);
  const floor = floorOf(step);
  /** Whoever comes back has seen the floors below. */
  const [lit, setLit] = useState<ReadonlySet<FloorIndex>>(
    () =>
      new Set(stops.slice(0, at).filter((stop) => typeof stop === "number")),
  );
  const [round, setRound] = useState(0);
  const [again, setAgain] = useState(false);
  /** Done for whoever comes back from past that floor, as its light is. */
  const [sent, setSent] = useState(() => lit.has(FLOOR.sandboxes));
  const lamp = floor !== null && lit.has(floor);
  const inVersion1 = floor !== null && opening === "from-v1" && !lamp;
  const sendsNext = floor === FLOOR.sandboxes && !inVersion1 && !sent;

  const setLamp = (on: boolean): void => {
    if (floor === null) return;
    if (floor === FLOOR.sandboxes) setSent(false);
    const next = new Set(lit);
    if (on) next.add(floor);
    else next.delete(floor);
    setLit(next);
  };
  /** The message can be sent before the floor's light has come on by itself. */
  const send = (): void => {
    if (!lamp) setLamp(true);
    setSent(true);
  };
  const close = (): void => {
    // Whoever only set up a computer has been on the tour before.
    if (!rides) return;
    leaveWhatsNew(userId);
    useWhatsNewStore.getState().close();
  };
  const goTo = (next: TourStep): void => {
    if (next === step) return;
    setAgain(false);
    if (next === "end" && at >= 0 && floor !== null && !calm) {
      setStep("lighting");
      return;
    }
    if (isSetupStep(next)) setup?.onStep(next);
    else if (next !== "intro" && next !== "lighting") {
      // The setup is behind whoever rides up, also if the app quits on the way.
      setup?.onDone();
      visitWhatsNewStop(userId, next);
    }
    setStep(next);
  };
  const goOn = (): void => {
    if (inVersion1) {
      setLamp(true);
      return;
    }
    if (sendsNext) {
      send();
      return;
    }
    if (at < stops.length - 1) {
      goTo(at < 0 ? "end" : stops[at + 1]);
      return;
    }
    setup?.onDone();
    close();
  };

  const arrive = useEffectEvent(() => goTo("end"));
  useEffect(() => {
    if (step !== "lighting") return;
    const timer = window.setTimeout(arrive, LIGHTING_MS);
    return () => window.clearTimeout(timer);
  }, [step]);
  useEffect(() => {
    if (floor === null || opening === "from-v1") return;
    const timer = window.setTimeout(
      () => setLit((was) => (was.has(floor) ? was : new Set(was).add(floor))),
      calm ? 0 : DARK_MS,
    );
    return () => window.clearTimeout(timer);
  }, [floor, opening, calm]);

  return {
    stops,
    step,
    at,
    floor,
    lamp,
    lit,
    round,
    again,
    sent,
    send,
    sendsNext,
    playAgain: () => {
      setLamp(true);
      setAgain(true);
      setRound(round + 1);
    },
    inVersion1,
    setLamp,
    goTo,
    goOn,
    goBack: () => goTo(at < 0 ? "end" : stops[at - 1]),
    onBot: (next) => {
      dressed.current = true;
      changeWhatsNewBot(userId, next);
    },
    leave: (destination) => {
      if (step === "end" && (dressed.current || destination === "new-task")) {
        takeWhatsNewBot(userId);
      }
      if (step === "intro" || isSetupStep(step)) setup?.onSkip(step);
      close();
      if (rides && step !== "end") {
        toast("Open the tour again in Settings › Getting started.");
      }
    },
  };
}

/**
 * Holds the notices that would float over the tour, and the cards about a
 * missing computer, which the tour doesn't need.
 */
function useTourOnScreen(): void {
  const setTourOpen = useOnboardingTourOpenStore((state) => state.setOpen);
  const setDrawn = useWhatsNewStore((state) => state.setDrawn);
  useEffect(() => {
    setTourOpen(true);
    setDrawn(true);
    return () => {
      setTourOpen(false);
      setDrawn(false);
    };
  }, [setTourOpen, setDrawn]);
}

function useVisitKeys(
  rootRef: RefObject<HTMLElement | null>,
  { step, goOn, goBack, leave }: Visit,
  /** Closes the building that is up over a small window; null when none is. */
  closeLift: (() => void) | null,
): void {
  const onArrow = (event: KeyboardEvent): void => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    if (ownsArrows(event.target) || step === "lighting") return;
    if (event.key === "ArrowRight" && step !== "end") {
      event.preventDefault();
      goOn();
    }
    if (event.key === "ArrowLeft" && step !== "intro") {
      event.preventDefault();
      goBack();
    }
  };
  const isOurs = (event: KeyboardEvent): boolean =>
    !event.defaultPrevented &&
    !event.isComposing &&
    !focusIsOutside(rootRef.current);
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (isOurs(event)) onArrow(event);
  });
  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || !isOurs(event)) return;
    // A list or a menu that is open over the setup closes first.
    if (isSetupStep(step) && escapeOwnedElsewhere([rootRef.current])) return;
    event.preventDefault();
    if (closeLift === null) leave("app");
    else closeLift();
  });
  useEffect(() => {
    const key = (event: KeyboardEvent): void => onKey(event);
    // Ahead of the dialog the tour can be in, which would close at any Escape.
    const escape = (event: KeyboardEvent): void => onEscape(event);
    window.addEventListener("keydown", key);
    window.addEventListener("keydown", escape, { capture: true });
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("keydown", escape, { capture: true });
    };
  }, []);
}

/**
 * Keeps the second press of a double click from what the first one brought
 * under the pointer with another screen.
 */
function useStrayPressGuard(screen: string): (event: MouseEvent) => void {
  const firstPressOnRef = useRef(screen);
  return (event) => {
    if (event.detail < 2) firstPressOnRef.current = screen;
    else if (firstPressOnRef.current !== screen) event.stopPropagation();
  };
}

/**
 * The What's new tour: a building the person rides up, a floor per subject.
 * A floor is dark at first, with what version 1 already did for somebody who
 * used it, and its light turns that into 2.0.
 */
export function WhatsNewPage(props: TourInput): ReactNode {
  const { setup } = props;
  const userId = useAuthStore(accountUserId);
  const saved = useWhatsNewProgressStore((state) => state.progress);
  const progress = whatsNewProgressFor(saved, userId);
  /** As it is when the tour opens: a late answer never changes one in view. */
  const [opening] = useState(() => progress.opening ?? openingOnThisDevice());
  const { bot } = progress;
  const [calm] = useState(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [own] = useState(() => (opening === "from-v1" ? openChats() : []));
  /** The last screen's bot maker: all of it for somebody new, else on request. */
  const [making, setMaking] = useState(opening === "new");
  const rootRef = useRef<HTMLElement | null>(null);
  const visit = useVisit(props, opening, calm);
  const [liftOpen, setLiftOpen] = useState(false);
  // Asked once for the whole tour, not by each screen. A set-up without the
  // tour has no floors to ask for.
  const sandboxesClosed = useSandboxesAreClosed(props.rides);
  useTourOnScreen();
  useVisitKeys(rootRef, visit, liftOpen ? () => setLiftOpen(false) : null);
  const { step, floor } = visit;
  const guardStrayPress = useStrayPressGuard([step, making, liftOpen].join());
  const settingUp =
    setup !== null && isSetupStep(step) ? { setup, step } : null;
  const scene = sceneOf(visit, setup, {
    opening,
    look: bot.look,
    friends: making ? [] : own.map(({ look }) => look),
    making,
  });
  const where = (
    <WhatsNewWhere step={step} open={liftOpen} onOpen={setLiftOpen} />
  );
  return (
    <main
      ref={rootRef}
      className="whats-new"
      data-step={step}
      onClickCapture={guardStrayPress}
      aria-label={
        opening === "new" ? "A tour of Traycer" : "What's new in Traycer 2.0"
      }
    >
      <WhatsNewStage
        scene={scene}
        calm={calm}
        onPhone={floor === FLOOR.calls ? visit.playAgain : null}
      />
      <DragEdge />
      <div className="whats-new-content">
        {settingUp === null ? null : (
          <WhatsNewSetup
            key={`setup-${settingUp.step}`}
            setup={settingUp.setup}
            step={settingUp.step}
            goLabel={goLabelInSetup(visit.stops[visit.at + 1])}
            onGo={visit.goOn}
            nav={where}
          />
        )}
        <FloorPicture
          visit={visit}
          opening={opening}
          calm={calm}
          bot={bot}
          own={own}
        />
        {visit.stops.includes(step) && step !== "intro" && step !== "end" ? (
          <WhatsNewLift
            stops={visit.stops}
            step={step}
            lit={visit.lit}
            opening={opening}
            open={liftOpen}
            onOpen={setLiftOpen}
            onGo={visit.goTo}
          />
        ) : null}
        <Telling
          visit={visit}
          where={where}
          opening={opening}
          bot={bot}
          own={own}
          making={making}
          sandboxesClosed={sandboxesClosed}
          onMake={() => setMaking(true)}
        />
        <Leave visit={visit} />
      </div>
    </main>
  );
}

/** What the building shows of a visit. */
function sceneOf(
  { step, lamp, round, sent }: Visit,
  setup: TourSetup | null,
  shown: Pick<TourScene, "opening" | "look" | "friends" | "making">,
): TourScene {
  const crew = setup?.crew ?? [];
  return {
    ...shown,
    step,
    // The agents that are on light the ground floor.
    lamp: isSetupStep(step) ? crew.length > 0 : lamp,
    round,
    sent,
    crew,
    boxes: setup?.boxes ?? 0,
  };
}

function FloorPicture(props: {
  readonly visit: Visit;
  readonly opening: WhatsNewOpening;
  readonly calm: boolean;
  readonly bot: WhatsNewBot;
  readonly own: readonly OpenChat[];
}): ReactNode {
  const { visit, opening, calm, bot, own } = props;
  const { floor, lamp, round } = visit;
  if (floor === null) return null;
  const played = lamp && !visit.again;
  return (
    <WhatsNewScene
      key={`scene-${String(floor)}-${String(round)}`}
      floor={floor}
      lamp={lamp}
      bot={bot}
      own={own}
      onLamp={opening === "from-v1" ? visit.setLamp : null}
      played={played}
      onReplay={calm ? null : visit.playAgain}
      sent={visit.sent}
      onSend={visit.send}
    />
  );
}

/** The words of any screen that isn't the setup's, and its controls. */
function Telling(props: {
  readonly visit: Visit;
  /** Leads to the other floors. */
  readonly where: ReactNode;
  readonly opening: WhatsNewOpening;
  readonly bot: WhatsNewBot;
  readonly own: readonly OpenChat[];
  readonly making: boolean;
  readonly sandboxesClosed: boolean;
  readonly onMake: () => void;
}): ReactNode {
  const { visit, opening, bot, own, making } = props;
  const { step, leave } = visit;
  const navigate = useNavigate();
  const router = useRouter();
  const screen = step === "end" && making ? "making" : step;
  if (screen === "lighting" || isSetupStep(screen)) return null;
  const setsUp = visit.stops.some(isSetupStep);
  /** To the app itself, also when the tour was opened from Settings. */
  const leaveForApp = (destination: TourDestination): void => {
    leave(destination);
    closeSystemOverlay();
  };
  return (
    <>
      <Copy
        key={`words-${String(screen)}`}
        screen={screen}
        opening={opening}
        inVersion1={visit.inVersion1}
        setsUp={setsUp}
        sandboxesClosed={props.sandboxesClosed}
      >
        {step === "end" ? (
          <End
            opening={opening}
            making={making}
            bot={bot}
            own={own}
            onBot={visit.onBot}
            onMake={props.onMake}
            onChat={(chat) => {
              leaveForApp("app");
              openChat(navigate, chat);
            }}
            onLeave={() => {
              leaveForApp("app");
              if (isSettingsPath(router.state.location.pathname)) {
                leaveSettingsPage(navigate);
              }
            }}
            onStart={() => {
              leaveForApp("new-task");
              startNewTask({ replace: false });
            }}
          />
        ) : (
          <WayUp
            visit={visit}
            where={props.where}
            opening={opening}
            setsUp={setsUp}
          />
        )}
      </Copy>
      {screen === "end" ? <MovedBoard /> : null}
    </>
  );
}

/** The way out, on every screen without one of its own. */
function Leave(props: { readonly visit: Visit }): ReactNode {
  const { stops, step, at, leave } = props.visit;
  const goLeaves = isSetupStep(step) && at === stops.length - 1;
  if (step === "end" || goLeaves) return null;
  return (
    <button
      type="button"
      className="whats-new-leave"
      onClick={() => leave("app")}
    >
      Start working <kbd>esc</kbd>
    </button>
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

/** On a phone, and as a tab, Settings is a page of its own, not a window over one. */
function leaveSettingsPage(navigate: UseNavigateResult<string>): void {
  const settings = getHeaderTabs().find(({ kind }) => kind === "settings");
  if (settings === undefined) {
    void navigate(LANDING_ROUTE);
    return;
  }
  // The start route would show the tab that is active: Settings.
  const last = pickNeighborForClose(settings);
  if (last === null) startNewTask({ replace: false });
  else activateTabIntent(navigate, tabResolveIntent(last), undefined);
}

/** What moves a window without a title bar. */
function DragEdge(): ReactNode {
  if (!isFramelessDesktop()) return null;
  return <div className="whats-new-drag" aria-hidden="true" />;
}

function floorWords(
  floor: FloorIndex,
  opening: WhatsNewOpening,
  sandboxesClosed: boolean,
): FloorWords {
  if (floor === FLOOR.sandboxes && sandboxesClosed) return SANDBOXES_CLOSED;
  const { upgraded, fresh } = FLOORS[floor];
  return opening === "new" ? fresh : upgraded;
}

/** Nothing is said while the whole building is in view. */
type Screen = Exclude<TourStep, "lighting" | SetupStep> | "making";

function wordsOf(
  screen: Screen,
  opening: WhatsNewOpening,
  setsUp: boolean,
  sandboxesClosed: boolean,
): Words {
  if (screen === "intro") {
    return setsUp && opening === "new" ? COMING_IN : INTRO[opening];
  }
  if (screen === "end") return END;
  if (screen === "making") return MAKING;
  return floorWords(screen, opening, sandboxesClosed);
}

/** A screen's words, over the controls in `children`. */
function Copy(props: {
  readonly screen: Screen;
  readonly opening: WhatsNewOpening;
  readonly inVersion1: boolean;
  readonly setsUp: boolean;
  readonly sandboxesClosed: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { screen, opening } = props;
  const focusRef = useRef<HTMLParagraphElement | HTMLHeadingElement | null>(
    null,
  );
  useLayoutEffect(() => {
    focusRef.current?.focus({ preventScroll: true });
  }, [props.inVersion1]);
  const floor = typeof screen === "number" ? screen : null;
  const words = wordsOf(screen, opening, props.setsUp, props.sandboxesClosed);
  return (
    <section
      ref={keepNoticesAbove}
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
          <p
            className="whats-new-before"
            inert={!props.inVersion1}
            tabIndex={-1}
            ref={props.inVersion1 ? focusRef : null}
          >
            <b>In version 1</b> {FLOORS[floor].before}
          </p>
        )}
        <div className="whats-new-now" inert={props.inVersion1}>
          {floor === null ? null : (
            <span className="whats-new-label">{FLOORS[floor].label}</span>
          )}
          <h1 ref={props.inVersion1 ? null : focusRef} tabIndex={-1}>
            {words.heading}
          </h1>
          <p>{words.text}</p>
          {floor === null ? null : (
            <p className="whats-new-start-here">
              {floorWords(floor, opening, props.sandboxesClosed).start}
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
  readonly visit: Visit;
  readonly where: ReactNode;
  readonly opening: WhatsNewOpening;
  /** Whether the setup comes next. */
  readonly setsUp: boolean;
}): ReactNode {
  const { visit, opening, setsUp } = props;
  const { step, floor, inVersion1, sendsNext } = visit;
  return (
    <div className="whats-new-way">
      <WhatsNewGo
        label={goLabel(step, { inVersion1, sendsNext, setsUp })}
        passes={false}
        onGo={visit.goOn}
      />
      {floor === null ? null : props.where}
      {floor === FLOOR.sandboxes ? (
        <p role="status" className="sr-only">
          {visit.sent
            ? `You: ${SANDBOX_REQUEST} Your bot: ${SANDBOX_REPLY}`
            : null}
        </p>
      ) : null}
      {step === "intro" && opening === "from-v1" && !setsUp ? (
        <button
          type="button"
          className="whats-new-quiet"
          onClick={() => visit.goTo("end")}
        >
          See what moved
        </button>
      ) : null}
    </div>
  );
}

function goLabelInSetup(next: TourStep | undefined): string {
  if (next === undefined) return "Start working";
  return isSetupStep(next) ? "Next" : "See what bots do";
}

function goLabel(
  step: TourStep,
  way: {
    readonly inVersion1: boolean;
    readonly sendsNext: boolean;
    readonly setsUp: boolean;
  },
): string {
  const { inVersion1, sendsNext, setsUp } = way;
  if (inVersion1) return "Turn on the light";
  if (sendsNext) return "Send it to the cloud";
  if (step === "intro") return setsUp ? "Come in" : "Show me around";
  return step === FLOOR.sandboxes ? "Finish" : "Next";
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

interface Extra {
  readonly name: string;
  readonly what: string;
  /** Where the person finds it in the app. */
  readonly where: string;
}

const ALSO: readonly Extra[] = [
  {
    name: "Dashboard",
    what: "See the pull requests, reviews and answers a task has delivered.",
    where: "Task menu › Dashboard",
  },
  {
    name: "Move a task",
    what: "Give a task to your team, with its bots and history.",
    where: "History › a task’s menu › Move to…",
  },
];

/** Changes to what somebody upgrading knows. */
const ALSO_NEW: readonly Extra[] = [
  ...ALSO,
  {
    name: "Focused view",
    what: "Read what your bot says to you. Its steps stay one press away.",
    where: "The eye in a chat",
  },
  {
    name: "Workers",
    what: "Bots can start helpers of their own. See who is working for whom, in 3D.",
    where: "Task menu › Workers",
  },
  {
    name: "Side tab view",
    what: "See every open task’s bots beside your tabs, and which ones need you.",
    where: "Settings › Appearance › Layout",
  },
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
      <p className="whats-new-asks">
        <MascotFace look={props.bot.look} />
        <span>What should I work on first?</span>
      </p>
      <div className="whats-new-way">
        <button type="button" className="whats-new-go" onClick={props.onStart}>
          Give it a task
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
          <section>
            <h2>{MOVED_TITLE}</h2>
            <Rows rows={moved} />
          </section>
        ) : null}
        <section>
          <h2>More to try</h2>
          <ul className="whats-new-extras">
            {(opening === "new" ? ALSO : ALSO_NEW).map((extra) => (
              <li key={extra.name}>
                <b>{extra.name}</b> <small>{extra.where}</small>
                <p>{extra.what}</p>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </>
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
