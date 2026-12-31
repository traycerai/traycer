import { useEffect, useRef, useState, type RefObject } from "react";
import { normalizeConnectorReturnCode } from "@traycer-clients/shared/environment/configuration-connector-returns";
import {
  returnActions,
  type ConnectorPreview,
  type ReturnView,
} from "./connector-return-broker";

interface CodeLookup {
  readonly code: string;
  epoch: number | null;
  result: ConnectorPreview | null;
}

/** Looks up the code typed in `input`, and sends it once it was recognised. */
export function useReturnCode(
  view: ReturnView,
  input: RefObject<HTMLInputElement | null>,
): {
  readonly preview: ConnectorPreview | null;
  readonly lookup: (raw: string) => void;
  readonly submit: () => void;
} {
  const last = useRef<CodeLookup | null>(null);
  const expiry = useRef<number | undefined>(undefined);
  const [preview, setPreview] = useState<ConnectorPreview | null>(null);
  const actions = returnActions(view);
  useEffect(
    () => () => {
      window.clearTimeout(expiry.current);
      last.current = null;
    },
    [],
  );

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

  function lookup(raw: string) {
    const code = normalizeConnectorReturnCode(raw);
    setPreview(null);
    // Incomplete edits hide the result without spending another guess if
    // the same code is restored, even while its lookup is still in flight.
    if (code === null) return;
    const prior = last.current;
    if (
      prior?.code === code &&
      prior.epoch !== null &&
      actions.previewDeadline(prior.epoch) !== null
    ) {
      setPreview(prior.result);
      return;
    }
    const entry: CodeLookup = { code, epoch: null, result: null };
    last.current = entry;
    window.clearTimeout(expiry.current);
    entry.epoch = actions.preview(
      code,
      () => input.current !== null && last.current === entry,
      (result) => {
        if (last.current !== entry || entry.epoch === null || !input.current)
          return;
        const deadline = actions.previewDeadline(entry.epoch);
        if (deadline === null) return;
        if (result.kind === "error") last.current = null;
        else entry.result = result;
        expireAt(deadline);
        if (normalizeConnectorReturnCode(input.current.value) === code)
          setPreview(result);
      },
    );
    const deadline =
      entry.epoch === null ? null : actions.previewDeadline(entry.epoch);
    if (deadline === null) last.current = null;
    else expireAt(deadline);
  }

  function submit() {
    const code = normalizeConnectorReturnCode(input.current?.value ?? "");
    if (
      preview?.kind === "verified" &&
      code !== null &&
      last.current?.code === code &&
      last.current.epoch !== null &&
      last.current.result === preview &&
      actions.previewDeadline(last.current.epoch) !== null
    )
      actions.submit({ kind: "code", code });
  }

  return { preview, lookup, submit };
}
