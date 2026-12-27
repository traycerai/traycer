import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { AuthService } from "@/lib/auth/auth-service";
import { subscribeSignInLifetime } from "@/lib/auth/sign-in-lifetime";
import { signedInViewer } from "@/hooks/environment/use-save-notice";
import { environmentPickValue } from "@/lib/settings-environment-pages";
import {
  readEnvironmentPickSnapshot,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";

import type { McpToolToggles } from "./mcp-servers-model";

export type ToolUndo = (
  restore: ((before: McpToolToggles) => void) | null,
) => void;

// A notice belongs to this window, including while Settings is closed.
const notices = new Map<string, () => void>();

export function dismissToolUndo(serverId: string): void {
  notices.get(serverId)?.();
}

/** Follow the press from the start of the write, so leaving and returning
 * before its answer cannot bring an old Undo back. */
export function prepareToolUndo(input: {
  readonly serverId: string;
  readonly name: string;
  readonly before: McpToolToggles;
  readonly enabled: boolean;
  readonly auth: AuthService;
  readonly origin: EnvironmentCloud;
}): ToolUndo {
  const { serverId, name, enabled, auth, origin } = input;
  const id = uuidv4();
  const viewer = signedInViewer();
  const pick = environmentPickValue(readEnvironmentPickSnapshot());
  let shown = false;
  const current = (): boolean => notices.get(serverId) === cancel;
  const dispose = (): void => {
    if (!current()) return;
    notices.delete(serverId);
    stopAuth();
    stopPick();
  };
  function cancel(): void {
    dispose();
    if (shown) toast.dismiss(id);
  }
  const valid = (): boolean =>
    origin.onOriginSignIn() &&
    viewer === signedInViewer() &&
    pick === environmentPickValue(readEnvironmentPickSnapshot());
  const check = (): void => {
    if (!valid()) cancel();
  };
  const stopAuth = subscribeSignInLifetime(auth, check);
  const stopPick = useSettingsEnvironmentPickStore.subscribe(check);
  notices.set(serverId, cancel);
  return (restore) => {
    if (!current()) return;
    if (!restore || !valid()) return dispose();
    shown = true;
    toast(`All ${name} tools turned ${enabled ? "on" : "off"}`, {
      id,
      duration: 8000,
      onDismiss: dispose,
      onAutoClose: dispose,
      action: {
        label: "Undo",
        onClick: (event) => {
          event.currentTarget.blur();
          if (!current()) return;
          dispose();
          if (valid()) restore(input.before);
        },
      },
    });
  };
}
