import type { ConnectorLink } from "@traycer-clients/shared/platform/connector-link";
import { create } from "zustand";

interface ConnectorLinkState {
  /**
   * The link Connectors was last opened by, until the page has read enough to
   * act on it. Each arrival is its own object.
   */
  readonly link: ConnectorLink | null;
  readonly arrive: (link: ConnectorLink) => void;
  /** Leaves a link that arrived since. */
  readonly drop: (link: ConnectorLink) => void;
  readonly clear: () => void;
}

export const useConnectorLinkStore = create<ConnectorLinkState>((set) => ({
  link: null,
  arrive: (link) => set({ link }),
  drop: (link) =>
    set((state) => (state.link === link ? { link: null } : state)),
  clear: () => set({ link: null }),
}));
