import { useEffect, useEffectEvent, type ComponentProps } from "react";
import { LocalProviderSignInDialog as BrowserSignIn } from "@/components/settings/panels/local-provider-sign-in-dialog";
import { useNavigator } from "../../../shell/navigator";
import { toast } from "../../../shell/toast";
import { openSignInTerminal } from "../../../tools/terminal";
import { useSettings } from "../../frame";

type Props = ComponentProps<typeof BrowserSignIn>;

/** The reference's dialog, whose terminal sign-in opens this app's terminal. */
export function LocalProviderSignInDialog(props: Props) {
  return props.mode === "terminal" ? (
    <TerminalSignIn {...props} />
  ) : (
    <BrowserSignIn {...props} />
  );
}

function TerminalSignIn({
  state,
  hostId,
  admitScopedStart,
  beforeWrite,
  onClose,
}: Props) {
  const navigator = useNavigator();
  const { computer } = useSettings();
  const open = useEffectEvent(async (left: AbortSignal) => {
    try {
      const admission = await (beforeWrite?.(true, left) ??
        admitScopedStart?.());
      try {
        if (left.aborted || admission?.signal.aborted === true) return;
        await openSignInTerminal(
          navigator,
          computer,
          null,
          hostId,
          state.providerId,
        );
      } finally {
        admission?.release();
      }
    } catch (error) {
      if (!left.aborted)
        toast({
          tone: "error",
          message:
            error instanceof Error
              ? error.message
              : "Couldn’t open a sign-in terminal.",
        });
    }
    if (!left.aborted) onClose();
  });
  useEffect(() => {
    const lifetime = new AbortController();
    toast({ symbol: "terminal", message: "Opening sign-in terminal" });
    // A replayed mount ends its first run before anything is sent.
    queueMicrotask(() => {
      if (!lifetime.signal.aborted) void open(lifetime.signal);
    });
    return () => lifetime.abort();
  }, []);
  return null;
}
