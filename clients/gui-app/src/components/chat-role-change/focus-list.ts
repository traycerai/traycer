import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";

/**
 * Where the focus starts in a list that opens: in its search, unless a finger
 * would bring up the keyboard with it. Else no entry takes the focus by itself.
 */
export function focusList(event: Event): void {
  if (!(event.currentTarget instanceof HTMLElement)) return;
  const search = event.currentTarget.querySelector("[cmdk-input]");
  const list = event.currentTarget.querySelector("[cmdk-list]");
  const first = isCoarsePointer() ? list : (search ?? list);
  if (!(first instanceof HTMLElement)) return;
  event.preventDefault();
  first.focus();
}
