import { use, type ReactNode } from "react";
import { ChatComposerBannerPortal } from "@/components/chat/composer/chat-composer-banner-portal";
import { ChatRetirementHoldContext } from "@/components/chat/composer/chat-retirement-hold-context";

export function ChatRetirementHoldBanner(): ReactNode {
  if (!use(ChatRetirementHoldContext)) return null;
  return (
    <ChatComposerBannerPortal>
      <div
        role="status"
        className="mx-4 rounded-md border border-canvas-border/70 bg-canvas px-3 py-2 text-ui-sm text-muted-foreground"
      >
        Waiting for the previous run to stop. Your message is saved and will
        continue when it stops.
      </div>
    </ChatComposerBannerPortal>
  );
}
