import { useCallback, useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { providerProfileAccentColorSchema } from "@traycer/protocol/host/provider-schemas";
import { environmentProfileAccentColor } from "@traycer/protocol/host/provider-profile-accent-color";
import type { ProfileAccentDotInput } from "@/components/providers/provider-profile-model";

// Display only. A terminal account can change outside the app. Keep neither
// an account id nor a name for it, and never feed this to a profile picker.
export interface LastSignIn {
  readonly initial: string;
  readonly color: string;
}

const MAX_RECENT_MODELS = 32;
const lookSchema = lazySchema(() =>
  z.object({
    names: z
      .array(
        z.object({
          slug: z.string(),
          label: z.string().trim().min(1).max(256).nullable(),
          at: z.number(),
        }),
      )
      .max(MAX_RECENT_MODELS),
    mark: z
      .object({
        initial: z.string().length(1),
        color: providerProfileAccentColorSchema,
      })
      .nullable(),
    accountAt: z.number(),
  }),
);
type Look = z.infer<typeof lookSchema>;

const changedHere = "traycer:computer-model-look";

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function parseLook(text: string | null): Look {
  try {
    if (text) return lookSchema.parse(JSON.parse(text));
  } catch {
    // A damaged hint or unavailable storage is the same as a first visit.
  }
  return { names: [], accountAt: 0, mark: null };
}

// Other windows receive storage events. Tiles in this window need a local
// notification too, including when another tile learns there is no account.
export function useComputerLook(key: string | null): Look | null {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (key === null) return () => {};
      function remote(event: StorageEvent) {
        if (event.key === key || event.key === null) notify();
      }
      function local(event: Event) {
        if (event instanceof CustomEvent && event.detail === key) notify();
      }
      window.addEventListener("storage", remote);
      window.addEventListener(changedHere, local);
      return () => {
        window.removeEventListener("storage", remote);
        window.removeEventListener(changedHere, local);
      };
    },
    [key],
  );
  const text = useSyncExternalStore(subscribe, () =>
    key === null ? null : read(key),
  );
  return useMemo(() => (text === null ? null : parseLook(text)), [text]);
}

/** One entry per pick recently shown, not a second copy of the catalogue.
 * Keep timestamps even for removals: another tile can hold an older answer. */
export function rememberComputerLook(
  key: string,
  answer: {
    readonly slug: string;
    readonly label: string | null;
    readonly catalogAt: number;
    readonly account: ProfileAccentDotInput | null;
    readonly accountAt: number;
  },
): void {
  const { slug, label, catalogAt, account, accountAt } = answer;
  const look = parseLook(read(key));
  const previous = look.names.find((row) => row.slug === slug);
  const updateName = catalogAt > (previous?.at ?? 0);
  const updateAccount = accountAt > look.accountAt;
  if (!updateName && !updateAccount) return;
  if (updateName) {
    look.names = [
      { slug, label, at: catalogAt },
      ...look.names.filter((row) => row.slug !== slug),
    ].slice(0, MAX_RECENT_MODELS);
  }
  if (updateAccount) {
    const initial = account?.label.trim().slice(0, 1);
    look.mark =
      account && initial
        ? {
            initial,
            color: environmentProfileAccentColor(
              account.profileId,
              account.accentColor,
            ),
          }
        : null;
    look.accountAt = accountAt;
  }
  try {
    window.localStorage.setItem(key, JSON.stringify(lookSchema.parse(look)));
    window.dispatchEvent(new CustomEvent(changedHere, { detail: key }));
  } catch {
    // Optional hints must never prevent typing or sending.
  }
}
