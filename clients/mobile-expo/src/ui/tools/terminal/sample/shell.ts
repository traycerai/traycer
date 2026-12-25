import { keysIn, pastedText } from "./keys";
import { fillScreen, printLines, readKeys, serve } from "./programs";
import { CTRL_C, ESC, type Program, type SampleScreen } from "./screen";
import { bold, green, palette } from "./words";

/** What the terminal's own record follows. */
export interface ShellHost {
  readonly cwd: string;
  running(program: string | null): void;
  exited(code: number): void;
}

interface Command {
  readonly about: string;
  run(shell: SampleShell, words: readonly string[]): void;
}

const BELL = "\u0007";
const CTRL_D = "\u0004";
const LINES = 5000;
const MOST_LINES = 200_000;

const commands: Readonly<Record<string, Command>> = {
  help: {
    about: "what this sample terminal can do",
    run: (shell) =>
      shell.answer(
        Object.entries(commands)
          .map(([name, { about }]) => `${bold(name.padEnd(8))}${about}`)
          .join("\r\n"),
      ),
  },
  pwd: {
    about: "the folder it is in",
    run: (shell) => shell.answer(shell.host.cwd),
  },
  echo: {
    about: "repeats your words",
    run: (shell, words) => shell.answer(words.join(" ")),
  },
  colors: {
    about: "every colour and style",
    run: (shell) => shell.answer(palette()),
  },
  lines: {
    about: "a build log of 5,000 lines, or as many as you say",
    run(shell, [count]) {
      const wanted = Math.floor(Number(count ?? LINES));
      if (!(wanted > 0)) return shell.answer("lines: say how many");
      shell.start("node", (screen, end) =>
        printLines(screen, Math.min(wanted, MOST_LINES), end),
      );
    },
  },
  dev: {
    about: "a server that logs until Ctrl C",
    run: (shell) => shell.start("vite", serve),
  },
  top: {
    about: "a program that fills the screen",
    run: (shell) => shell.start("top", fillScreen),
  },
  keys: {
    about: "shows what each key sends, until Ctrl C",
    run: (shell) => shell.start("keys", readKeys),
  },
  link: {
    about: "a web address and a named link",
    run: (shell) =>
      shell.answer(
        `https://example.com/checkout\r\n${ESC}]8;;https://example.com/help${ESC}\\The help page${ESC}]8;;${ESC}\\`,
      ),
  },
  copy: {
    about: "puts your words on the clipboard",
    run(shell, words) {
      const bytes = new TextEncoder().encode(words.join(" "));
      shell.screen.draw(
        `${ESC}]52;c;${btoa(String.fromCharCode(...bytes))}${BELL}`,
      );
      shell.answer("Copied.");
    },
  },
  clear: {
    about: "empties the screen",
    run(shell) {
      shell.screen.clear();
      shell.prompt();
    },
  },
  exit: {
    about: "ends the terminal, as a crash with a number after it",
    run: (shell, [code]) => shell.host.exited(Math.trunc(Number(code)) || 0),
  },
};

const isBlank = (letter: string | undefined) =>
  letter === undefined || letter === " ";

/** A prompt that edits its line like a real shell and knows a few commands. */
export class SampleShell implements Program {
  private line: readonly string[] = [];
  private at = 0;
  private readonly past: string[] = [];
  private pastAt = 0;
  private program: Program | null = null;
  private readonly sign: string;
  private readonly signWidth: number;

  constructor(
    readonly screen: SampleScreen,
    readonly host: ShellHost,
  ) {
    const folder = host.cwd.slice(host.cwd.lastIndexOf("/") + 1);
    this.sign = `${green(folder)} $ `;
    this.signWidth = folder.length + 3;
  }

  paint(): string {
    return this.program?.paint() ?? this.drawnLine();
  }
  resized(): void {
    this.program?.resized();
  }
  shown(shown: boolean): void {
    this.program?.shown(shown);
  }
  input(data: string): void {
    for (const key of this.program === null ? keysIn(data) : [data])
      if (this.program === null) this.press(key);
      else this.program.input(key);
  }

  /** Starts a fresh line to type in. */
  prompt(): void {
    this.line = [];
    this.at = 0;
    this.pastAt = this.past.length;
    this.screen.draw(this.drawnLine());
  }
  answer(text: string): void {
    this.screen.print(text === "" ? "" : text + "\r\n");
    this.prompt();
  }
  start(
    name: string,
    open: (screen: SampleScreen, end: () => void) => Program,
  ): void {
    const program = open(this.screen, () => {
      this.program = null;
      this.host.running(null);
      this.prompt();
    });
    this.program = program;
    this.host.running(name);
    if (!this.screen.attached) return;
    this.screen.draw(program.paint());
    program.shown(true);
  }

