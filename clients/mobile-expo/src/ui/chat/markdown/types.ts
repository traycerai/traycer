/** Inline styles as bits, so a run of text carries one number. */
export const BOLD = 1;
export const ITALIC = 2;
export const STRIKE = 4;
export const CODE = 8;
export const UNDERLINE = 16;
export const RAISED = 32;
export const LOWERED = 64;
/** Words a comment is about, in a document that has comments. */
export const COMMENTED = 128;
/** Words the person is searching for. */
export const FOUND = 256;

/** Something of Traycer's that a text names. */
export type Mention =
  | {
      readonly kind: "artifact-path";
      readonly path: string;
      readonly line: number | null;
      readonly column: number | null;
    }
  | { readonly kind: "agent"; readonly id: string; readonly code: boolean }
  | { readonly kind: "chat"; readonly taskId: string; readonly chatId: string }
  | {
      readonly kind: "artifact";
      readonly taskId: string;
      readonly artifactId: string;
    }
  | { readonly kind: "task"; readonly taskId: string };

export type Inline =
  | {
      readonly kind: "text";
      readonly text: string;
      readonly marks: number;
      readonly href: string | null;
      /** The comment thread these words are under. */
      readonly thread?: string | null;
    }
  | {
      readonly kind: "mention";
      readonly text: string;
      readonly marks: number;
      readonly mention: Mention;
    };

export interface Picture {
  readonly src: string;
  readonly alt: string;
  readonly href: string | null;
  readonly width: number | null;
  readonly height: number | null;
}

export type Align = "left" | "center" | "right" | null;

export interface ListItem {
  readonly checked: boolean | null;
  readonly blocks: readonly Block[];
}

export interface Cell {
  readonly blocks: readonly Block[];
  /** The words in the cell, which decide the width of its column. */
  readonly text: string;
}

export interface Table {
  readonly align: readonly Align[];
  readonly head: readonly Cell[];
  readonly rows: readonly (readonly Cell[])[];
}

export type Block =
  | {
      readonly kind: "paragraph";
      readonly inlines: readonly Inline[];
      readonly align: Align;
      readonly rtl: boolean;
    }
  | {
      readonly kind: "heading";
      readonly depth: number;
      readonly inlines: readonly Inline[];
      readonly align: Align;
      readonly rtl: boolean;
    }
  | {
      readonly kind: "list";
      /** The first number, or `null` for bullets. */
      readonly start: number | null;
      readonly loose: boolean;
      readonly rtl: boolean;
      readonly items: readonly ListItem[];
    }
  | { readonly kind: "quote"; readonly blocks: readonly Block[] }
  | {
      readonly kind: "code";
      readonly language: string;
      readonly text: string;
      /** The closing fence has not arrived yet. */
      readonly open: boolean;
    }
  | {
      readonly kind: "diagram" | "wireframe";
      readonly source: string;
      readonly open: boolean;
    }
  | { readonly kind: "table"; readonly table: Table }
  | { readonly kind: "pictures"; readonly pictures: readonly Picture[] }
  | {
      readonly kind: "details";
      readonly open: boolean;
      readonly summary: readonly Inline[];
      readonly blocks: readonly Block[];
    }
  | { readonly kind: "indent"; readonly blocks: readonly Block[] }
  | {
      readonly kind: "note";
      readonly label: string;
      readonly blocks: readonly Block[];
    }
  | { readonly kind: "rule" };

/** One top-level block. `key` is stable while text is only appended. */
export interface Source {
  readonly key: string;
  readonly text: string;
}
