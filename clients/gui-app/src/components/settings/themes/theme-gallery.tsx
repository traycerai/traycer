import {
  lazy,
  memo,
  Suspense,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useShallow } from "zustand/react/shallow";
import {
  ChevronsUpDown,
  Copy,
  Download,
  Ellipsis,
  Monitor,
  Moon,
  Pencil,
  Plus,
  Search,
  Sun,
  Trash2,
  Upload,
} from "lucide-react";
import {
  AppMiniature,
  type AppMiniatureFrame,
} from "@/components/layout-editor/inspector/app-miniature";
import { APPLIED_CARD_CLASS } from "@/components/layout-editor/inspector/applied-card";
import { ContrastRow } from "@/components/settings/appearance/look-sections";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import { ThemeScope } from "@/components/settings/themes/theme-scope";
import { nearestScrollingAncestor } from "@/components/settings/use-settings-anchor-reveal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { useCoarsePointerOpenAutoFocus } from "@/hooks/ui/use-coarse-pointer-open-autofocus";
import { useSettingsDensity } from "@/providers/settings-density-context";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import { useLayoutSnapshot } from "@/stores/layout/layout-store";
import { effectiveLayoutValues } from "@/lib/layout/layout-presets";
import {
  THEME_PRESETS,
  findThemePreset,
  type ThemePreset,
} from "@/lib/theme-presets";
import {
  getBuiltinThemeColors,
  resolveThemeColors,
} from "@/lib/themes/builtin-palettes";
import {
  createThemeFromPreset,
  exportThemes,
} from "@/lib/themes/theme-library";
import type { ThemeLibrary } from "@/lib/themes/theme-library-operations";
import {
  type ThemeColors,
  type ThemeDefinition,
  type ThemeToken,
} from "@/lib/themes/theme-definition";
import {
  getActiveThemeDefinition,
  getActiveThemePreset,
  getResolvedTheme,
  subscribeResolvedTheme,
} from "@/lib/theme-applier";
import { cn } from "@/lib/utils";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

