import { createContext } from "react";

/**
 * How much of a transcript's foot the message box covers, in CSS pixels, for a
 * card inside it that keeps clear of the box. The list's scroller has the same
 * number as `--transcript-end-inset`, which is not inherited (index.css). `0`
 * outside a transcript.
 */
export const TranscriptEndInsetContext = createContext(0);
