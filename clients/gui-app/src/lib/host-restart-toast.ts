import { toast } from "sonner";

// A busy host, removal or a management lock can decline a restart. This can
// clear on retry, so give feedback without inviting an issue report.
export function toastHostRestartDeclined(message: string): void {
  toast.info("Host not restarted", { description: message });
}

// Doctor can decline an install without queuing work, just like a restart. Use
// the pressed button's fixActionLabel so the notice names the right action.
export function toastHostRepairDeclined(action: string, message: string): void {
  toast.info(`${action} didn't run`, { description: message });
}

// Each restart surface already names the host. Confirm the request
// consistently across them.
export function toastHostRestartRequested(): void {
  toast.success("Host restart requested");
}