const ThemeImportDialog = lazy(() =>
  import("./theme-import-dialog").then((module) => ({
    default: module.ThemeImportDialog,
  })),
);
const modes = [
  { value: "system", label: "Follow device", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
] as const;
const paletteTokens: ThemeToken[] = ["background", "foreground", "primary"];
/**
 * A wide, low window: two of them stand side by side without towering over the
 * rows around them. Stacked, each is twice as wide and shows less of its foot.
 */
const TILE_FRAME: AppMiniatureFrame = {
  width: 1400,
  height: 500,
  box: "aspect-1400/318 md:@min-[28.75rem]/section:aspect-1400/500",
};

export function ThemeGallery() {
  const inUse = useSyncExternalStore(
    subscribeResolvedTheme,
    getResolvedTheme,
    getResolvedTheme,
  );
  const mode = useSettingsStore((state) => state.theme);
  const setMode = useSettingsStore((state) => state.setTheme);
  const library = useThemeLibraryStore(
    useShallow((state) => ({
      drafting: state.draft !== null,
      setDraft: state.setDraft,
      error: state.error,
      resetLibrary: state.resetLibrary,
    })),
  );
  const [importOpen, setImportOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const manageTrigger = useRef<HTMLButtonElement>(null);
  const compact = useSettingsDensity() === "compact";
  const beginCreate = () => {
    if (library.drafting) return;
    const active = getActiveThemeDefinition();
    library.setDraft(
      active
        ? {
            ...active,
            id: crypto.randomUUID(),
            name: `${active.name} copy`,
            collection: undefined,
          }
        : createThemeFromPreset(getActiveThemePreset(), getResolvedTheme()),
    );
  };
  return (
    <section className="space-y-5" aria-label="Theme">
      <SettingsGroup
        group={APPEARANCE.definitions.themes}
        showTitle={false}
        tone="default"
        dataTestId={undefined}
        fill={false}
      >
        <SettingsRow
          row={APPEARANCE.definitions.themeMode}
          control={
            <div
              role="group"
              aria-label="Theme mode"
              className="inline-flex flex-wrap rounded-md bg-foreground/5 p-0.5"
            >
              {modes.map(({ value, label, icon: Icon }) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={mode === value}
                  onClick={() => setMode(value)}
                  className={cn(
                    "flex items-center gap-1.5 rounded px-3 py-1.5 text-ui-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                    mode === value
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Icon className="size-3.5" aria-hidden />
                  {label}
                </button>
              ))}
            </div>
          }
        />
        <div
          className={cn(
            // Side by side where the section is wide enough for two pictures a
            // person can read, and never on a phone.
            "grid md:@min-[28.75rem]/section:grid-cols-2",
            compact ? "gap-2.5 px-4 pt-4 pb-2" : "gap-4 px-5 pt-5 pb-3",
          )}
        >
          <ThemeTile appearance="light" active={inUse === "light"} />
          <ThemeTile appearance="dark" active={inUse === "dark"} />
        </div>
        <div
          className={cn(
            // The first button's own padding lines its icon up with the tiles.
            "space-y-2 border-b border-border/40",
            compact ? "pr-4 pb-2.5 pl-1.5" : "pr-5 pb-3 pl-2.5",
          )}
        >
          <div className="flex flex-wrap items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              onClick={beginCreate}
              disabled={library.drafting}
            >
              <Plus />
              Create theme
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setImportOpen(true)}
            >
              <Upload />
              Import theme
            </Button>
            <Button
              ref={manageTrigger}
              variant="muted"
              size="sm"
              onClick={() => setManageOpen(true)}
            >
              Manage themes
            </Button>
          </div>
          {library.error ? (
            <div className="space-y-2">
              <p role="alert" className="text-ui-xs text-destructive">
                {library.error}
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setResetOpen(true)}
              >
                Reset theme library…
              </Button>
              <ConfirmDestructiveDialog
                open={resetOpen}
                onOpenChange={setResetOpen}
                title="Reset theme library?"
                description="This deletes all saved custom and imported themes and resets your light and dark theme choices, prompt font and size, font ligatures, panel animations and duration, and text and border contrast. Built-in themes remain available. This cannot be undone."
                cascadeSummary={null}
                actionLabel="Reset library"
                isPending={false}
                blockedReason={null}
                onConfirm={() => {
                  void library.resetLibrary();
                  setResetOpen(false);
                }}
              />
            </div>
          ) : null}
        </div>
        <ContrastRow />
      </SettingsGroup>
      {manageOpen ? (
        <ThemeManager
          onOpenChange={setManageOpen}
          onReturnFocus={() => manageTrigger.current?.focus()}
        />
      ) : null}
      {importOpen ? (
        <Suspense fallback={null}>
          <ThemeImportDialog open={importOpen} onOpenChange={setImportOpen} />
        </Suspense>
      ) : null}
    </section>
  );
}

/** The theme picked for a mode, one of the person's own or a built-in. */
function pickedTheme(
  library: Pick<ThemeLibrary, "themes" | "selected">,
  fallback: ThemePreset,
  appearance: "light" | "dark",
) {
  const id = library.selected[appearance] ?? fallback;
  const saved = library.themes.find(
    (theme) => theme.id === id && theme.appearance === appearance,
  );
  const preset =
    THEME_PRESETS.find((theme) => theme.id === id) ?? findThemePreset(fallback);
  const colors = resolveThemeColors(
    saved?.base ?? preset.id,
    appearance,
    saved?.colors,
  );
  return { id, saved, preset, colors };
}

/**
 * The person's layout in the theme picked for a mode. Drawn again only when one
 * of the two changes, and compared by its colours: every save of the library,
 * a font size too, reads all its themes anew.
 */
const ThemePicture = memo(function ThemePicture({
  appearance,
}: {
  appearance: "light" | "dark";
}) {
  const fallback = useSettingsStore((state) => state.themePreset);
  const colors = useThemeLibraryStore(
    useShallow((state) => pickedTheme(state, fallback, appearance).colors),
  );
  const { basePreset, overrides, arrangement } = useLayoutSnapshot();
  return (
    <ThemeScope appearance={appearance} colors={colors}>
      <AppMiniature
        values={effectiveLayoutValues(basePreset, overrides)}
        arrangement={arrangement}
        frame={TILE_FRAME}
      />
    </ThemeScope>
  );
});

/**
 * One mode's theme: the person's own layout drawn in it, its name, and the
 * controls that pick and edit it.
 */
function ThemeTile({
  appearance,
  active,
}: {
  appearance: "light" | "dark";
  active: boolean;
}) {
  const fallback = useSettingsStore((state) => state.themePreset);
  const library = useThemeLibraryStore(
    useShallow((state) => ({
      themes: state.themes,
      selected: state.selected,
      drafting: state.draft !== null,
      setDraft: state.setDraft,
    })),
  );
  const { id, saved, preset, colors } = pickedTheme(
    library,
    fallback,
    appearance,
  );
  const definition =
    appearance === "light"
      ? APPEARANCE.definitions.lightTheme
      : APPEARANCE.definitions.darkTheme;
  return (
    <div
      data-settings-anchor={definition.anchor}
      className={cn(
        "flex min-w-0 flex-col rounded-lg border border-border p-1",
        active && APPLIED_CARD_CLASS,
      )}
    >
      <ThemePicker
        appearance={appearance}
        id={id}
        name={saved?.name ?? preset.label}
        colors={colors}
        picture={<ThemePicture appearance={appearance} />}
        label={
          <span className="text-ui-sm font-medium">
            {definition.label}
            {active ? " · Active" : null}
          </span>
        }
        action={
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`Edit ${appearance} theme`}
            disabled={library.drafting}
            onClick={() =>
              library.setDraft(
                saved ?? createThemeFromPreset(preset.id, appearance),
              )
            }
          >
            <Pencil className="size-3.5" />
          </Button>
        }
      />
    </div>
  );
}

