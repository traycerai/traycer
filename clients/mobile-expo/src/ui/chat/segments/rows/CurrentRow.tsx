import {
  createContext,
  useCallback,
  useContext,
  useSyncExternalStore,
} from "react";
import { AuthorColumn } from "../authors";
import type { ListItem, TranscriptItems } from "../items";
import { Row } from ".";
import { RowGuard } from "./RowGuard";

type ItemSource = Pick<TranscriptItems, "now" | "watch">;

const Source = createContext<ItemSource | null>(null);

export const ItemSourceProvider = Source.Provider;

/** Draws what a place in the list holds now, without the list taking part. */
export function CurrentRow({ place }: { place: ListItem }) {
  const source = useContext(Source);
  const item = useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        source?.watch(place, listener) ?? (() => undefined),
      [place, source],
    ),
    () => source?.now(place) ?? place,
  );
  return (
    <RowGuard item={item}>
      <AuthorColumn item={item}>
        <Row item={item} />
      </AuthorColumn>
    </RowGuard>
  );
}
