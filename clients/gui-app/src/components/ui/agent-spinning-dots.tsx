import {
  useCallback,
  useLayoutEffect,
  useRef,
  type CSSProperties,
} from "react";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import {
  STATUS_ANIMATION_PULSE_CADENCE_MS,
  STATUS_ANIMATION_SMOOTH_CADENCE_MS,
  statusAnimationElapsedMs,
  subscribeStatusAnimation,
  useStatusAnimation,
} from "@/lib/animation/status-animation-clock";
import { cn } from "@/lib/utils";
import type { AgentSpinnerVariant } from "@/components/ui/agent-spinner-variant";

interface AgentSpinnerPreset {
  readonly frames: readonly string[];
  readonly intervalMs: number;
  readonly widthCh: number;
}

type AgentSpinnerPresets = {
  readonly [
    Variant in Exclude<AgentSpinnerVariant, "typing" | "ring">
  ]: AgentSpinnerPreset;
};

const AGENT_SPINNER_PRESETS: AgentSpinnerPresets = {
  dots: {
    frames: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
    intervalMs: 80,
    widthCh: 1,
  },
  dots2: {
    frames: ["⣾", "⣽", "⣻", "⢿", "⡿", "⣟", "⣯", "⣷"],
    intervalMs: 80,
    widthCh: 1,
  },
  dots3: {
    frames: ["⠋", "⠙", "⠚", "⠞", "⠖", "⠦", "⠴", "⠲", "⠳", "⠓"],
    intervalMs: 80,
    widthCh: 1,
  },
  dots4: {
    frames: [
      "⠄",
      "⠆",
      "⠇",
      "⠋",
      "⠙",
      "⠸",
      "⠰",
      "⠠",
      "⠰",
      "⠸",
      "⠙",
      "⠋",
      "⠇",
      "⠆",
    ],
    intervalMs: 80,
    widthCh: 1,
  },
  dots5: {
    frames: [
      "⠋",
      "⠙",
      "⠚",
      "⠒",
      "⠂",
      "⠂",
      "⠒",
      "⠲",
      "⠴",
      "⠦",
      "⠖",
      "⠒",
      "⠐",
      "⠐",
      "⠒",
      "⠓",
      "⠋",
    ],
    intervalMs: 80,
    widthCh: 1,
  },
  dots6: {
    frames: [
      "⠁",
      "⠉",
      "⠙",
      "⠚",
      "⠒",
      "⠂",
      "⠂",
      "⠒",
      "⠲",
      "⠴",
      "⠤",
      "⠄",
      "⠄",
      "⠤",
      "⠴",
      "⠲",
      "⠒",
      "⠂",
      "⠂",
      "⠒",
      "⠚",
      "⠙",
      "⠉",
      "⠁",
    ],
    intervalMs: 80,
    widthCh: 1,
  },
  dots7: {
    frames: [
      "⠈",
      "⠉",
      "⠋",
      "⠓",
      "⠒",
      "⠐",
      "⠐",
      "⠒",
      "⠖",
      "⠦",
      "⠤",
      "⠠",
      "⠠",
      "⠤",
      "⠦",
      "⠖",
      "⠒",
      "⠐",
      "⠐",
      "⠒",
      "⠓",
      "⠋",
      "⠉",
      "⠈",
    ],
    intervalMs: 80,
    widthCh: 1,
  },
  dots8: {
    frames: [
      "⠁",
      "⠁",
      "⠉",
      "⠙",
      "⠚",
      "⠒",
      "⠂",
      "⠂",
      "⠒",
      "⠲",
      "⠴",
      "⠤",
      "⠄",
      "⠄",
      "⠤",
      "⠠",
      "⠠",
      "⠤",
      "⠦",
      "⠖",
      "⠒",
      "⠐",
      "⠐",
      "⠒",
      "⠓",
      "⠋",
      "⠉",
      "⠈",
      "⠈",
    ],
    intervalMs: 80,
    widthCh: 1,
  },
  dots9: {
    frames: ["⢹", "⢺", "⢼", "⣸", "⣇", "⡧", "⡗", "⡏"],
    intervalMs: 80,
    widthCh: 1,
  },
  dots10: {
    frames: ["⢄", "⢂", "⢁", "⡁", "⡈", "⡐", "⡠"],
    intervalMs: 80,
    widthCh: 1,
  },
  dots11: {
    frames: ["⠁", "⠂", "⠄", "⡀", "⢀", "⠠", "⠐", "⠈"],
    intervalMs: 100,
    widthCh: 1,
  },
  dots12: {
    frames: [
      "⢀⠀",
      "⡀⠀",
      "⠄⠀",
      "⢂⠀",
      "⡂⠀",
      "⠅⠀",
      "⢃⠀",
      "⡃⠀",
      "⠍⠀",
      "⢋⠀",
      "⡋⠀",
      "⠍⠁",
      "⢋⠁",
      "⡋⠁",
      "⠍⠉",
      "⠋⠉",
      "⠋⠉",
      "⠉⠙",
      "⠉⠙",
      "⠉⠩",
      "⠈⢙",
      "⠈⡙",
      "⢈⠩",
      "⡀⢙",
      "⠄⡙",
      "⢂⠩",
      "⡂⢘",
      "⠅⡘",
      "⢃⠨",
      "⡃⢐",
      "⠍⡐",
      "⢋⠠",
      "⡋⢀",
      "⠍⡁",
      "⢋⠁",
      "⡋⠁",
      "⠍⠉",
      "⠋⠉",
      "⠋⠉",
      "⠉⠙",
      "⠉⠙",
      "⠉⠩",
      "⠈⢙",
      "⠈⡙",
      "⠈⠩",
      "⠀⢙",
      "⠀⡙",
      "⠀⠩",
      "⠀⢘",
      "⠀⡘",
      "⠀⠨",
      "⠀⢐",
      "⠀⡐",
      "⠀⠠",
      "⠀⢀",
      "⠀⡀",
    ],
    intervalMs: 80,
    widthCh: 2,
  },
  dots13: {
    frames: ["⣼", "⣹", "⢻", "⠿", "⡟", "⣏", "⣧", "⣶"],
    intervalMs: 80,
    widthCh: 1,
  },
  dots14: {
    frames: [
      "⠉⠉",
      "⠈⠙",
      "⠀⠹",
      "⠀⢸",
      "⠀⣰",
      "⢀⣠",
      "⣀⣀",
      "⣄⡀",
      "⣆⠀",
      "⡇⠀",
      "⠏⠀",
      "⠋⠁",
    ],
    intervalMs: 80,
    widthCh: 2,
  },
  sand: {
    frames: [
      "⠁",
      "⠂",
      "⠄",
      "⡀",
      "⡈",
      "⡐",
      "⡠",
      "⣀",
      "⣁",
      "⣂",
      "⣄",
      "⣌",
      "⣔",
      "⣤",
      "⣥",
      "⣦",
      "⣮",
      "⣶",
      "⣷",
      "⣿",
      "⡿",
      "⠿",
      "⢟",
      "⠟",
      "⡛",
      "⠛",
      "⠫",
      "⢋",
      "⠋",
      "⠍",
      "⡉",
      "⠉",
      "⠑",
      "⠡",
      "⢁",
    ],
    intervalMs: 80,
    widthCh: 1,
  },
  dots_circle: {
    frames: ["⢎ ", "⠎⠁", "⠊⠑", "⠈⠱", " ⡱", "⢀⡰", "⢄⡠", "⢆⡀"],
    intervalMs: 80,
    widthCh: 2,
  },
  wave: {
    frames: ["⠁⠂⠄⡀", "⠂⠄⡀⢀", "⠄⡀⢀⠠", "⡀⢀⠠⠐", "⢀⠠⠐⠈", "⠠⠐⠈⠁", "⠐⠈⠁⠂", "⠈⠁⠂⠄"],
    intervalMs: 100,
    widthCh: 4,
  },
  scan: {
    frames: [
      "⠀⠀⠀⠀",
      "⡇⠀⠀⠀",
      "⣿⠀⠀⠀",
      "⢸⡇⠀⠀",
      "⠀⣿⠀⠀",
      "⠀⢸⡇⠀",
      "⠀⠀⣿⠀",
      "⠀⠀⢸⡇",
      "⠀⠀⠀⣿",
      "⠀⠀⠀⢸",
    ],
    intervalMs: 70,
    widthCh: 4,
  },
  rain: {
    frames: [
      "⢁⠂⠔⠈",
      "⠂⠌⡠⠐",
      "⠄⡐⢀⠡",
      "⡈⠠⠀⢂",
      "⠐⢀⠁⠄",
      "⠠⠁⠊⡀",
      "⢁⠂⠔⠈",
      "⠂⠌⡠⠐",
      "⠄⡐⢀⠡",
      "⡈⠠⠀⢂",
      "⠐⢀⠁⠄",
      "⠠⠁⠊⡀",
    ],
    intervalMs: 100,
    widthCh: 4,
  },
  pulse: {
    frames: ["⠀⠶⠀", "⠰⣿⠆", "⢾⣉⡷", "⣏⠀⣹", "⡁⠀⢈"],
    intervalMs: 180,
    widthCh: 3,
  },
  snake: {
    frames: [
      "⣁⡀",
      "⣉⠀",
      "⡉⠁",
      "⠉⠉",
      "⠈⠙",
      "⠀⠛",
      "⠐⠚",
      "⠒⠒",
      "⠖⠂",
      "⠶⠀",
      "⠦⠄",
      "⠤⠤",
      "⠠⢤",
      "⠀⣤",
      "⢀⣠",
      "⣀⣀",
    ],
    intervalMs: 80,
    widthCh: 2,
  },
  sparkle: {
    frames: ["⡡⠊⢔⠡", "⠊⡰⡡⡘", "⢔⢅⠈⢢", "⡁⢂⠆⡍", "⢔⠨⢑⢐", "⠨⡑⡠⠊"],
    intervalMs: 150,
    widthCh: 4,
  },
  cascade: {
    frames: [
      "⠀⠀⠀⠀",
      "⠀⠀⠀⠀",
      "⠁⠀⠀⠀",
      "⠋⠀⠀⠀",
      "⠞⠁⠀⠀",
      "⡴⠋⠀⠀",
      "⣠⠞⠁⠀",
      "⢀⡴⠋⠀",
      "⠀⣠⠞⠁",
      "⠀⢀⡴⠋",
      "⠀⠀⣠⠞",
      "⠀⠀⢀⡴",
      "⠀⠀⠀⣠",
      "⠀⠀⠀⢀",
    ],
    intervalMs: 60,
    widthCh: 4,
  },
  columns: {
    frames: [
      "⡀⠀⠀",
      "⡄⠀⠀",
      "⡆⠀⠀",
      "⡇⠀⠀",
      "⣇⠀⠀",
      "⣧⠀⠀",
      "⣷⠀⠀",
      "⣿⠀⠀",
      "⣿⡀⠀",
      "⣿⡄⠀",
      "⣿⡆⠀",
      "⣿⡇⠀",
      "⣿⣇⠀",
      "⣿⣧⠀",
      "⣿⣷⠀",
      "⣿⣿⠀",
      "⣿⣿⡀",
      "⣿⣿⡄",
      "⣿⣿⡆",
      "⣿⣿⡇",
      "⣿⣿⣇",
      "⣿⣿⣧",
      "⣿⣿⣷",
      "⣿⣿⣿",
      "⣿⣿⣿",
      "⠀⠀⠀",
    ],
    intervalMs: 60,
    widthCh: 3,
  },
  orbit: {
    frames: ["⠃", "⠉", "⠘", "⠰", "⢠", "⣀", "⡄", "⠆"],
    intervalMs: 100,
    widthCh: 1,
  },
  breathe: {
    frames: [
      "⠀",
      "⠂",
      "⠌",
      "⡑",
      "⢕",
      "⢝",
      "⣫",
      "⣟",
      "⣿",
      "⣟",
      "⣫",
      "⢝",
      "⢕",
      "⡑",
      "⠌",
      "⠂",
      "⠀",
    ],
    intervalMs: 100,
    widthCh: 1,
  },
  waverows: {
    frames: [
      "⠖⠉⠉⠑",
      "⡠⠖⠉⠉",
      "⣠⡠⠖⠉",
      "⣄⣠⡠⠖",
      "⠢⣄⣠⡠",
      "⠙⠢⣄⣠",
      "⠉⠙⠢⣄",
      "⠊⠉⠙⠢",
      "⠜⠊⠉⠙",
      "⡤⠜⠊⠉",
      "⣀⡤⠜⠊",
      "⢤⣀⡤⠜",
      "⠣⢤⣀⡤",
      "⠑⠣⢤⣀",
      "⠉⠑⠣⢤",
      "⠋⠉⠑⠣",
    ],
    intervalMs: 90,
    widthCh: 4,
  },
  checkerboard: {
    frames: ["⢕⢕⢕", "⡪⡪⡪", "⢊⠔⡡", "⡡⢊⠔"],
    intervalMs: 250,
    widthCh: 3,
  },
  helix: {
    frames: [
      "⢌⣉⢎⣉",
      "⣉⡱⣉⡱",
      "⣉⢎⣉⢎",
      "⡱⣉⡱⣉",
      "⢎⣉⢎⣉",
      "⣉⡱⣉⡱",
      "⣉⢎⣉⢎",
      "⡱⣉⡱⣉",
      "⢎⣉⢎⣉",
      "⣉⡱⣉⡱",
      "⣉⢎⣉⢎",
      "⡱⣉⡱⣉",
      "⢎⣉⢎⣉",
      "⣉⡱⣉⡱",
      "⣉⢎⣉⢎",
      "⡱⣉⡱⣉",
    ],
    intervalMs: 80,
    widthCh: 4,
  },
  fillsweep: {
    frames: ["⣀⣀", "⣤⣤", "⣶⣶", "⣿⣿", "⣿⣿", "⣿⣿", "⣶⣶", "⣤⣤", "⣀⣀", "⠀⠀", "⠀⠀"],
    intervalMs: 100,
    widthCh: 2,
  },
  diagswipe: {
    frames: [
      "⠁⠀",
      "⠋⠀",
      "⠟⠁",
      "⡿⠋",
      "⣿⠟",
      "⣿⡿",
      "⣿⣿",
      "⣿⣿",
      "⣾⣿",
      "⣴⣿",
      "⣠⣾",
      "⢀⣴",
      "⠀⣠",
      "⠀⢀",
      "⠀⠀",
      "⠀⠀",
    ],
    intervalMs: 60,
    widthCh: 2,
  },
  infinity: {
    frames: [
      "⢎⡱⣉⠆",
      "⢎⡱⣈⠆",
      "⢎⡱⣀⠆",
      "⢎⡱⣀⠄",
      "⢎⡱⣀ ",
      "⢎⡱⡀ ",
      "⢎⡱ ",
      "⢎⡱ ",
      "⢎⡡ ",
      "⢎⡠ ",
      "⢆⡠ ",
      "⢄⡠ ",
      "⢀⡠ ",
      " ⡠ ",
      " ⠠ ",
      " ⠰ ",
      " ⠐ ",
      " ⠐⠁ ",
      " ⠐⠉ ",
      " ⠐⠉⠂",
      " ⠐⠉⠆",
      " ⠐⢉⠆",
      " ⠐⣉⠆",
      " ⠰⣉⠆",
      " ⠰⣉⠆",
      " ⠱⣉⠆",
      "⠈⠱⣉⠆",
      "⠊⠱⣉⠆",
      "⠎⠱⣉⠆",
      "⢎⠱⣉⠆",
      "⢎⡱⣉⠆",
      "⢎⡱⣉⠆",
    ],
    intervalMs: 60,
    widthCh: 4,
  },
  // Not a spinner: a cursor-style blink for the "blocked, awaiting your
  // approval" state. Motion absence (vs the busy braille spin) + the terminal
  // cursor idiom reads as "your move" rather than "working".
  waiting: {
    frames: ["⠶"],
    intervalMs: 530,
    widthCh: 1,
  },
  // Fixed six-dot braille cell: exactly the same 3 × 2 glyph geometry as the
  // animated spinner, but with no frame cycling. Used for notification state.
  static: {
    frames: ["⠿"],
    intervalMs: 0,
    widthCh: 1,
  },
};

