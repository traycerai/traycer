import { useState, useSyncExternalStore } from "react";
import type { CanvasElementLocator } from "@/lib/sandbox/canvas-bridge";
import { cn } from "@/lib/utils";
import type {
  CanvasFrameRegistry,
  CanvasSelectionFrame,
} from "./canvas-frame-registry";
import type { CanvasRetypeTarget } from "./canvas-inline-text-edit";
import { CanvasInlineTextEditor } from "./canvas-inline-text-editor";
import {
  sameCanvasElement,
  useCanvasSelectionStore,
  type CanvasSelection,
} from "./canvas-selection-store";

export type RetypeRequest = NonNullable<CanvasSelectionFrame["retype"]>;

/** A text field, with what it was opened on. */
export interface RetypeField {
  readonly request: RetypeRequest;
  readonly selection: CanvasSelection;
  readonly target: CanvasRetypeTarget;
}

interface SentField extends RetypeField {
  readonly saved: boolean;
}

/** The live text of the field's element, or `null` when it cannot be found. */
async function readRetypeText(
  registry: CanvasFrameRegistry,
  { request, selection, target }: RetypeField,
): Promise<string | null> {
  const isCurrent = (): boolean => {
    const entry = registry.get(selection.boardPath);
    return entry.bridge === request.bridge && entry.sha256 === request.sha256;
  };
  const { tid, marker } = request.element;
  let locator: CanvasElementLocator;
  if (tid !== null) locator = { tid };
  else if (marker !== null) locator = { marker };
  else return null;
  const element = isCurrent()
    ? await request.bridge.describeElement(locator).catch(() => null)
    : null;
  // The page it was typed on is gone and cannot say; the host still checks the
  // text against the file.
  if (!isCurrent()) return target.text;
  return element !== null && sameCanvasElement(request.element, element)
    ? (element.textSnapshot?.content ?? null)
    : null;
}

/**
 * The text fields over a board: the one open for typing, and those whose text
 * was sent. A sent field stays, whatever is selected next, until the board
 * shows its text or the person has seen why it was refused.
 */
export function CanvasRetypeFields({
  opened,
  boardPath,
  registry,
}: {
  readonly opened: RetypeField | null;
  readonly boardPath: string;
  readonly registry: CanvasFrameRegistry;
}) {
  const sha256 = useSyncExternalStore(
    registry.subscribe,
    () => registry.get(boardPath).sha256,
  );
  const capturing = useCanvasSelectionStore((state) => state.capturing);
  const [sentFields, setSentFields] = useState<readonly SentField[]>([]);
  // A saved text is in the board's next version, so its field goes with the
  // version it was typed on.
  const waiting = sentFields.filter(
    (field) => !field.saved || sha256 === field.request.sha256,
  );
  if (waiting.length !== sentFields.length) setSentFields(waiting);
  const isSent = waiting.some(
    ({ request }) => request.id === opened?.request.id,
  );
  const fields: readonly RetypeField[] =
    opened === null || isSent ? waiting : [...waiting, opened];
  if (fields.length === 0) return null;

  const close = ({ request: { id } }: RetypeField): void => {
    setSentFields((sent) => sent.filter(({ request }) => request.id !== id));
    if (registry.get(boardPath).retype?.id === id)
      registry.update(boardPath, { retype: null });
  };
  const setSent = (field: RetypeField, saved: boolean): void =>
    setSentFields((sent) => {
      const next: SentField = { ...field, saved };
      return sent.some(({ request }) => request.id === field.request.id)
        ? sent.map((other) =>
            other.request.id === field.request.id ? next : other,
          )
        : [...sent, next];
    });
  return (
    <div
      className={cn(
        "nokey pointer-events-none absolute inset-0 z-10",
        capturing && "invisible",
      )}
    >
      {fields.map((field) => (
        <CanvasInlineTextEditor
          key={field.request.id}
          selection={field.selection}
          target={field.target}
          readText={() => readRetypeText(registry, field)}
          onClose={() => close(field)}
          onSend={() => setSent(field, false)}
          onSaved={(sha256After) => {
            // An edit that changed nothing brings no version to wait for.
            if (sha256After === field.request.sha256) close(field);
            else setSent(field, true);
          }}
        />
      ))}
    </div>
  );
}
