import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { isPlainEnter } from "@/lib/keybindings/plain-enter";
import type { HostChoice } from "./host-choice-model";

function sameHostIdentity(previous: HostChoice, current: HostChoice): boolean {
  return (
    previous.hostId === current.hostId &&
    previous.kind === current.kind &&
    previous.name === current.name &&
    previous.local === current.local &&
    previous.ownerKey === current.ownerKey &&
    previous.ownerLabel === current.ownerLabel &&
    previous.qualifiers?.platform === current.qualifiers?.platform &&
    previous.qualifiers?.registeredAt === current.qualifiers?.registeredAt
  );
}

/** Disabled rows can be inspected. A change in eligibility always revokes the highlight. */
function sameRow(
  previous: HostChoice,
  current: HostChoice | undefined,
): boolean {
  return (
    current !== undefined &&
    previous.disabled === current.disabled &&
    sameHostIdentity(previous, current) &&
    previous.ready === current.ready &&
    previous.offline === current.offline &&
    previous.immediate === current.immediate &&
    previous.wakeTermsKey === current.wakeTermsKey &&
    previous.consequence === current.consequence &&
    previous.detail === current.detail
  );
}

/** Compare two scoped versions of the same option at the point of activation. */
export function sameChoice(
  previous: HostChoice,
  current: HostChoice | undefined,
): boolean {
  return !previous.disabled && sameRow(previous, current);
}

interface GestureInput {
  readonly rows: readonly HostChoice[];
  readonly search: string;
  readonly selectedId: string | null;
  readonly shortlist: boolean;
  readonly onChoose: (id: string) => void;
}

type Navigation = "ArrowUp" | "ArrowDown" | "Home" | "End";

function nextIndex(
  key: Navigation,
  current: number,
  count: number,
  startAfterChecked: boolean,
): number {
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (current >= 0)
    return (current + (key === "ArrowDown" ? 1 : -1) + count) % count;
  if (key === "ArrowUp") return count - 1;
  return startAfterChecked && count > 1 ? 1 : 0;
}

/** Bind intent to what the person saw. A refresh can revoke it, but only input can arm it. */
export function useHostChoiceGestures({
  rows,
  search,
  selectedId,
  shortlist,
  onChoose,
}: GestureInput) {
  const [highlight, setHighlight] = useState<HostChoice | null>(null);
  const [showHint, setShowHint] = useState(false);
  const searchEdited = useRef(false);
  const bareEnter = useRef<HostChoice | null>(null);
  const pressed = useRef<HostChoice | "cancelled" | null>(null);

  const current =
    highlight === null
      ? undefined
      : rows.find((row) => row.hostId === highlight.hostId);
  const active =
    highlight !== null && sameRow(highlight, current) ? current : undefined;
  if (highlight !== null && !active) setHighlight(null);

  useLayoutEffect(() => {
    const sole =
      rows.length === 1 && search.trim() !== "" ? rows[0] : undefined;
    if (searchEdited.current) {
      bareEnter.current =
        sole && !sole.disabled && !sole.immediate ? sole : null;
      searchEdited.current = false;
    } else if (
      bareEnter.current !== null &&
      !sameChoice(bareEnter.current, sole)
    ) {
      bareEnter.current = null;
    }

    const down = pressed.current;
    if (
      down &&
      down !== "cancelled" &&
      !sameChoice(
        down,
        rows.find((row) => row.hostId === down.hostId),
      )
    ) {
      pressed.current = "cancelled";
    }
  });

  function clearIntent(): void {
    bareEnter.current = null;
    if (pressed.current !== null) pressed.current = "cancelled";
    setHighlight(null);
    setShowHint(false);
  }

  function navigate(
    key: Navigation,
    keyboardOrigin: HostChoice | undefined,
  ): HostChoice | null {
    clearIntent();
    if (rows.length === 0) return null;
    // Inspection revokes activation. Only a fresh move can use the inspected
    // row as its starting point, and only while the same row is still live.
    const origin = active ?? keyboardOrigin;
    const index = origin ? rows.findIndex((row) => sameRow(origin, row)) : -1;
    const row =
      rows[
        nextIndex(
          key,
          index,
          rows.length,
          shortlist && rows[0].hostId === selectedId,
        )
      ];
    setHighlight(row);
    return row;
  }

  function enter(event: KeyboardEvent<HTMLElement>): void {
    if (!isPlainEnter(event)) return;
    event.preventDefault();
    if (
      event.repeat ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return;
    if (active?.disabled) return;
    const choice = active ?? bareEnter.current;
    if (
      choice &&
      sameChoice(
        choice,
        rows.find((row) => row.hostId === choice.hostId),
      )
    ) {
      onChoose(choice.hostId);
    } else {
      setShowHint(rows.some((row) => !row.disabled));
    }
  }

  return {
    active,
    showHint,
    clearIntent,
    navigate,
    enter,
    editSearch() {
      clearIntent();
      searchEdited.current = true;
    },
    pointerDown(choice: HostChoice) {
      pressed.current = choice;
    },
    cancelPointer() {
      pressed.current = "cancelled";
    },
    click(choice: HostChoice, detail: number) {
      const down = pressed.current;
      pressed.current = null;
      // A synthesized AT click has no preceding pointer gesture and detail zero.
      if (
        choice.disabled ||
        down === "cancelled" ||
        (down ? !sameChoice(down, choice) : detail > 0)
      )
        return;
      onChoose(choice.hostId);
    },
  };
}
