import { useMemo, type ReactNode } from "react";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { SETTINGS_SECTIONS } from "@/lib/settings-sections";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { Linking } from "react-native";
import { openTarget } from "../../../shell/targets";
import { useSettings } from "../../frame";
import { Box, type ElementProps } from "./elements";

/** Where a page asks to go, as the reference app's router is told. */
interface Place {
  readonly to?: string;
  readonly params?: unknown;
  readonly search?: unknown;
}

const sections: ReadonlySet<string> = new Set(
  SETTINGS_SECTIONS.map(({ id }) => id),
);
const isSection = (id: string): id is SettingsSectionId => sections.has(id);

const field = (from: unknown, name: string): string | null => {
  const value: unknown =
    typeof from === "object" && from !== null ? Reflect.get(from, name) : null;
  return typeof value === "string" ? value : null;
};

const location = {
  pathname: "/settings",
  search: {},
  hash: "",
  href: "/settings",
};
/** Where the last link led, for the opener to tell that it got there. */
let reached = location;

/** Settings pages open here; a task closes Settings and opens. */
export function useNavigate(): (place: Place) => Promise<void> {
  const { open } = useSettings();
  return useMemo(
    () =>
      async ({ to, params }) => {
        const [, root, id] = (to ?? "").split("/");
        if (root === "settings") {
          const section = id === undefined || id === "" ? "general" : id;
          if (!isSection(section)) return;
          const { pendingReveal, clearReveal } =
            useSettingsSearchStore.getState();
          const lands = pendingReveal?.section === section;
          if (lands) clearReveal(pendingReveal);
          const pathname = `/settings/${section}`;
          reached = { ...location, pathname, href: pathname };
          open(section, lands ? pendingReveal.anchor : null);
          return;
        }
        if (root === "epics") {
          const taskId = field(params, "epicId");
          if (taskId === null) return;
          openTarget({
            kind: "chat",
            taskId,
            title: null,
            chatId: null,
            focus: null,
          });
        }
      },
    [open],
  );
}

export function useRouter() {
  const navigate = useNavigate();
  return useMemo(
    () => ({
      navigate,
      state: {
        get location() {
          return reached;
        },
        matches: [],
      },
      history: { back: () => {}, forward: () => {}, subscribe: () => () => {} },
      subscribe: () => () => {},
      buildLocation: () => location,
    }),
    [navigate],
  );
}

export function useRouterState<T>({
  select,
}: {
  readonly select: (state: { readonly location: typeof location }) => T;
}): T {
  return select({ location });
}

export const useLocation = () => location;
export const useSearch = () => ({});
export const useParams = () => ({});
export const useMatch = (): undefined => undefined;

export function Link({
  to,
  params,
  children,
  ...props
}: Place & ElementProps & { readonly children?: ReactNode }) {
  const navigate = useNavigate();
  return (
    <Box
      {...props}
      tag="a"
      onClick={() => {
        if (to?.startsWith("http") === true) void Linking.openURL(to);
        else void navigate({ to, params });
      }}
    >
      {children}
    </Box>
  );
}
