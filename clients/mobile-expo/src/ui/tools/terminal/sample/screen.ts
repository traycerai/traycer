import type { Grid } from "../page/protocol";

export const ESC = "\u001b";
export const CTRL_C = "\u0003";

/** What has a sample terminal's keyboard until it ends. */
export interface Program {
  /** What is on screen besides the printed lines, for whoever attaches. */
  paint(): string;
  input(data: string): void;
  resized(): void;
  /** Whether anyone is attached. A program runs no timer for nobody. */
  shown(shown: boolean): void;
}

const MOST_KEPT = 1_000_000;

/** The lines a sample terminal printed, and whoever is attached to it. */
export class SampleScreen {
  grid: Grid = { cols: 80, rows: 24 };
  private readonly viewers = new Set<(text: string) => void>();

  constructor(private lines: string) {}

  get printed(): string {
    return this.lines;
  }
  get attached(): boolean {
    return this.viewers.size > 0;
  }
  print(text: string): void {
    this.keep(text);
    this.draw(text);
  }
  /** Changes what is on screen without adding to the printed lines. */
  draw(text: string): void {
    if (text !== "") for (const show of this.viewers) show(text);
  }
  /** Adds what `draw` already showed to the printed lines. */
  keep(text: string): void {
    this.lines += text;
    if (this.lines.length <= MOST_KEPT) return;
    const cut = this.lines.length - MOST_KEPT / 2;
    this.lines = this.lines.slice(this.lines.indexOf("\n", cut) + 1);
  }
  clear(): void {
    this.lines = "";
    this.draw(`${ESC}[H${ESC}[2J${ESC}[3J`);
  }
  attach(show: (text: string) => void): () => void {
    this.viewers.add(show);
    return () => {
      this.viewers.delete(show);
    };
  }
}