export interface AgentSpinningDotsProps {
  readonly animationOrigin?: number;
  readonly className: string | undefined;
  readonly testId: string | undefined;
  readonly variant: AgentSpinnerVariant | undefined;
  /**
   * The spinner INHERITS its colour by default - it is punctuation inside a
   * line of text, and the sentence around it has already chosen one. `muted`
   * is the one exception worth naming: a spinner beside a quiet label, which
   * 60-odd call sites were writing as `className="text-muted-foreground"`
   * before this prop existed. Optional, unlike the props above, because every
   * one of the ~286 call sites would otherwise have to say `tone={undefined}`
   * to express the default it already gets.
   */
  readonly tone?: "inherit" | "muted";
  /**
   * The `typing` dots' faintest opacity, at the bottom of their pulse and as
   * they stand when motion is reduced (0.3 and 0.6 otherwise). For a line
   * whose dots must keep a contrast floor; ignored by the other variants.
   */
  readonly restOpacity?: number;
}

const SPINNER_TONE: Record<"inherit" | "muted", string> = {
  inherit: "text-current",
  muted: "text-muted-foreground",
};

const WORKING_DOTS_CYCLE_MS = 1400;
const WORKING_DOTS_STAGGER_MS = 200;
/** Fraction of the cycle spent rising and falling; the rest is rest. */
const WORKING_DOTS_ACTIVE_FRACTION = 0.8;
const WORKING_DOTS_REST_OPACITY = 0.3;

