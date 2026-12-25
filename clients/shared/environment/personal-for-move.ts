import { z } from "zod";
import type { EnvironmentMovePersonal } from "@traycer/protocol/host/environment/move-contracts";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { PATH_ID_PATTERN } from "../host-client/path-id";
import { profileRecordsSessionResponseSchema } from "../host-client/profile-record-actions";
import { ITEM_ROUTE_KINDS } from "./authn-environment-schemas";
import {
  readConfigurationItems,
  readConnectorSecrets,
} from "./configuration-settings";
import {
  errorBodyCode,
  type EnvironmentCloud,
  parseSettings,
  sendSettings,
} from "./environment-cloud";

/** The app's read for the Move sheet, including only the IDs of live provider keys. */
export interface PersonalForMove {
  readonly personal: NonNullable<EnvironmentMovePersonal>;
  readonly providerKeysInUse?: ProviderId[];
}

/** {@link PersonalForMove}, with the Personal it was read from. */
export interface PersonalForMoveRead {
  /**
   * Personal's id as `/me` answered it. `/me` creates Personal on first use,
   * so this names it even before `environment.list` lists it.
   */
  readonly environmentId: string;
  readonly comparison: PersonalForMove;
}

export const PERSONAL_FOR_MOVE_MAX_ITEMS = 4096;

/** Neither auto policy nor local skills are rows a move compares. */
const NOT_COMPARED_KINDS: ReadonlySet<string> = new Set([
  "auto_policy",
  "skill",
]);

const environmentMeSchema = z.object({
  environmentId: z.string().regex(PATH_ID_PATTERN),
});

/**
 * `null` when Personal could not be read whole (over the bound too): the computer
 * then answers unavailable rather than draw from part of it.
 */
export async function readPersonalForMove(
  cloud: EnvironmentCloud,
): Promise<PersonalForMoveRead | null> {
  try {
    const { environmentId } = parseSettings(
      await sendSettings(cloud, "GET", "api/v3/environments/me", null),
      environmentMeSchema,
    );
    const [read, secrets, records] = await Promise.all([
      readConfigurationItems(cloud, environmentId, ITEM_ROUTE_KINDS, []),
      readConnectorSecrets(cloud, environmentId, null),
      sendSettings(
        cloud,
        "GET",
        `api/v3/environments/${encodeURIComponent(environmentId)}/profile-records`,
        null,
      ),
    ]);
    const items = read.items
      .filter((item) => !NOT_COMPARED_KINDS.has(item.kind))
      .map(({ kind, key, os, value }) => ({ kind, key, os, value }));
    if (items.length > PERSONAL_FOR_MOVE_MAX_ITEMS || !cloud.onOriginSignIn())
      return null;
    const personal = { items, holdsSecrets: secrets.length > 0 };
    if (records.status === 404 && errorBodyCode(records.body) === null)
      return { environmentId, comparison: { personal } };
    const list = parseSettings(records, profileRecordsSessionResponseSchema);
    return {
      environmentId,
      comparison: {
        personal,
        providerKeysInUse: list.enabled
          ? list.providerKeys
              .filter((row) => row.state === "live")
              .map((row) => row.providerId)
          : [],
      },
    };
  } catch {
    return null;
  }
}
