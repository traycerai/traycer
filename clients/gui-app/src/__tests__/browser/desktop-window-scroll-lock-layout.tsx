import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

export function ScrollLockFixture(): ReactElement {
  return (
    <main
      className="relative flex h-safe-dvh w-full flex-col"
      data-testid="column"
    >
      <div data-testid="short-list" className="h-20 shrink-0 overflow-y-auto">
        Short list
      </div>
      <div data-testid="real-list" className="min-h-0 flex-1 overflow-y-auto">
        {Array.from({ length: 30 }, (_, index) => (
          <div key={index} className="h-12">
            Row {index}
          </div>
        ))}
      </div>
      <button data-testid="planted" className="absolute left-2 top-full">
        Planted
      </button>
      <Dialog>
        <DialogTrigger data-testid="open-dialog">Open dialog</DialogTrigger>
        <DialogContent>
          <DialogTitle>Modal</DialogTitle>
        </DialogContent>
      </Dialog>
    </main>
  );
}

function mountScrollLockLayout(): void {
  const root = document.querySelector("#root");
  if (!(root instanceof HTMLElement)) throw new Error("fixture root missing");
  createRoot(root).render(<ScrollLockFixture />);
}

mountScrollLockLayout();
