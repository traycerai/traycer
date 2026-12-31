import type { ReactNode } from "react";
import { Link2 } from "lucide-react";
import { toast } from "sonner";
import { isCanonicalReleaseCandidate } from "@traycer-clients/shared/host-version/release-line";
import { taskAddressPath } from "@traycer-clients/shared/task-address";
import { reportCopyError } from "@/components/courier/use-copy-text-entry";
import { ContextMenuItem } from "@/components/ui/context-menu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { getClientAppVersion } from "@/lib/app-version";
import { webOriginOf } from "@/lib/auth/platform-base-url";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";

const COPIED_RESET_MS = 1600;

function toastLinkCopied(): void {
  toast.success("Link copied");
}

/**
 * Copies the task's address in the web app, without this window's tab. Not
 * drawn where the app has no public address: the link would open nothing.
 */
export function CopyTaskLinkMenuItem(props: {
  readonly epicId: string;
  readonly menu: "context" | "dropdown";
}): ReactNode {
  const webAppBaseUrl = useRunnerHostOrNull()?.webAppBaseUrl ?? null;
  const { copy } = useClipboardCopy({
    resetMs: COPIED_RESET_MS,
    onSuccess: toastLinkCopied,
    onError: reportCopyError,
  });
  const origin = webAppBaseUrl === null ? null : webOriginOf(webAppBaseUrl);
  if (origin === null) return null;
  // The candidate site can be live before the first stable site.
  const version = getClientAppVersion();
  const release =
    version !== null && isCanonicalReleaseCandidate(version)
      ? "?release=rc"
      : "";
  const Item = props.menu === "context" ? ContextMenuItem : DropdownMenuItem;
  return (
    <Item
      onSelect={() =>
        copy(`${origin}${taskAddressPath(props.epicId, null)}${release}`)
      }
      data-testid="copy-task-link"
    >
      <Link2 />
      Copy link
    </Item>
  );
}