function easeInOut(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) * (-2 * t + 2)) / 2;
}

/** 0 at rest, 1 at the top of the bounce, eased, per dot. */
function dotLift(elapsedMs: number, index: number): number {
  const shifted = elapsedMs - index * WORKING_DOTS_STAGGER_MS;
  const phase = (((shifted / WORKING_DOTS_CYCLE_MS) % 1) + 1) % 1;
  if (phase >= WORKING_DOTS_ACTIVE_FRACTION) return 0;
  const half = WORKING_DOTS_ACTIVE_FRACTION / 2;
  const linear = phase < half ? phase / half : 1 - (phase - half) / half;
  return easeInOut(linear);
}

/**
 * The `typing` variant: three steadily, sequentially pulsing dots. Private
 * to this module - `AgentSpinningDots` is the only spinner seam, so cadence,
 * reduced-motion and pane-visibility behaviour cannot diverge between
 * spinner APIs. Static layout comes from the `.working-dots` rules in
 * index.css; the bounce is written as inline styles from the shared status
 * animation clock (see `status-animation-clock.ts` for why it is not a CSS
 * animation).
 */
function WorkingDots(props: {
  readonly restOpacity: number | undefined;
  readonly animationOrigin?: number;
  readonly className: string | undefined;
  readonly testId: string | undefined;
  readonly tone: "inherit" | "muted";
}) {
  const rest = props.restOpacity ?? WORKING_DOTS_REST_OPACITY;
  const write = useCallback(
    (element: HTMLSpanElement, elapsedMs: number) => {
      const elapsed =
        props.animationOrigin === undefined
          ? elapsedMs
          : Math.max(0, Date.now() - props.animationOrigin);
      const dots = element.children;
      for (let index = 0; index < dots.length; index++) {
        const dot = dots[index];
        if (!(dot instanceof HTMLElement)) continue;
        const lift = dotLift(elapsed, index);
        dot.style.opacity = String(rest + (1 - rest) * lift);
        dot.style.transform = `translateY(${(-lift).toFixed(3)}px)`;
      }
    },
    [props.animationOrigin, rest],
  );
  const clear = useCallback((element: HTMLSpanElement) => {
    for (const dot of element.children) {
      if (!(dot instanceof HTMLElement)) continue;
      dot.style.opacity = "";
      dot.style.transform = "";
    }
  }, []);
  const ref = useStatusAnimation(
    write,
    clear,
    STATUS_ANIMATION_PULSE_CADENCE_MS,
  );
  return (
    <span
      ref={ref}
      className={cn("working-dots", SPINNER_TONE[props.tone], props.className)}
      aria-hidden="true"
      data-testid={props.testId}
      // The floor the stylesheet's resting and reduced-motion dots take too.
      style={
        props.restOpacity === undefined
          ? undefined
          : ({
              "--working-dots-rest": String(props.restOpacity),
            } as CSSProperties)
      }
    >
      <span />
      <span />
      <span />
    </span>
  );
}

