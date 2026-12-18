// A model provider's API key that Traycer keeps for an environment (OpenCode's
// Anthropic, OpenAI, Mistral…), on the same broker as a provider's own key.
// The key is sent once and never read back: the list answers which providers
// have one. A provider a computer connected natively stays on that computer.
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  environmentPath,
  errorBodyCode,
  isSuccess,
  parseSettings,
  sendSettings,
  settingsRefusal,
  type EnvironmentCloud,
} from "./environment-cloud";

const modelProviderKeyRowSchema = lazySchema(() =>
  z.object({
    harnessId: z.string().min(1),
    modelProviderId: z.string().min(1),
    state: z.enum(["live", "removed"]),
  }),
);

const modelProviderKeysSchema = lazySchema(() =>
  z.object({ modelProviderKeys: z.array(z.unknown()) }),
);

/** Which model providers of one provider have a key, by model provider id. */
export interface ModelProviderKeyRead {
  readonly harnessId: string;
  readonly modelProviderId: string;
}

/** `GET …/model-provider-keys`: the live keys, never their values. */
export async function listModelProviderKeys(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<readonly ModelProviderKeyRead[]> {
  const answer = await sendSettings(
    cloud,
    "GET",
    `${environmentPath(environmentId)}/model-provider-keys`,
    null,
  );
  // An authn without the route has no keys to list.
  if (answer.status === 404 && errorBodyCode(answer.body) === null) return [];
  return parseSettings(answer, modelProviderKeysSchema).modelProviderKeys.flatMap(
    (row) => {
      const parsed = modelProviderKeyRowSchema.safeParse(row);
      return parsed.success && parsed.data.state === "live"
        ? [
            {
              harnessId: parsed.data.harnessId,
              modelProviderId: parsed.data.modelProviderId,
            },
          ]
        : [];
    },
  );
}

export interface ModelProviderKeyAddress {
  readonly environmentId: string;
  readonly harnessId: string;
  readonly modelProviderId: string;
}

export type ModelProviderKeyChange =
  | { readonly action: "set"; readonly apiKey: string }
  | { readonly action: "clear" };

export type ModelProviderKeyChangeAnswer =
  | { readonly outcome: "saved" }
  | { readonly outcome: "forbidden" };

/** `PUT` / `DELETE …/model-provider-keys/:harnessId/:modelProviderId`. */
export async function changeModelProviderKey(
  cloud: EnvironmentCloud,
  address: ModelProviderKeyAddress,
  change: ModelProviderKeyChange,
): Promise<ModelProviderKeyChangeAnswer> {
  const path = `${environmentPath(address.environmentId)}/model-provider-keys/${encodeURIComponent(address.harnessId)}/${encodeURIComponent(address.modelProviderId)}`;
  const answer = await sendSettings(
    cloud,
    change.action === "set" ? "PUT" : "DELETE",
    path,
    change.action === "set" ? { key: change.apiKey, onlyIfAbsent: false } : null,
  );
  if (answer.status === 403) return { outcome: "forbidden" };
  if (!isSuccess(answer)) throw settingsRefusal(answer);
  return { outcome: "saved" };
}
