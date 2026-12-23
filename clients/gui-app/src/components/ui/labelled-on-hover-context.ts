import { createContext } from "react";

/**
 * True under the trigger of a tooltip or a hover card, which already says on
 * hover what the control inside it is, and in the task panel's rows, which
 * mount no overlay until they are used.
 */
export const LabelledOnHoverContext = createContext(false);
