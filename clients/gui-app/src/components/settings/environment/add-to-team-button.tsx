import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useOpenLink } from "@/lib/links/open-link";

export function AddToTeamButton(props: {
  readonly url: string;
  readonly disabled: boolean;
  readonly variant: "default" | "outline";
  readonly onOpen: () => void;
}): ReactNode {
  const openLink = useOpenLink();
  return (
    <Button
      type="button"
      size="sm"
      variant={props.variant}
      disabled={props.disabled}
      onClick={(event) => {
        props.onOpen();
        void openLink(props.url, "app", event);
      }}
    >
      Add to a team
    </Button>
  );
}
