import { Ellipsis, Settings, UserRound } from "lucide-react";
import type { JoinedEnvironment } from "@/components/environments/environment-view";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";

export function EnvironmentOptions(props: {
  readonly home: JoinedEnvironment;
  readonly onSettings: () => void;
  readonly onMembers: (() => void) | null;
  readonly onDelete: (() => void) | null;
}) {
  const { home } = props;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={home.name + " options"}
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-max">
        <DropdownMenuItem onSelect={props.onSettings}>
          <Settings />
          Open settings
        </DropdownMenuItem>
        {props.onMembers ? (
          <DropdownMenuItem onSelect={props.onMembers}>
            <UserRound />
            Members
          </DropdownMenuItem>
        ) : null}
        {home.isDefault ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>
              {home.owner} must keep {home.name}.
            </DropdownMenuLabel>
          </>
        ) : null}
        {props.onDelete &&
        !home.isDefault &&
        home.capabilities.includes("delete") ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={props.onDelete}>
              Delete
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
