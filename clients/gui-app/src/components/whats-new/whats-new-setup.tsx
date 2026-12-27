import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { SetupStep } from "@/components/whats-new/building/scene";
import type { TourSetup } from "@/components/whats-new/tour-setup";
import { SETUP } from "@/components/whats-new/whats-new-words";
import { keepNoticesAbove } from "@/components/ui/notice-clearance";
import { cn } from "@/lib/utils";

/** The ground floor while this computer is set up: a panel, and its words. */
export function WhatsNewSetup(props: {
  readonly setup: TourSetup;
  readonly step: SetupStep;
  readonly goLabel: string;
  readonly onGo: () => void;
  /** The way to the other screens. */
  readonly nav: ReactNode;
}): ReactNode {
  const { setup, step } = props;
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  useLayoutEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);
  const words = SETUP[step];
  // The panel has the button that imports: this one is the way past it.
  const passes = step === "work" && setup.nothingBrought;
  return (
    <>
      <div
        className="whats-new-setup whats-new-panel theme-base-dark"
        data-owns-arrows=""
      >
        {setup.panels[step]}
      </div>
      <section
        ref={keepNoticesAbove}
        className="whats-new-copy whats-new-copy-floor"
      >
        <div className="whats-new-now">
          <span className="whats-new-label">{words.label}</span>
          <h1 ref={headingRef} tabIndex={-1}>
            {words.heading}
          </h1>
          <p>{words.text}</p>
        </div>
        <div className="whats-new-way">
          <button
            type="button"
            className={cn("whats-new-go", passes && "whats-new-go-past")}
            onClick={props.onGo}
          >
            {passes ? "Skip this" : props.goLabel}
          </button>
          {props.nav}
        </div>
      </section>
    </>
  );
}
