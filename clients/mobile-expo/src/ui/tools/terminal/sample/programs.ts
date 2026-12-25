import { keysIn, visible } from "./keys";
import { CTRL_C, ESC, type Program, type SampleScreen } from "./screen";
import { bold, buildLine, dim, inverse, requestLine } from "./words";

const EVERY_FRAME_MS = 16;
const AT_ONCE = 250;
const REQUEST_MS = 400;
const REDRAW_MS = 1000;
const MOST_MISSED = 2000;

/** Prints a build log of `count` lines as fast as a real one arrives. */
export function printLines(
  screen: SampleScreen,
  count: number,
  end: () => void,
): Program {
  let printed = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  function more(): void {
    const until = Math.min(count, printed + AT_ONCE);
    let text = "";
    for (; printed < until; printed++) text += buildLine(printed) + "\r\n";
    screen.print(text);
    if (printed === count) stop();
  }
  function stop(): void {
    clearInterval(timer);
    end();
  }
  return {
    paint: () => "",
    input(data) {
      if (!data.includes(CTRL_C)) return;
      screen.print("^C\r\n");
      stop();
    },
    resized: () => undefined,
    shown(shown) {
      clearInterval(timer);
      if (shown) timer = setInterval(more, EVERY_FRAME_MS);
    },
  };
}

/** A web server's log. What came while nobody was attached is added on return. */
export function serve(screen: SampleScreen, end: () => void): Program {
  const startedAt = Date.now();
  let printed = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  function catchUp(): void {
    const due = Math.floor((Date.now() - startedAt) / REQUEST_MS);
    printed = Math.max(printed, due - MOST_MISSED);
    let text = "";
    for (; printed < due; printed++)
      text += requestLine(printed, startedAt + printed * REQUEST_MS) + "\r\n";
    screen.print(text);
  }
  return {
    paint: () => "",
    input(data) {
      if (!data.includes(CTRL_C)) return;
      clearInterval(timer);
      screen.print("^C\r\n");
      end();
    },
    resized: () => undefined,
    shown(shown) {
      clearInterval(timer);
      if (!shown) return;
      catchUp();
      timer = setInterval(catchUp, REQUEST_MS);
    },
  };
}

/** Shows what each key sends, one line a key, until Ctrl C. */
export function readKeys(screen: SampleScreen, end: () => void): Program {
  return {
    paint: () => "",
    input(data) {
      for (const key of keysIn(data)) {
        screen.print(visible(key) + "\r\n");
        if (key === CTRL_C) return end();
      }
    },
    resized: () => undefined,
    shown: () => undefined,
  };
}

const processes = [
  "node",
  "vite",
  "postgres",
  "bun test",
  "git",
  "redis-server",
  "esbuild",
  "tsserver",
  "zsh",
  "ssh-agent",
  "caddy",
  "watchman",
];
const PROCESSES = 60;
const HEAD_ROWS = 3;

/** A program that fills the screen, like `top`. Arrows and taps move in it. */
export function fillScreen(screen: SampleScreen, end: () => void): Program {
  const enter = `${ESC}[?1049h${ESC}[?1h${ESC}[?25l${ESC}[?1000h${ESC}[?1006h`;
  const leave = `${ESC}[?1006l${ESC}[?1000l${ESC}[?25h${ESC}[?1l${ESC}[?1049l`;
  let selected = 0;
  let first = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  const listed = () => Math.max(1, screen.grid.rows - HEAD_ROWS - 1);
  function frame(): string {
    const { cols, rows } = screen.grid;
    const second = Math.floor(Date.now() / REDRAW_MS);
    const fit = (text: string) => text.slice(0, cols).padEnd(cols);
    first = Math.min(first, selected);
    first = Math.max(first, selected - listed() + 1);
    const lines = [
      inverse(fit(` top  ${cols} x ${rows}`)),
      fit(` ${new Date().toTimeString().slice(0, 8)}  ${PROCESSES} processes`),
      bold(fit("   PID    CPU  MEMORY  COMMAND")),
    ];
    for (let index = first; index < first + listed(); index++) {
      const use = (index * 37 + second * (1 + (index % 4))) % 100;
      const row =
        index < PROCESSES
          ? fit(
              `${String(4100 + index * 13).padStart(6)} ${String(use).padStart(5)}% ${String(20 + ((index * 71) % 900)).padStart(4)} MB  ${processes[index % processes.length]}`,
            )
          : "";
      lines.push(index === selected ? inverse(row) : row);
    }
    lines.push(dim(fit(" ↑ ↓ or tap to choose   q to leave")));
    const drawn = lines
      .slice(0, rows)
      .map((line, row) => `${ESC}[${row + 1};1H${line}${ESC}[K`)
      .join("");
    return `${ESC}[?2026h${drawn}${ESC}[?2026l`;
  }
  function select(index: number): void {
    selected = Math.max(0, Math.min(PROCESSES - 1, index));
    screen.draw(frame());
  }
  const tap = new RegExp(`^${ESC}\\[<(\\d+);\\d+;(\\d+)M$`);

  return {
    paint: () => enter + frame(),
    input(data) {
      for (const key of keysIn(data)) {
        const [, button, row] = tap.exec(key) ?? [];
        if (key === "q" || key === CTRL_C) {
          clearInterval(timer);
          screen.draw(leave);
          return end();
        }
        if (key === `${ESC}OA` || button === "64") select(selected - 1);
        else if (key === `${ESC}OB` || button === "65") select(selected + 1);
        else if (button === "0") select(first + Number(row) - HEAD_ROWS - 1);
      }
    },
    resized: () => screen.draw(frame()),
    shown(shown) {
      clearInterval(timer);
      if (shown) timer = setInterval(() => screen.draw(frame()), REDRAW_MS);
    },
  };
}