  /** The prompt with what is typed, and the cursor in its place. */
  private drawnLine(): string {
    const { cols } = this.screen.grid;
    const end = this.signWidth + this.line.length;
    let text = this.sign + this.line.join("");
    // A terminal stays on a full row until something follows it.
    if (end % cols === 0) text += " \r";
    if (this.at === this.line.length) return text;
    const cursor = this.signWidth + this.at;
    const up = Math.floor(end / cols) - Math.floor(cursor / cols);
    const right = cursor % cols;
    return (
      text +
      (up > 0 ? `${ESC}[${up}A` : "") +
      "\r" +
      (right > 0 ? `${ESC}[${right}C` : "")
    );
  }
  private edit(line: readonly string[], at: number): void {
    const { cols } = this.screen.grid;
    const up = Math.floor((this.signWidth + this.at) / cols);
    this.line = line;
    this.at = at;
    this.screen.draw(
      (up > 0 ? `${ESC}[${up}A` : "") + `\r${ESC}[J` + this.drawnLine(),
    );
  }
  private type(text: string): void {
    const letters = Array.from(text);
    const atEnd = this.at === this.line.length;
    const line = [
      ...this.line.slice(0, this.at),
      ...letters,
      ...this.line.slice(this.at),
    ];
    if (!atEnd || (this.signWidth + line.length) % this.screen.grid.cols === 0)
      return this.edit(line, this.at + letters.length);
    this.line = line;
    this.at = line.length;
    this.screen.draw(text);
  }
  private remove(from: number, to: number): void {
    if (from < to)
      this.edit([...this.line.slice(0, from), ...this.line.slice(to)], from);
  }
  private wordBefore(): number {
    let at = this.at;
    while (at > 0 && isBlank(this.line[at - 1])) at--;
    while (at > 0 && !isBlank(this.line[at - 1])) at--;
    return at;
  }
  private wordAfter(): number {
    let at = this.at;
    while (at < this.line.length && isBlank(this.line[at])) at++;
    while (at < this.line.length && !isBlank(this.line[at])) at++;
    return at;
  }
  private recall(at: number): void {
    if (at < 0 || at > this.past.length) return;
    this.pastAt = at;
    const line = Array.from(this.past[at] ?? "");
    this.edit(line, line.length);
  }
  private complete(): void {
    const typed = this.line.join("");
    const [match, other] = Object.keys(commands).filter((name) =>
      name.startsWith(typed),
    );
    if (match === undefined || other !== undefined || this.at < typed.length)
      return this.screen.draw(BELL);
    this.type(match.slice(typed.length) + " ");
  }
  /** Leaves the typed line behind, with `mark` after it. */
  private leaveLine(mark: string): string {
    const typed = this.line.join("");
    if (this.at < this.line.length) this.edit(this.line, this.line.length);
    this.screen.draw(mark + "\r\n");
    this.screen.keep(this.sign + typed + mark + "\r\n");
    return typed;
  }
  private submit(): void {
    const typed = this.leaveLine("");
    const [name, ...words] = typed.trim().split(/\s+/);
    if (name === "") return this.prompt();
    if (this.past.at(-1) !== typed) this.past.push(typed);
    this.pastAt = this.past.length;
    if (Object.hasOwn(commands, name)) commands[name].run(this, words);
    else
      this.answer(
        `${name}: this sample doesn’t have it. Type ${bold("help")}.`,
      );
  }

  private press(key: string): void {
    const { at, line } = this;
    switch (key) {
      case "\r":
      case "\n":
        return this.submit();
      case "\t":
        return this.complete();
      case CTRL_C:
        this.leaveLine("^C");
        return this.prompt();
      case CTRL_D:
        return line.length === 0
          ? this.host.exited(0)
          : this.remove(at, Math.min(at + 1, line.length));
      case "\u007f":
      case "\b":
        return this.remove(Math.max(0, at - 1), at);
      case `${ESC}[3~`:
        return this.remove(at, Math.min(at + 1, line.length));
      case "\u0017":
      case `${ESC}\u007f`:
        return this.remove(this.wordBefore(), at);
      case "\u0015":
        return this.remove(0, at);
      case "\u000b":
        return this.remove(at, line.length);
      case "\f":
        this.screen.clear();
        return this.screen.draw(this.drawnLine());
      case `${ESC}[A`:
        return this.recall(this.pastAt - 1);
      case `${ESC}[B`:
        return this.recall(this.pastAt + 1);
      case `${ESC}[D`:
        return this.edit(line, Math.max(0, at - 1));
      case `${ESC}[C`:
        return this.edit(line, Math.min(line.length, at + 1));
      case "\u0001":
      case `${ESC}[H`:
        return this.edit(line, 0);
      case "\u0005":
      case `${ESC}[F`:
        return this.edit(line, line.length);
      case `${ESC}b`:
      case `${ESC}[1;5D`:
        return this.edit(line, this.wordBefore());
      case `${ESC}f`:
      case `${ESC}[1;5C`:
        return this.edit(line, this.wordAfter());
    }
    const pasted = pastedText(key);
    if (pasted !== null) return this.type(pasted.replace(/\s+/g, " "));
    if (key >= " " && key[0] !== ESC) this.type(key);
  }
}
