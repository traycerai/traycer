import { useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { domMax, LazyMotion } from "motion/react";
import { SubagentChatView } from "@/components/chat/subagent-chat-view";
import { TaskWindowFrame } from "@/components/epic-canvas/dialogs/task-window-frame";
import { MobileNavDrawerSurface } from "@/components/layout/shell/mobile-nav-drawer-surface";
import { TaskMoveSurfaceLayer } from "@/components/task-move/task-move-moving";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import "@/index.css";

interface LayersProbeWindow extends Window {
  /** How often the dialog that opens with its popover was told of an Escape. */
  __dialogHeard?: number;
}

function hearEscape(): void {
  const probe = window as LayersProbeWindow;
  probe.__dialogHeard = (probe.__dialogHeard ?? 0) + 1;
}

/** Both layers mount in one commit, so both listen for one and the same key. */
function DialogWithItsPopover(): ReactNode {
  const [dialog, setDialog] = useState(false);
  const [popover, setPopover] = useState(false);
  return (
    <>
      <Button
        onClick={() => {
          setDialog(true);
          setPopover(true);
        }}
      >
        Open a dialog with its popover
      </Button>
      <Dialog open={dialog} onOpenChange={setDialog}>
        <DialogContent onEscapeKeyDown={hearEscape}>
          <DialogTitle>With a popover</DialogTitle>
          <Popover open={popover} onOpenChange={setPopover}>
            <PopoverTrigger>Its trigger</PopoverTrigger>
            <PopoverContent>In the popover</PopoverContent>
          </Popover>
        </DialogContent>
      </Dialog>
    </>
  );
}

function DialogOverDialog(): ReactNode {
  const [lower, setLower] = useState(false);
  const [upper, setUpper] = useState(false);
  return (
    <>
      <Button onClick={() => setLower(true)}>Open a dialog</Button>
      <Dialog open={lower} onOpenChange={setLower}>
        <DialogContent>
          <DialogTitle>Alpha</DialogTitle>
          <Button onClick={() => setUpper(true)}>Open another</Button>
          <Dialog open={upper} onOpenChange={setUpper}>
            <DialogContent>
              <DialogTitle>Beta</DialogTitle>
            </DialogContent>
          </Dialog>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Not modal, so that the button beside it can still be pointed at. */
function MenuBesideLabelled(): ReactNode {
  return (
    <div className="flex gap-64">
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button>Open menu</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>An entry</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <TooltipWrapper
        label="A label"
        side="bottom"
        sideOffset={undefined}
        align={undefined}
      >
        <Button>Labelled</Button>
      </TooltipWrapper>
    </div>
  );
}

/** A task that is migrating, beside its chat, which stays usable. */
function ChatBesideMigratingTask(): ReactNode {
  const [shown, setShown] = useState(false);
  const [openId, setOpenId] = useState<string | null>("a-subagent");
  const transcript = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  if (!shown) {
    return <Button onClick={() => setShown(true)}>Migrate a task</Button>;
  }
  return (
    <div className="flex gap-4">
      <div className="relative h-48 w-96">
        <TaskWindowFrame tabId="task" open view={null} onEscape={null}>
          <DialogTitle>Migrating the task</DialogTitle>
        </TaskWindowFrame>
      </div>
      <div className="w-96">
        <TooltipWrapper
          label="A label in the chat"
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <Button>Chat tool</Button>
        </TooltipWrapper>
        <div className="relative h-40">
          <SubagentChatView
            drillIn={{
              openId,
              open: setOpenId,
              close: () => setOpenId(null),
            }}
            messages={[]}
            bottomInset={0}
            scrollRef={scroll}
            transcriptRef={transcript}
          />
        </div>
      </div>
    </div>
  );
}

/**
 * The phone's navigation drawer over a popover, as the Resources panel lies
 * under it, with the window over a task that is being moved beside them.
 */
function PopoverBehindDrawer(): ReactNode {
  const [drawer, setDrawer] = useState(false);
  const [moving, setMoving] = useState(false);
  return (
    <LazyMotion features={domMax}>
      <Button onClick={() => setMoving(true)}>Move the task</Button>
      {moving ? (
        <div className="relative h-48 w-80">
          <TaskMoveSurfaceLayer>
            <DialogTitle>Moving the task</DialogTitle>
            <DialogDescription>In progress</DialogDescription>
          </TaskMoveSurfaceLayer>
        </div>
      ) : null}
      <Popover>
        <PopoverTrigger>Resources</PopoverTrigger>
        {/* As Resources does: the drawer takes the focus, and must not close it. */}
        <PopoverContent onFocusOutside={(event) => event.preventDefault()}>
          Resources panel
        </PopoverContent>
      </Popover>
      <Button onClick={() => setDrawer(true)}>Open the drawer</Button>
      <MobileNavDrawerSurface
        open={drawer}
        onOpenChange={setDrawer}
        widthClassName="w-3/4"
        groundClassName="bg-popover"
        label="Menu"
        followsOpenDrag={false}
      >
        <Button>Settings</Button>
      </MobileNavDrawerSurface>
    </LazyMotion>
  );
}

/** A sheet that goes inert while open, as the phone's task drawer does. */
function SheetTurnedReadOnly(): ReactNode {
  const [open, setOpen] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open a sheet</Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent inert={readOnly} aria-describedby={undefined}>
          <SheetTitle>In this task</SheetTitle>
          <Button onClick={() => setReadOnly(true)}>Repoint the task</Button>
        </SheetContent>
      </Sheet>
    </>
  );
}

export function EscapeLayersFixture(): ReactNode {
  return (
    <div className="flex flex-col items-start gap-4 p-8">
      <DialogWithItsPopover />
      <DialogOverDialog />
      <MenuBesideLabelled />
      <ChatBesideMigratingTask />
      <PopoverBehindDrawer />
      <SheetTurnedReadOnly />
    </div>
  );
}

const root = document.getElementById("root");
if (root !== null) createRoot(root).render(<EscapeLayersFixture />);
