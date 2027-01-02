import type { ComponentProps, ReactNode } from "react";
import { toast } from "sonner";
import type { DraftsDialog } from "@/components/composer/drafts/drafts-dialog";
import { draftsDialog } from "@/components/late-parts";
import { OpeningSign } from "@/components/loading/opening-sign";
import { useLoadWhile } from "@/lib/deferred-window";

/** The drafts window, which loads when it first opens. Mounted only while open. */
export function DeferredDraftsDialog(
  props: ComponentProps<typeof DraftsDialog>,
): ReactNode {
  const loaded = useLoadWhile(draftsDialog, true, () => {
    toast.error("Couldn't open your drafts. Reload Traycer and try again.");
    props.onClose();
  });
  return loaded ? <draftsDialog.WhenLoaded {...props} /> : <OpeningSign />;
}
