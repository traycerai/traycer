import { useEffect, useRef } from "react";
import { toast as sonner, useSonner } from "sonner";
import { toast } from "../../../shell/toast";

/** Shows what the reference app's hooks report in this app's own toast. */
export function ToastBridge() {
  const { toasts } = useSonner();
  const shown = useRef(new Map<string | number, string>());
  useEffect(() => {
    const live = new Set(toasts.map(({ id }) => id));
    for (const id of shown.current.keys())
      if (!live.has(id)) shown.current.delete(id);
    for (const { id, title, description, type, action } of toasts) {
      const message = [title, description]
        .filter((part): part is string => typeof part === "string")
        .join(" ");
      if (message.length === 0 || shown.current.get(id) === message) continue;
      shown.current.set(id, message);
      // Nothing here times a message out, and one that stayed would hide the
      // next with the same id.
      sonner.dismiss(id);
      toast({
        message,
        tone: type === "success" || type === "error" ? type : undefined,
        action:
          typeof action === "object" &&
          action !== null &&
          "onClick" in action &&
          typeof action.label === "string"
            ? {
                label: action.label,
                onPress: () => Reflect.apply(action.onClick, undefined, [{}]),
              }
            : undefined,
      });
    }
  }, [toasts]);
  return null;
}
