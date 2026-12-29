import { createRoot } from "react-dom/client";
import { LazyMotion, domMax } from "motion/react";
import { useMobileEdgeSwipes } from "@/components/layout/shell/use-mobile-edge-swipes";
import { MobileNavDrawerSurface } from "@/components/layout/shell/mobile-nav-drawer-surface";
import { setMobileApp } from "@/lib/mobile-app";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import "@/index.css";

setMobileApp(true);

export function Fixture() {
  useMobileEdgeSwipes();
  const open = useMobileNavStore((s) => s.open);
  const setOpen = useMobileNavStore((s) => s.setOpen);
  return (
    <LazyMotion features={domMax} strict>
      <label>
        <input type="checkbox" /> Page control
      </label>
      <div
        data-testid="canvas"
        data-history-gesture-owner=""
        style={{ height: 90, touchAction: "pan-y" }}
      >
        Canvas
      </div>
      <MobileNavDrawerSurface
        open={open}
        onOpenChange={setOpen}
        widthClassName="w-3/4"
        groundClassName="bg-popover"
        label="Menu"
        followsOpenDrag={false}
      >
        <p>Tasks</p>
      </MobileNavDrawerSurface>
    </LazyMotion>
  );
}
const root = document.getElementById("root");
if (root === null) throw new Error("missing root");
createRoot(root).render(<Fixture />);
