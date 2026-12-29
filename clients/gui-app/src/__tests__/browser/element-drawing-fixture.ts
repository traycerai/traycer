/** What the element drawing page does for its browser spec, which reads this too. */
export interface DrawingFixture {
  /** The document the app serves for this HTML: a board, or an html page. */
  readonly documentOf: (html: string, kind: "board" | "page") => string;
  /** Frames the address in the app's sandbox, and waits until it has loaded. */
  readonly show: (
    url: string,
    size: { readonly width: number; readonly height: number },
  ) => Promise<void>;
  /** The PNG the framed page draws of the element with this tid, or `null`. */
  readonly draw: (
    target: { readonly tid: string; readonly tagName: string },
    behind: {
      readonly backdrop: string;
      readonly colorScheme: "light" | "dark";
    },
  ) => Promise<string | null>;
}