/**
 * The theme's select and the picture above it, which are two ways into one
 * list. Neither changes the mode in use.
 */
function ThemePicker({
  appearance,
  id,
  name,
  colors,
  picture,
  label,
  action,
}: {
  appearance: "light" | "dark";
  id: string;
  name: string;
  colors: ThemeColors;
  /** Drawn inert, under a button that opens the list. */
  picture: ReactNode;
  label: ReactNode;
  /** Beside the select. */
  action: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const pickerId = useId();
  const [dialogContainer, setDialogContainer] = useState<HTMLElement | null>(
    null,
  );
  const trigger = useRef<HTMLButtonElement>(null);
  const pictureButton = useRef<HTMLButtonElement>(null);
  const { contentRef, onOpenAutoFocus } = useCoarsePointerOpenAutoFocus();
  const themes = useThemeLibraryStore((state) => state.themes);
  const selectTheme = useThemeLibraryStore((state) => state.selectTheme);
  const error = useThemeLibraryStore((state) => state.error);
  const saved = themes.filter((theme) => theme.appearance === appearance);
  const choose = (next: string) => {
    void selectTheme(appearance, next).then((saved) => {
      if (saved) setOpen(false);
    });
  };
  // Both ways in, so the list has its room and keeps to its dialog's edges from
  // either.
  const changeOpen = (next: boolean) => {
    const select = trigger.current;
    if (next && select !== null) {
      const dialog = select.closest<HTMLElement>(
        '[data-slot="dialog-content"]',
      );
      makeRoomBelow(select, pictureButton.current ?? select, dialog);
      setDialogContainer(dialog);
    }
    setOpen(next);
  };
  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <div className="relative">
        {picture}
        <button
          ref={pictureButton}
          type="button"
          aria-label={`Choose the ${appearance} theme`}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => changeOpen(!open)}
          className="absolute inset-0 cursor-default rounded outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>
      {/* Two tiles in a narrow section are snug inside, here and in the select,
        so a built-in theme's whole name has room, beside a scroll bar too. Most
        of it comes off the end, where the pencil and the arrows bring blank
        space of their own. */}
      <div className="flex min-w-0 flex-col gap-2 px-2 pt-2.5 pb-2 md:@min-[28.75rem]/section:@max-[36rem]/section:pr-0 md:@min-[28.75rem]/section:@max-[36rem]/section:pl-1">
        {label}
        <div className="flex min-w-0 items-center gap-1 md:@min-[28.75rem]/section:@max-[36rem]/section:gap-0">
          <PopoverTrigger asChild>
            <button
              ref={trigger}
              type="button"
              aria-describedby={`${pickerId}-value`}
              aria-label={appearance === "light" ? "Light theme" : "Dark theme"}
              className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md border border-border/70 bg-foreground/3 px-2.5 py-2 text-ui-sm outline-none transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring md:@min-[28.75rem]/section:@max-[36rem]/section:gap-1.5 md:@min-[28.75rem]/section:@max-[36rem]/section:pr-0.5 md:@min-[28.75rem]/section:@max-[36rem]/section:pl-1.5"
            >
              <PaletteSwatch colors={colors} />
              {/* One line, ellipsed - a name is user input and can be a single
              unbroken word, which wrapping would split letter by letter. What
              is ellipsed is still THERE: the whole name stays in the DOM, so
              the `aria-describedby` above reads it out in full, and the list
              this trigger opens shows every name on its own row. */}
              <span
                id={`${pickerId}-value`}
                className="min-w-0 flex-1 truncate text-start"
              >
                {name}
              </span>
              <ChevronsUpDown
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden
              />
            </button>
          </PopoverTrigger>
          {action}
        </div>
      </div>
      <PopoverContent
        layout="bare"
        data-mobile-shell-touch-scope=""
        ref={contentRef}
        align="end"
        // Never above the select, where it would cover the picture it changes:
        // it takes the room there is below, down to its dialog's foot.
        side="bottom"
        avoidCollisions={false}
        collisionBoundary={dialogContainer ?? undefined}
        onOpenAutoFocus={onOpenAutoFocus}
        onInteractOutside={(event) => {
          // Its press closes the list itself, as the select's own does. Closed
          // here first, the list would open again on the same press.
          if (
            event.target instanceof Node &&
            pictureButton.current?.contains(event.target)
          )
            event.preventDefault();
        }}
        className="max-h-[calc(var(--radix-popover-content-available-height)-0.5rem)] w-[min(85vw,var(--container-sm),calc(var(--radix-popover-content-available-width,100vw)-0.5rem))] overflow-hidden"
      >
        <Command
          label={`Search ${appearance} themes`}
          defaultValue={
            saved.some((theme) => theme.id === id)
              ? `saved:${id}`
              : `builtin:${id}`
          }
          className="min-h-0"
        >
          <CommandInput
            aria-label={`Search ${appearance} themes`}
            placeholder="Search themes…"
            spellCheck={false}
          />
          <CommandList className="max-h-[min(45svh,var(--container-xs))]">
            <CommandEmpty>No matching themes.</CommandEmpty>
            {saved.length > 0 ? (
              <CommandGroup heading="Your themes">
                {saved.map((theme) => (
                  <CommandItem
                    key={theme.id}
                    value={`saved:${theme.id}`}
                    keywords={[theme.name, theme.collection?.name ?? ""]}
                    aria-label={`Use ${theme.name} ${appearance}`}
                    data-checked={theme.id === id}
                    onSelect={() => choose(theme.id)}
                  >
                    <PaletteSwatch
                      colors={resolveThemeColors(
                        theme.base,
                        appearance,
                        theme.colors,
                      )}
                    />
                    <span className="min-w-0 flex-1 overflow-hidden text-ellipsis">
                      {theme.name}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
            <CommandGroup heading="Built-in">
              {THEME_PRESETS.map((preset) => (
                <CommandItem
                  key={preset.id}
                  value={`builtin:${preset.id}`}
                  keywords={[preset.label]}
                  aria-label={`Use ${preset.label} ${appearance}`}
                  data-checked={preset.id === id}
                  onSelect={() => choose(preset.id)}
                >
                  <PaletteSwatch
                    colors={getBuiltinThemeColors(preset.id, appearance)}
                  />
                  <span className="min-w-0 flex-1 overflow-hidden text-ellipsis">
                    {preset.label}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
        {error ? (
          <p role="alert" className="px-3 pb-2 text-ui-xs text-destructive">
            {error}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/** A whole theme list and the gaps around it, in rem. */
const LIST_ROOM = 23.5;
/** Its search field and a few themes: the least a person can pick from. */
const LEAST_LIST_ROOM = 11;

/**
 * Scrolls a tile up until a theme list fits under its select, inside `dialog`
 * or the window. The tile's picture stays in view, unless that leaves too
 * little of the list to pick from, and the select always does.
 */
function makeRoomBelow(
  select: HTMLElement,
  picture: HTMLElement,
  dialog: HTMLElement | null,
): void {
  const pane = nearestScrollingAncestor(select);
  if (pane === null) return;
  const { fontSize } = getComputedStyle(document.documentElement);
  const foot = dialog?.getBoundingClientRect().bottom ?? window.innerHeight;
  const paneBox = pane.getBoundingClientRect();
  const selectBox = select.getBoundingClientRect();
  const upFor = (room: number): number =>
    selectBox.bottom + room * parseFloat(fontSize) - foot;
  const pictureStays = picture.getBoundingClientRect().top - paneBox.top;
  const up = Math.max(
    Math.min(Math.max(upFor(LIST_ROOM), 0), pictureStays),
    upFor(LEAST_LIST_ROOM),
    selectBox.bottom - paneBox.bottom,
  );
  pane.scrollTop += Math.min(up, selectBox.top - paneBox.top);
}

function PaletteSwatch({ colors }: { colors: ThemeColors }) {
  return (
    <span aria-hidden className="flex shrink-0 -space-x-1">
      {paletteTokens.map((token) => (
        <span
          key={token}
          className="size-3.5 rounded-full border border-foreground/15 bg-[var(--swatch)]"
          style={{ "--swatch": colors[token] } as CSSProperties}
        />
      ))}
    </span>
  );
}

function ThemeManager({
  onOpenChange,
  onReturnFocus,
}: {
  onOpenChange: (open: boolean) => void;
  onReturnFocus: () => void;
}) {
  const themes = useThemeLibraryStore((state) => state.themes);
  const setDraft = useThemeLibraryStore((state) => state.setDraft);
  const error = useThemeLibraryStore((state) => state.error);
  const [query, setQuery] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const editing = useRef(false);
  const groups = new Map<string, ThemeDefinition[]>();
  for (const theme of themes) {
    const key = theme.collection?.id ?? "custom";
    const group = groups.get(key);
    if (group) group.push(theme);
    else groups.set(key, [theme]);
  }
  const search = query.trim().toLowerCase();
  const matches = (theme: ThemeDefinition) =>
    `${theme.name} ${theme.collection?.name ?? ""}`
      .toLowerCase()
      .includes(search);
  const edit = (theme: ThemeDefinition) => {
    editing.current = true;
    onOpenChange(false);
    setDraft(theme);
  };
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[min(80svh,var(--spacing-safe-svh))] flex-col sm:max-w-xl"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!editing.current) onReturnFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Manage themes</DialogTitle>
          <DialogDescription>
            Your saved themes and imported packs.
          </DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search
            className="pointer-events-none absolute start-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            ref={searchInput}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Filter saved themes"
            placeholder="Filter saved themes…"
            className="ps-9"
          />
        </div>
        <div className="min-h-0 space-y-4 overflow-y-auto">
          {[...groups.entries()].map(([key, group]) => (
            <SavedThemeGroup
              key={key}
              themes={group}
              visible={group.filter(matches)}
              onEdit={edit}
              onDelete={() => searchInput.current?.focus()}
            />
          ))}
          {!themes.some(matches) ? (
            <p className="py-6 text-center text-ui-sm text-muted-foreground">
              {themes.length
                ? "No matching themes."
                : "Create or import a theme to add it here."}
            </p>
          ) : null}
        </div>
        {error ? (
          <p role="alert" className="text-ui-xs text-destructive">
            {error}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function SavedThemeGroup({
  themes,
  visible,
  onEdit,
  onDelete,
}: {
  themes: ThemeDefinition[];
  visible: ThemeDefinition[];
  onEdit: (theme: ThemeDefinition) => void;
  onDelete: () => void;
}) {
  const selected = useThemeLibraryStore((state) => state.selected);
  const selectTheme = useThemeLibraryStore((state) => state.selectTheme);
  const collection = themes[0]?.collection;
  if (!visible.length) return null;
  return (
    <section className="space-y-1">
      <div className="flex items-center justify-between gap-2 px-2">
        <h3 className="min-w-0 break-words text-ui-xs font-medium text-muted-foreground">
          {collection?.name ?? "Custom themes"}
        </h3>
        {collection ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`Export ${collection.name}`}
            onClick={() => exportThemes(themes)}
          >
            <Download className="size-3.5" />
          </Button>
        ) : null}
      </div>
      {visible.map((theme) => (
        <div
          key={theme.id}
          className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1"
        >
          <button
            type="button"
            aria-label={`Use ${theme.name} ${theme.appearance}`}
            aria-pressed={selected[theme.appearance] === theme.id}
            onClick={() => void selectTheme(theme.appearance, theme.id)}
            className="flex min-w-0 items-center gap-2.5 rounded-md px-2 py-2 text-start outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring"
          >
            <PaletteSwatch
              colors={resolveThemeColors(
                theme.base,
                theme.appearance,
                theme.colors,
              )}
            />
            <span className="min-w-0 flex-1 break-words text-ui-sm">
              {theme.name}
            </span>
            <span className="text-ui-xs text-muted-foreground">
              {theme.appearance}
            </span>
            {selected[theme.appearance] === theme.id ? (
              <span className="text-ui-xs text-muted-foreground">
                · Selected
              </span>
            ) : null}
          </button>
          <ThemeActions theme={theme} onEdit={onEdit} onDelete={onDelete} />
        </div>
      ))}
    </section>
  );
}

function ThemeActions({
  theme,
  onEdit,
  onDelete,
}: {
  theme: ThemeDefinition;
  onEdit: (theme: ThemeDefinition) => void;
  onDelete: () => void;
}) {
  const draft = useThemeLibraryStore((state) => state.draft);
  const deleteTheme = useThemeLibraryStore((state) => state.deleteTheme);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            size="icon-sm"
            variant="ghost"
            aria-label={`Manage ${theme.name}`}
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(event) => {
            if (confirmDelete) {
              event.preventDefault();
              cancel.current?.focus();
            }
          }}
        >
          <DropdownMenuItem
            disabled={draft !== null}
            onSelect={() => onEdit(theme)}
          >
            <Pencil />
            Edit theme
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={draft !== null}
            onSelect={() =>
              onEdit({
                ...theme,
                id: crypto.randomUUID(),
                name: `${theme.name} copy`,
                collection: undefined,
              })
            }
          >
            <Copy />
            Duplicate theme
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => exportThemes([theme])}>
            <Download />
            Export theme
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setConfirmDelete(true)}>
            <Trash2 />
            Delete theme
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {confirmDelete ? (
        <div
          role="alert"
          className="col-span-full flex flex-wrap items-center justify-between gap-3 rounded-lg bg-destructive/5 p-3"
        >
          <p className="text-ui-xs">
            Delete {theme.name}? If selected, its light or dark mode switches
            back to a built-in theme.
          </p>
          <div className="flex gap-2">
            <Button
              ref={cancel}
              variant="ghost"
              size="sm"
              onClick={() => {
                setConfirmDelete(false);
                trigger.current?.focus();
              }}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                void deleteTheme(theme.id).then((deleted) => {
                  if (deleted) onDelete();
                });
              }}
            >
              Delete theme
            </Button>
          </div>
        </div>
      ) : null}
    </>
  );
}
