import { createContext } from "react";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { ItemContext, Reviewed } from "./scoped-items";

export const ItemUndoContext = createContext<
  | ((cloud: EnvironmentCloud, context: ItemContext, change: Reviewed) => void)
  | null
>(null);
