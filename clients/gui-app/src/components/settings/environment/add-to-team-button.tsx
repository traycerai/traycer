import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useOpenLink } from "@/lib/links/open-link";

export function AddToTeamButton(props: {
  readonly url: string;
  readonly disabled: boolean;
  readonly size: "sm" | "default";
  readonly variant: "default" | "outline";
  readonly className: string | undefined;
  readonly onOpen: (() => void) | undefined;
}): ReactNode {
  const openLink = useOpenLink();
  return (
    <Button
      type="button"
      size={props.size}
      variant={props.variant}
      className={props.className}
      disabled={props.disabled}
      onClick={(event) => {
        props.onOpen?.();
        void openLink(props.url, "app", event);
      }}
    >
      Add to a team
    </Button>
  );
}
