import { useEffect, useRef, useState } from "react";
import type { ConnectorLink } from "@traycer-clients/shared/platform/connector-link";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import { useConnectorLinkStore } from "@/stores/settings/connector-link-store";
import {
  addToBotTitle,
  connectorBots,
  listedBots,
  takesBots,
  type ConnectorListing,
} from "./connector-list-model";

/** The picker shared by a row and its settings link. */
export interface FirstBotPicker {
  /** The service whose picker is open. */
  readonly openFor: string | null;
  readonly onOpenFor: (catalogueId: string | null) => void;
}

function isLinkFor(link: ConnectorLink, environmentId: string): boolean {
  return link.environmentId === null || link.environmentId === environmentId;
}

/**
 * Drops a link its page closed on unanswered, so that a later visit opens no
 * picker. A page closed by a link to another environment leaves that link.
 */
export function useDropLinkOnClose(environmentId: string | null): void {
  const link = useConnectorLinkStore((state) => state.link);
  const drop = useConnectorLinkStore((state) => state.drop);
  /** The environment whose page is open on a link for it. */
  const openOn = useRef<string | null>(null);
  useEffect(() => {
    if (link === null || environmentId === null) return undefined;
    if (!isLinkFor(link, environmentId)) return undefined;
    openOn.current = environmentId;
    return () => {
      openOn.current = null;
      // Strict mode cleans up a page that stays open, and runs this effect
      // again before the microtask.
      queueMicrotask(() => {
        if (openOn.current !== environmentId) drop(link);
      });
    };
  }, [link, environmentId, drop]);
}

/**
 * Its button opens the picker, and so does a link to the service, once the
 * bots have been read, including when the service already has bots.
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
  const canPick = (catalogueId: string): boolean => {
    const listing = listings.find(({ key }) => key === catalogueId);
    return (
      canEdit &&
      listing?.standing === "connected" &&
      (catalogueId === "gitlab" || addToBotTitle(catalogueId) !== null) &&
      takesBots(listing.service) &&
      listedBots(connectorBots(listing.service, usage)) !== null
    );
  };
  if (environmentId !== null && typeof usage === "object") {
    if (link !== null && link !== taken && isLinkFor(link, environmentId)) {
      setTaken(link);
      show(canPick(link.catalogueId) ? link.catalogueId : null);
    } else if (openFor !== null && !canPick(openFor)) {
      // A later read must not bring back a picker this one took away.
      setOpen(null);
    }
  }
  return { openFor, onOpenFor: show };
}
