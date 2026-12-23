import { createContext } from "react";

/**
 * True under the trigger of a tooltip or a hover card, which already says on
 * hover what the control inside it is.
 */
export const LabelledOnHoverContext = createContext(false);
