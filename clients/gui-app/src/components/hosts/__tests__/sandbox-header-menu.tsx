import type { ReactNode } from "react";
import type { SandboxHeaderControls } from "@/components/hosts/sandbox-header-controls";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** The header's button and menu, as the host page lays them out. */
export function sandboxHeaderMenu(
  hostName: string,
  open: boolean | undefined,
): (controls: SandboxHeaderControls) => ReactNode {
  return (controls) => (
    <>
      {controls.primary}
      <DropdownMenu modal={false} open={open}>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label={`More actions for ${hostName}`}>
            More
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          {controls.verbs}
          {controls.copyDiagnostics}
          {controls.destroy}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