function rotateRing(node: SVGSVGElement, elapsedMs: number): void {
  node.style.transform = `rotate(${(elapsedMs % 1000) * 0.36}deg)`;
}

function resetRing(node: SVGSVGElement): void {
  node.style.transform = "";
}

function LoadingRing(props: AgentSpinningDotsProps) {
  const ref = useStatusAnimation(
    rotateRing,
    resetRing,
    STATUS_ANIMATION_SMOOTH_CADENCE_MS,
  );
  return (
    <svg
      ref={ref}
      aria-hidden="true"
      data-testid={props.testId}
      className={cn(
        "size-6.5 shrink-0",
        SPINNER_TONE[props.tone ?? "inherit"],
        props.className,
      )}
      viewBox="0 0 28 28"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
    >
      <circle cx="14" cy="14" r="12" className="opacity-20" />
      <circle
        cx="14"
        cy="14"
        r="12"
        strokeDasharray="23 54"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function AgentSpinningDots(props: AgentSpinningDotsProps) {
  const frameRef = useRef<HTMLSpanElement | null>(null);
  const variant = props.variant ?? "dots";
  const preset =
    variant === "typing" || variant === "ring"
      ? null
      : AGENT_SPINNER_PRESETS[variant];
  const presetFrames = preset?.frames ?? null;
  const presetIntervalMs = preset?.intervalMs ?? null;

  // Advance the frames imperatively instead of via React state. The old
  // `useState(frameIndex)` re-rendered this component every `intervalMs` (up to
  // 12.5Hz per spinner); on a busy loading surface like the providers settings
  // panel - which mounts several spinners at once - that flickered the whole
  // subtree on every frame. Every frame is rendered once, stacked on the others
  // and hidden; the layout effect (runs pre-paint, so the first frame shows
  // immediately) is the sole owner of which one shows, and a parent re-render
  // never touches that.
  //
  // Four details are load-bearing, for the renderer's CPU and memory and for
  // looking exactly as the one-glyph box did:
  //
  // - A frame change flips `visibility` on two frames that are already laid
  //   out: a style recalc and a paint, and no layout. Writing the glyph's text
  //   instead lays the text out again, and Blink follows every layout with a
  //   hit test of the pointer in a frame of its own, so one running spinner on
  //   screen cost 12.5 layouts, 12.5 hit tests and 25 frames a second.
  // - Each frame is the box the glyph used to sit in: an `inline-flex` the
  //   box's full size that centres its glyph, a glyph larger than the box
  //   included, and its negative end margin puts the next frame on top of it.
  //   The box is an `inline-block` with no line height of its own, so its
  //   line is the frames' and its baseline is a frame's, as the flex box's
  //   was its glyph's. That line is zero wide, so the box aligns it to its
  //   start: an inherited `text-align` (a `<button>` centres) would otherwise
  //   push every frame off its place, and the margin is a logical one so a
  //   right-to-left line overlaps the same way. The flex box centred its glyph
  //   whatever the alignment around it, and so does each frame. The frames
  //   stay inline-level, so text copied across a spinner in a sentence reads
  //   as it did, with no line break around the glyph. A shown frame's
  //   `visibility` is `inherit`, so an ancestor hidden with
  //   `visibility: hidden` still hides it.
  // - No node is inserted or removed per frame. A child-list mutation inside
  //   a `:has()` subject (the tab strip's `.group/tab:has(:focus-visible)`)
  //   invalidates the whole tab's style and wakes every `childList`
  //   MutationObserver on `document.body`.
  // - Every spinner advances from the shared status animation clock at its
  //   frame length, so it is due only at the ticks where its glyph changes,
  //   and N spinners on screen are one timer task and one style/paint pass
  //   per tick, not N.
  //
  // A body that cannot paint (a hidden keep-alive pane, an unselected tab
  // body) holds its glyph and takes no ticks, and an on-screen spinner
  // scrolled out of view is skipped by the clock - see `useStatusAnimation`.
  const bodyVisible = useTileBodyVisible();
  useLayoutEffect(() => {
    // The ring and typing dots use the shared clock directly.
    if (presetFrames === null || presetIntervalMs === null) return;
    const node = frameRef.current;
    if (node === null) return;
    const frames = node.children;
    const setFrameShown = (index: number, shown: boolean): void => {
      const frame = frames[index];
      if (frame instanceof HTMLElement)
        frame.style.visibility = shown ? "inherit" : "";
    };
    // Start on the shared clock's current frame, so a spinner shown again
    // resumes in phase with every other one instead of restarting. A
    // one-frame preset (`static`, interval 0) has no phase to divide by.
    const frameAt = (elapsedMs: number): number =>
      presetFrames.length === 1 || presetIntervalMs <= 0
        ? 0
        : Math.floor(elapsedMs / presetIntervalMs) % presetFrames.length;
    let shownIndex = frameAt(statusAnimationElapsedMs());
    setFrameShown(shownIndex, true);
    const unsubscribe =
      presetFrames.length === 1 || !bodyVisible
        ? null
        : subscribeStatusAnimation(
            (elapsedMs) => {
              const frameIndex = frameAt(elapsedMs);
              if (frameIndex === shownIndex) return;
              setFrameShown(shownIndex, false);
              shownIndex = frameIndex;
              setFrameShown(shownIndex, true);
            },
            presetIntervalMs,
            node,
          );
    return () => {
      unsubscribe?.();
      setFrameShown(shownIndex, false);
    };
  }, [presetFrames, presetIntervalMs, bodyVisible]);

  const tone = props.tone ?? "inherit";

  if (variant === "ring") return <LoadingRing {...props} />;
  if (preset === null) {
    return (
      <WorkingDots
        restOpacity={props.restOpacity}
        animationOrigin={props.animationOrigin}
        className={props.className}
        testId={props.testId}
        tone={tone}
      />
    );
  }

  return (
    <span
      ref={frameRef}
      data-testid={props.testId}
      aria-hidden="true"
      className={cn(
        // `font-normal` is load-bearing on macOS: the mono stack has no braille
        // coverage, and an inherited 500 (active tab / Button `font-medium`)
        // makes Chromium's fallback pick the hollow-grid "Apple Braille
        // Outline" faces instead of the filled-dot regular face.
        "inline-block h-3.5 min-w-3.5 shrink-0 text-start whitespace-pre font-mono text-code font-normal leading-0 tabular-nums",
        SPINNER_TONE[tone],
        props.className,
      )}
      style={{ width: `${preset.widthCh}ch` }}
    >
      {Array.from(preset.frames, (frame, index) => (
        // A preset's frames are a fixed list whose order is the animation, and
        // frames repeat within one, so the position is the identity.
        <span
          key={index}
          className="invisible inline-flex size-full -me-[100%] items-center justify-center leading-none"
        >
          {frame}
        </span>
      ))}
    </span>
  );
}

export function MutedAgentSpinner() {
  return (
    <AgentSpinningDots
      className={undefined}
      testId={undefined}
      variant={undefined}
      tone="muted"
    />
  );
}
