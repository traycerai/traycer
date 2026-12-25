import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  type ReactNode,
} from "react";
import { onCommand, post } from "../bridge";

/** True inside the bar, whose one button is Paste and is drawn by the app. */
export const InBar = createContext(false);

export function FocusKeepingButton(props: {
  readonly children: ReactNode;
  readonly onClick: () => void;
}) {
  return use(InBar) ? (
    <BarPaste paste={props.onClick} />
  ) : (
    <CalloutButton press={props.onClick}>{props.children}</CalloutButton>
  );
}

function BarPaste({ paste }: { readonly paste: () => void }) {
  const run = useEffectEvent(paste);
  useEffect(() => {
    post({ type: "canPaste", value: true });
    const stop = onCommand((command) => {
      if (command.type === "paste") run();
    });
    return () => {
      stop();
      post({ type: "canPaste", value: false });
    };
  }, []);
  return null;
}

/** An item of the selection callout. The press leaves the keyboard up. */
function CalloutButton({
  children,
  press,
}: {
  readonly children: ReactNode;
  readonly press: () => void;
}) {
  return (
    <button
      type="button"
      data-text-entry-popup=""
      className="h-10 shrink-0 rounded-full px-3 text-ui-base font-medium active:bg-foreground/10"
      onPointerDown={(event) => {
        event.preventDefault();
      }}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onTouchEnd={(event) => {
        // A click would come with a focus change of its own.
        event.preventDefault();
        const touch = event.changedTouches.item(0);
        const box = event.currentTarget.getBoundingClientRect();
        if (
          touch !== null &&
          touch.clientX >= box.left &&
          touch.clientX <= box.right &&
          touch.clientY >= box.top &&
          touch.clientY <= box.bottom
        )
          press();
      }}
      onClick={press}
    >
      {children}
    </button>
  );
}
