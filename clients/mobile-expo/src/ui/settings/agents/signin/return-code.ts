import { useEffect, useRef, useState } from "react";
import { normalizeConnectorReturnCode } from "@traycer-clients/shared/environment/configuration-connector-returns";
import {
  returnActions,
  type ConnectorPreview,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";

interface Lookup {
  readonly code: string;
  epoch: number | null;
  result: ConnectorPreview | null;
}

/** "7k4mq2xd" as the return page shows it: "7K4M-Q2XD". */
function shownCode(typed: string): string {
  const code = typed
    .replace(/[^a-zA-Z0-9]/g, "")
    .toUpperCase()
    .slice(0, 8);
  return code.length > 4 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

/** Looks up a typed return code, and sends it once it was recognised. */
export function useReturnCode(view: ReturnView) {
  const actions = returnActions(view);
  const [shown, setShown] = useState("");
  const [preview, setPreview] = useState<ConnectorPreview | null>(null);
  const typed = useRef<string | null>(null);
  const last = useRef<Lookup | null>(null);
  const expiry = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      window.clearTimeout(expiry.current);
      last.current = null;
    },
    [],
  );

  const deadlineOf = ({ epoch }: Lookup) =>
    epoch === null ? null : actions.previewDeadline(epoch);

  function expireAt(deadline: number) {
    window.clearTimeout(expiry.current);
    expiry.current = window.setTimeout(
      () => {
        last.current = null;
        setPreview(null);
      },
      Math.max(0, deadline - Date.now()),
    );
  }

  function type(text: string) {
    const next = shownCode(text);
    if (next === shown) return;
    setShown(next);
    const code = normalizeConnectorReturnCode(next);
    typed.current = code;
    const known = last.current;
    // Each lookup spends a guess, so a code typed again keeps its answer.
    if (code !== null && known?.code === code && deadlineOf(known) !== null) {
      setPreview(known.result);
      return;
    }
    setPreview(null);
    if (code === null) return;
    const entry: Lookup = { code, epoch: null, result: null };
    last.current = entry;
    window.clearTimeout(expiry.current);
    entry.epoch = actions.preview(
      code,
      () => last.current === entry,
      (result) => {
        const deadline = last.current === entry ? deadlineOf(entry) : null;
        if (deadline === null) return;
        if (result.kind === "error") last.current = null;
        else entry.result = result;
        expireAt(deadline);
        if (typed.current === code) setPreview(result);
      },
    );
    const deadline = deadlineOf(entry);
    if (deadline === null) last.current = null;
    else expireAt(deadline);
  }

  function submit() {
    const entry = last.current;
    if (
      entry?.result?.kind === "verified" &&
      preview === entry.result &&
      deadlineOf(entry) !== null
    )
      actions.submit({ kind: "code", code: entry.code });
  }

  return { shown, preview, type, submit };
}
