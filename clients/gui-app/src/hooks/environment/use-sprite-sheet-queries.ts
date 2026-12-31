import { useMemo } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EnvironmentSpriteSheetsListResponse } from "@traycer/protocol/host/environment/sprite-sheets";
import {
  useHostQuery,
  useHostQueryWithResponseMap,
  type SingleHostQueryResult,
} from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  SPRITE_SHEETS_READ_METHOD,
  spriteSheetImagesGeneration,
  takeSpriteSheetRead,
  type SpriteSheetReadVerdict,
} from "@/lib/task-bots/sprite-sheet-images";

export const SPRITE_SHEETS_LIST_METHOD =
  "environment.configuration.spriteSheets.list";

/** A sheet the computer's list does not hold. */
export const SPRITE_SHEET_ABSENT = "absent";
/** A sheet of a computer whose list says nothing: unanswered, or not served. */
export const SPRITE_SHEET_UNLISTED = "unlisted";

/** How long an answer that is not an image under its own hash stands. */
const UNHASHED_READ_STANDS_MS = 5 * 60_000;

/**
 * The sheets environment `environmentId` holds on `client`'s computer.
 * `environmentId` is null only while the caller knows none, when the read is
 * off; the empty id is never sent. `poll` reads the list again at the
 * configuration cadence while the caller is mounted and the window attended.
 */
export function useSpriteSheetsListQuery(
  client: HostClient<HostRpcRegistry> | null,
  environmentId: string | null,
  enabled: boolean,
  poll: boolean,
): SingleHostQueryResult<EnvironmentSpriteSheetsListResponse> {
  const params = useMemo(
    () => ({ environmentId: environmentId ?? "" }),
    [environmentId],
  );
  return useHostQuery<HostRpcRegistry, typeof SPRITE_SHEETS_LIST_METHOD>({
    client,
    method: SPRITE_SHEETS_LIST_METHOD,
    params,
    cacheKeyIdentity: undefined,
    options: { enabled: enabled && environmentId !== null, poll },
  });
}

function staleTimeOfRead(
  listedAs: string,
  answer: SpriteSheetReadVerdict | undefined,
): number {
  const hashed =
    listedAs !== SPRITE_SHEET_UNLISTED && listedAs !== SPRITE_SHEET_ABSENT;
  if (!hashed || answer?.outcome !== "read") return UNHASHED_READ_STANDS_MS;
  return answer.sha256 === listedAs ? Infinity : 0;
}

/**
 * The image of `sheet`, read from `client`'s computer. The image goes to the
 * app's held sheets as the answer arrives; the cache keeps what the computer
 * said of it. `listedAs` is the sheet's hash in that computer's list,
 * {@link SPRITE_SHEET_ABSENT} or {@link SPRITE_SHEET_UNLISTED}: a hash that
 * moves is a new read, and the image of that hash stands for good. An image
 * of another hash, read as the sheet changed under the list, never stands:
 * the list coming back to this hash must not find it. Any other answer
 * stands five minutes, and with no list to follow the image is
 * asked for again at that pace while a caller is mounted and the window
 * attended. A failed read is not sent again here: the caller asks the next
 * computer.
 */
export function useSpriteSheetReadQuery(
  client: HostClient<HostRpcRegistry> | null,
  sheet: {
    /** Null only while the caller knows none, when the read is off. */
    readonly environmentId: string | null;
    readonly fileName: string;
    readonly listedAs: string;
  },
  enabled: boolean,
): SingleHostQueryResult<SpriteSheetReadVerdict> {
  const { environmentId, fileName, listedAs } = sheet;
  const params = useMemo(
    () => ({ environmentId: environmentId ?? "", fileName }),
    [environmentId, fileName],
  );
  const cacheKeyIdentity = useMemo(() => [listedAs], [listedAs]);
  const unlisted = listedAs === SPRITE_SHEET_UNLISTED;
  return useHostQueryWithResponseMap<
    HostRpcRegistry,
    typeof SPRITE_SHEETS_READ_METHOD,
    SpriteSheetReadVerdict,
    number
  >({
    client,
    method: SPRITE_SHEETS_READ_METHOD,
    params,
    cacheKeyIdentity,
    captureRequestContext: spriteSheetImagesGeneration,
    mapResponse: ({ response, requestContext }) =>
      takeSpriteSheetRead(
        params.environmentId,
        fileName,
        response,
        requestContext ?? spriteSheetImagesGeneration(),
      ),
    options: {
      enabled: enabled && environmentId !== null,
      retry: false,
      staleTime: (query) => staleTimeOfRead(listedAs, query.state.data),
      // An answer lives only while a mark follows this hash: once the list
      // moves, what was said under the hash it left is forgotten, so a
      // sheet removed and added back elsewhere is read, not remembered.
      gcTime: 0,
      poll: unlisted,
    },
  });
}

/**
 * Has every list of sheets, and every sheet image a mark is waiting on or
 * drawing with no list hash behind it, read again: this device has just
 * changed a sheet.
 */
export function invalidateSpriteSheetReads(
  queryClient: QueryClient,
): Promise<void> {
  return queryClient.invalidateQueries({
    predicate: (query) =>
      hostQueryKeys.matchesMethodOnAnyHost(
        query.queryKey,
        SPRITE_SHEETS_LIST_METHOD,
      ) ||
      hostQueryKeys.matchesMethodOnAnyHost(
        query.queryKey,
        SPRITE_SHEETS_READ_METHOD,
      ),
  });
}
