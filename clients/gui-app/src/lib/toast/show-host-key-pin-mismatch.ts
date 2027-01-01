import { toast } from "sonner";
import { readHostNameSnapshot } from "@/lib/host/local-host-id-snapshot";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { hostKeyPinMismatchToast } from "@/lib/toast/channels";

/** Says that a computer was refused because its key is not the remembered one. */
export function showHostKeyPinMismatch(
  hostId: string,
  displayName: string | null,
): void {
  const name =
    displayName?.trim() || readHostNameSnapshot(hostId)?.trim() || hostId;
  toast.warning(`Connection blocked because the key for ${name} changed.`, {
    id: hostKeyPinMismatchToast(hostId).id,
    action: {
      label: "Open Hosts",
      onClick: (event) => {
        if (!navigateToSettingsSection("host")) event.preventDefault();
      },
    },
  });
}
