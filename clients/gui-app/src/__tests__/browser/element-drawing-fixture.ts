/** What the element drawing page does for its browser spec, which reads this too. */
export interface DrawingFixture {
  /**
   * The document the app serves for this HTML: a board, or an html page. Its
   * page gives a drawing the app's time limit, or so long that a busy machine
   * cannot turn a drawing into a refusal.
   */
  readonly documentOf: (
    html: string,
    kind: "board" | "page",
    limit: "app" | "unhurried",
    served: {
      /** The artifact's own files: the bytes of each by its tree path. */
      readonly files: Readonly<Record<string, number>>;
      /** The scheme the page and its files are served over. */
      readonly scheme: "https:" | "http:";
    },
  ) => string;
  /** Frames the address in the app's sandbox, and waits until it has loaded. */
  readonly show: (
    url: string,
    size: { readonly width: number; readonly height: number },
  ) => Promise<void>;
  /** What the framed page says of the element at a point, as a pick hears it. */
  readonly pick: (point: {
    readonly x: number;
    readonly y: number;
  }) => Promise<Readonly<Record<string, unknown>>>;
  /** The PNG the framed page draws of the element so described, or `null`. */
  readonly draw: (
    target: Readonly<Record<string, unknown>>,
    behind: {
      readonly backdrop: string;
      readonly colorScheme: "light" | "dark";
    },
  ) => Promise<string | null>;
  /** Where the app shows a comment on the element that a selector names. */
  readonly commentPlace: (selector: string) => Promise<unknown>;
  /**
   * The picture that a Send has of an element, by what was said of it at its
   * pick: asked for and checked by the app's own code.
   */
  readonly send: (
    picked: Readonly<Record<string, unknown>>,
  ) => Promise<string | null>;
}
