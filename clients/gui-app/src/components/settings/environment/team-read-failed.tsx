import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useConfigurationName } from "./team-pick-label";

export function TeamReadFailed(props: {
  readonly message: string;
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <p
      role="status"
      className="flex flex-wrap items-baseline gap-x-1 wrap-anywhere text-ui-sm text-muted-foreground"
    >
      {props.message}
      <TeamReadRetry onRetry={props.onRetry} />
    </p>
  );
}

export function TeamReadRetry(props: {
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <Button type="button" variant="link" size="inline" onClick={props.onRetry}>
      Retry
    </Button>
  );
}

export function ConfigurationReadFailed(props: {
  readonly page: string;
  readonly onRetry: () => void;
}): ReactNode {
  const name = useConfigurationName();
  return (
    <TeamReadFailed
      message={`Couldn't read ${name}'s ${props.page}.`}
      onRetry={props.onRetry}
    />
  );
}
