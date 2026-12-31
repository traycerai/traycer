import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { negotiatedSetPinnedServesLocalHome } from "@/lib/epic-pin-admission";
import { historyRowPeerId } from "@/lib/history-composition/history-row-peer";
import { useServingPeerHostId } from "@/lib/host/serving-decision";

/**
 * Check epic.setPinned 1.1 on the same host useEpicSetPinned will contact.
 * Use the row's listing or session host, following the window if unnamed.
 * Checking another host could enable a control whose dispatch is refused.
 * An unknown negotiation or absent method leaves local pins disabled until
 * the manifest confirms support.
 */
export function useEpicPinLocalHomeSupported(
  hostId: string | null | undefined,
): boolean {
  // The `null` arm falls back to the following client, which is exactly what
  // `useEpicSetPinned` does for a row that names no host.
  const client = useHostClientForHostId(hostId ?? null);
  const version = useHostNegotiatedMethodVersion(client, "epic.setPinned");
  return negotiatedSetPinnedServesLocalHome(version);
}

/** Consult the same computer that owns a History row's local pin. */
export function useHistoryRowLocalHomePinSupported(item: HistoryItem): boolean {
  const servingPeerId = useServingPeerHostId();
  const { listedByPeerId } = item;
  const hostId =
    readProcessHostRpcTierPlan().pool === null
      ? listedByPeerId
      : historyRowPeerId(
          listedByPeerId,
          servingPeerId,
          { home: "local", listedByPeerId },
          false,
        );
  const supported = useEpicPinLocalHomeSupported(hostId);
  return hostId !== null && supported;
}
