import { requireNativeView, requireOptionalNativeModule } from "expo";
import { File } from "expo-file-system";
import type { ComponentType, Ref } from "react";
import type { NativeSyntheticEvent, ViewProps } from "react-native";

export interface ArtifactWebViewRef {
  /** Hands the page one `ToViewer` message, as JSON text. */
  send(message: string): Promise<void>;
  /** Opens the system's find bar. */
  find(): Promise<void>;
  /** A picture of the page as it is now: the address of a file to delete. */
  snapshot(): Promise<string>;
}

interface ArtifactWebViewProps extends ViewProps {
  readonly ref: Ref<ArtifactWebViewRef>;
  /** The whole viewer page. A new text loads a new page. */
  readonly page: string;
  readonly scrolls: boolean;
  readonly onMessage: (
    event: NativeSyntheticEvent<{ readonly message: string }>,
  ) => void;
  /** The system ended the page, as it does when memory runs short. */
  readonly onEnded: () => void;
}

/** A place on a page of a PDF. `box` is left, top, right, bottom, from 0 to 1. */
export interface PdfPlace {
  readonly page: number;
  readonly box: readonly number[];
}

/** One line of a PDF's own table of contents. */
export interface PdfHeading {
  readonly title: string;
  readonly depth: number;
}

export interface PdfViewRef {
  /** Opens the system's find bar. */
  find(): Promise<void>;
  /** Turns every page a quarter to the right. */
  rotate(): Promise<void>;
  /** Shows a page, counted from 1. */
  goTo(page: number): Promise<void>;
  /** Follows a line of the table of contents, by its place in it. */
  follow(heading: number): Promise<void>;
  /** Brings a mark to the middle of the screen. */
  reveal(id: string): Promise<void>;
  /** Answers with `onPick` when some words on one page are selected. */
  pickSelection(): Promise<void>;
}

interface PdfViewProps extends ViewProps {
  readonly ref: Ref<PdfViewRef>;
  readonly uri: string;
  readonly marks: readonly (PdfPlace & {
    readonly id: string;
    readonly picked: boolean;
  })[];
  /** A finger draws an area in place of scrolling. */
  readonly drawing: boolean;
  readonly onPick: (
    event: NativeSyntheticEvent<PdfPlace & { readonly quote: string }>,
  ) => void;
  readonly onMark: (
    event: NativeSyntheticEvent<{ readonly id: string }>,
  ) => void;
  readonly onSelection: (
    event: NativeSyntheticEvent<{ readonly selected: boolean }>,
  ) => void;
  readonly onLink: (
    event: NativeSyntheticEvent<{ readonly url: string }>,
  ) => void;
  readonly onReady: (
    event: NativeSyntheticEvent<{
      readonly pages: number;
      readonly headings: readonly PdfHeading[];
    }>,
  ) => void;
  readonly onPage: (
    event: NativeSyntheticEvent<{ readonly page: number }>,
  ) => void;
  readonly onFail: () => void;
}

const NAME = "ArtifactWebView";

const module = requireOptionalNativeModule<{
  readonly printPdf: (html: string) => Promise<string>;
  readonly drawsPdf: boolean | undefined;
}>(NAME);

/** `null` in a build made before the module was added. */
export const ArtifactWebView: ComponentType<ArtifactWebViewProps> | null =
  module === null ? null : requireNativeView<ArtifactWebViewProps>(NAME);

/** `null` in a build made before the view was added. */
export const PdfView: ComponentType<PdfViewProps> | null =
  module?.drawsPdf === true
    ? requireNativeView<PdfViewProps>(NAME, "ArtifactPdfView")
    : null;

/** Prints a page of HTML to a PDF. `null` in a build without the module. */
export const printPdf: ((html: string) => Promise<Uint8Array>) | null =
  module === null
    ? null
    : async (html) => {
        const file = new File(await module.printPdf(html));
        try {
          return await file.bytes();
        } finally {
          file.delete();
        }
      };
