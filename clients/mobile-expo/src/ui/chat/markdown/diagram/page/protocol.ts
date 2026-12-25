/** The app's colours a diagram is drawn in. */
export interface DiagramColors {
  readonly dark: boolean;
  readonly background: string;
  readonly text: string;
  /** The ground of a node, and of a group of nodes. */
  readonly node: string;
  readonly group: string;
  readonly border: string;
  readonly line: string;
}

export interface DiagramJob {
  readonly id: number;
  readonly source: string;
  readonly colors: DiagramColors;
}

export type DiagramAnswer =
  | { readonly type: "ready" }
  | {
      readonly type: "drawn";
      readonly id: number;
      /** In points, as the diagram asks to be shown. */
      readonly width: number;
      readonly height: number;
      readonly png: string;
      readonly svg: string;
    }
  | { readonly type: "failed"; readonly id: number; readonly reason: string };
