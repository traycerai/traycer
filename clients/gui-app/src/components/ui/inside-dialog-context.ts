import { createContext } from "react";

/** True under a dialog's content, through any popover it opens. */
export const InsideDialogContext = createContext(false);
