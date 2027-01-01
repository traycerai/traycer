import type { ReactNode } from "react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useStartHostLandingDraft } from "@/hooks/host/use-start-host-landing-draft";

const PROMPT =
  "Use the traycer-sprite-sheets skill to create a 4 × 4 avatar sheet of friendly pixel-art robots. Give each bot a distinct silhouette and color. Show me the preview so I can choose whether to add it.";

export function CreateAvatarSheet({
  hostId,
  onStarted,
}: {
  readonly hostId: string;
  readonly onStarted: (() => void) | null;
}): ReactNode {
  const start = useStartHostLandingDraft(hostId, true, {
    restoreWorkspace: false,
  });
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => {
        if (
          start({
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: PROMPT }] },
            ],
          })
        ) {
          onStarted?.();
        } else {
          toast.error(
            "Couldn’t start a task on this computer. Check its connection and try again.",
          );
        }
      }}
    >
      <Plus aria-hidden="true" />
      Create avatar sheet
    </Button>
  );
}
