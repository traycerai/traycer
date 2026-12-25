import { useEffect, useState } from "react";
import type { ConnectorLink } from "@traycer-clients/shared/platform/connector-link";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import { useConnectorLinkStore } from "@/stores/settings/connector-link-store";
import { botsStopping, type ConnectorListing } from "./connector-list-model";

/** The picker of a service's first bot. */
export interface FirstBotPicker {
  /** The service whose picker is open. */
  readonly openFor: string | null;
  readonly onOpenFor: (catalogueId: string | null) => void;
}

/**
 * Its button opens the picker, and so does a link to the service, once the
 * bots have been read and the service has none.
 */
export function useFirstBotPicker(input: {
  readonly environmentId: string | null;
  readonly canEdit: boolean;
  readonly listings: readonly ConnectorListing[];
  readonly usage: ConnectorUsageRead;
}): FirstBotPicker {
  const { environmentId, canEdit, listings, usage } = input;
  const link = useConnectorLinkStore((state) => state.link);
  const drop = useConnectorLinkStore((state) => state.drop);
  const [taken, setTaken] = useState<ConnectorLink | null>(null);
  /** Belongs to one environment. */
  const [open, setOpen] = useState<{
    readonly environmentId: string;
    readonly catalogueId: string;
  } | null>(null);
  useEffect(() => {
    if (taken !== null) drop(taken);
  }, [taken, drop]);
  const openFor =
    open !== null && open.environmentId === environmentId
      ? open.catalogueId
      : null;
  const show = (catalogueId: string | null): void =>
    setOpen(
      catalogueId === null || environmentId === null
        ? null
        : { environmentId, catalogueId },
    );
  const wantsFirst = (catalogueId: string): boolean => {
    const listing = listings.find(({ key }) => key === catalogueId);
    return (
      canEdit &&
      listing?.standing === "connected" &&
      botsStopping(listing.service, usage)?.length === 0
    );
  };
  if (environmentId !== null && typeof usage === "object") {
    if (
      link !== null &&
      link !== taken &&
      (link.environmentId === null || link.environmentId === environmentId)
    ) {
      setTaken(link);
      show(wantsFirst(link.catalogueId) ? link.catalogueId : null);
    } else if (openFor !== null && !wantsFirst(openFor)) {
      // A later read must not bring back a picker this one took away.
      setOpen(null);
    }
  }
  return { openFor, onOpenFor: show };
}
