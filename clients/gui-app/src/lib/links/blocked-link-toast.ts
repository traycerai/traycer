import { toast } from "sonner";
import { useAuthStore } from "@/stores/auth/auth-store";

/** The live toasts' closers by address; an address is held only that long. */
const closers = new Map<string, () => void>();

/**
 * Offers a link the browser blocked, so `open` runs inside a click. The
 * address can carry a one-use secret, so it lives only as long as the toast:
 * it goes when the button is used, on dismissal, when the sign-in it belongs
 * to ends ({@link dismissBlockedLink}), and at sign-out.
 */
export function showBlockedLinkToast(
  url: string,
  open: (url: string) => void,
): void {
  dismissBlockedLink(url);
  let held: string | null = url;
  const take = (): string | null => {
    const address = held;
    held = null;
    if (address === null) return null;
    closers.delete(address);
    stopWatchingAccount();
    return address;
  };
  const close = (): void => {
    if (take() !== null) toast.dismiss(id);
  };
  const stopWatchingAccount = useAuthStore.subscribe((next, previous) => {
    if (next.contextMetadata?.userId !== previous.contextMetadata?.userId) {
      close();
    }
  });
  const id = toast("Your browser needs a click to open this.", {
    duration: Infinity,
    action: {
      label: "Open",
      onClick: () => {
        const address = take();
        if (address !== null) open(address);
      },
    },
    onDismiss: () => void take(),
  });
  closers.set(url, close);
}

/** Takes back the offer for `url`, if one is up. */
export function dismissBlockedLink(url: string): void {
  closers.get(url)?.();
}
