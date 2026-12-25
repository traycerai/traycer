import { createContext } from "react";

/**
 * Whether the hosted record around a body is hidden by resting
 * (`StableTileSurfaceHost`). A box in a resting record that would hide with
 * the record leaves its own `invisible` and `inert` off: both are inherited,
 * so they would restyle everything in the box on every switch.
 */
export const RecordRestsContext = createContext(false);
