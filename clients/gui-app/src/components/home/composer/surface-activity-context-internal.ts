import { createContext } from "react";

/**
 * Whether the surrounding composer surface is "active" - visible and allowed
 * to keep its catalog/provider queries subscribed. Defaults to `true` so
 * surfaces that never gate activity (e.g. the chat composer today) need no
 * provider at all.
 */
export const SurfaceActivityContext = createContext<boolean>(true);

/**
 * `true` where a component of its own asks the hosts for the lists the
 * composer below shows (`ChatComposerListReads`), so the composer and its
 * model picker only follow the cache. See `useListActivity`.
 */
export const ListsAskedApartContext = createContext<boolean>(false);
