import { createContext } from "react";

/**
 * Whether an open detail panel covers the canvas around the reader
 * (`styles/comm-graph.css`). The style sheet hides what is drawn in the canvas.
 * What the canvas opens elsewhere in the page has to close by this.
 */
export const CommGraphCoveredContext = createContext(false);
