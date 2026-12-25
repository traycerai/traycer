import type { TierCandidate } from "@traycer/protocol/host/fallback-policy";
import { createContext, use, useMemo, type ReactNode } from "react";
import {
  RoutingCatalogsContext,
  type RoutingCatalogs,
} from "@/components/settings/model-routing/routing-catalogs";
import type { RoutingDraft } from "@/components/settings/model-routing/routing-draft";
import type { RoutingSaveStatus } from "@/components/settings/model-routing/routing-save-queue";
import type { ProviderNotice } from "@/components/settings/model-routing/use-provider-notice";
import type { RoutingComputer } from "@/components/settings/model-routing/use-routing-computer";
import { useSettings } from "../../frame";
import { LiveScope, type Live } from "../live";

export interface RoutingUndo {
  readonly text: string;
  readonly undo: () => void;
}

/** One configuration's routing while its pages are open. */
export interface Routing {
  readonly computer: RoutingComputer;
  readonly draft: RoutingDraft;
  readonly edit: (change: (draft: RoutingDraft) => RoutingDraft) => void;
  readonly readOnly: boolean;
  readonly status: RoutingSaveStatus;
  readonly checkAgain: () => void;
  readonly catalogs: RoutingCatalogs;
  readonly providerNotice: ProviderNotice;
  readonly offerUndo: (undo: RoutingUndo) => void;
  readonly showSteps: () => void;
  /** The model picked in Test a model, or null for the one it starts on. */
  readonly tested: TierCandidate | null;
  readonly setTested: (candidate: TierCandidate) => void;
}

const LiveContext = createContext<Live<Routing> | null>(null);
const Context = createContext<Routing | null>(null);

export function useRouting(): Routing {
  const routing = use(Context);
  if (routing === null) throw new Error("useRouting needs a RoutingScope");
  return routing;
}

export function RoutingScope({
  live,
  children,
}: {
  live: Live<Routing>;
  children: ReactNode;
}) {
  return (
    <LiveContext value={live}>
      <LiveScope live={live}>
        {(routing) => (
          <Context value={routing}>
            <RoutingCatalogsContext value={routing.catalogs}>
              {children}
            </RoutingCatalogsContext>
          </Context>
        )}
      </LiveScope>
    </LiveContext>
  );
}

/** Opens the pages and sheets of Model routing, each on the same draft. */
export function useRoutingPages() {
  const live = use(LiveContext);
  const { push, present } = useSettings();
  if (live === null) throw new Error("useRoutingPages needs a RoutingScope");
  return useMemo(
    () => ({
      /** The routing as it is when asked, for a page that outlives a render. */
      now: () => live.getState().value,
      push: (title: string, body: ReactNode) =>
        push({ title, body: <RoutingScope live={live}>{body}</RoutingScope> }),
      present: (title: string, body: ReactNode) =>
        present({
          title,
          detents: [0.65, 1],
          body: <RoutingScope live={live}>{body}</RoutingScope>,
        }),
    }),
    [live, push, present],
  );
}
