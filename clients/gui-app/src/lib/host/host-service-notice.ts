import { toast } from "sonner";
import {
  HOST_UPDATED_SERVICE_DISABLED_MESSAGE,
  HOST_UPDATE_NOTICES,
  HOST_UPDATE_SERVICE_DISABLED_MESSAGE,
  isServiceTaskNotOwnedMessage,
} from "@traycer-clients/shared/platform/host-service-notices";

const UPDATE_NOTICES: ReadonlySet<string> = new Set(
  Object.values(HOST_UPDATE_NOTICES),
);

/** Only a disabled service can be repaired by the banner's Enable action. */
export function isHostServiceDisabledNotice(message: string): boolean {
  return (
    message === HOST_UPDATE_SERVICE_DISABLED_MESSAGE ||
    message === HOST_UPDATED_SERVICE_DISABLED_MESSAGE
  );
}

/** Pending updates and service notices never count as failed updates. */
export function isHostServiceNotice(message: string): boolean {
  return (
    UPDATE_NOTICES.has(message) ||
    isServiceTaskNotOwnedMessage(message) ||
    isHostServiceDisabledNotice(message)
  );
}

export function toastHostServiceNotice(message: string): void {
  if (isHostServiceDisabledNotice(message)) {
    toast.warning(message);
    return;
  }
  toast.info(message);
}
