import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { wcagContrast } from "culori";
import { ChevronDown, ChevronUp, Grip, MousePointer2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SEGMENT_TRACK_CLASS, segmentClass } from "@/components/ui/segment";
import { Switch } from "@/components/ui/switch";
import { readSafeAreaInsets } from "@/lib/safe-area-insets";
import { DEFAULT_THEME_PRESET } from "@/lib/theme-presets";
import { builtinPalettes } from "@/lib/themes/builtin-palettes";
import {
  deriveThemeColors,
  normalizeThemeColor,
  themeTokens,
  type ThemeDefinition,
  type ThemeToken,
} from "@/lib/themes/theme-definition";
import { cn } from "@/lib/utils";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";
import { ThemeInspector } from "./theme-inspector";

/**
 * The panel's own colors, one fixed set for light and one for dark: the app's
 * standard palette, whatever theme is being edited. The way back stays readable
 * even when a draft makes the application's text invisible.
 */
function editorColors(
  appearance: "light" | "dark",
): CSSProperties & Record<string, string | number> {
  const dark = appearance === "dark";
  const palette = builtinPalettes[DEFAULT_THEME_PRESET]?.[appearance] ?? {};
  return {
    ...Object.fromEntries(
      Object.entries(palette).map(([token, color]) => [`--${token}`, color]),
    ),
    colorScheme: appearance,
    // The page resolves these from the draft's colors, so they are restated.
    "--control-border":
      "color-mix(in srgb, var(--muted-foreground) 85%, transparent)",
    "--destructive": dark ? "#fda4af" : "#b3261e",
    "--destructive-text": dark ? "#fda4af" : "#b3261e",
    "--warning-foreground": dark ? "#fbbf24" : "#8a4b00",
  };
}

/**
 * What a terminal color follows while a theme does not set it: the same tokens
 * `buildTerminalTheme` falls back to.
 */
function followedColor(theme: ThemeDefinition, token: ThemeToken): string {
  switch (token) {
    case "term-foreground":
      return colorFor(theme, "canvas-foreground");
    case "term-background":
      return colorFor(theme, "canvas");
    case "term-cursor":
      return colorFor(theme, "term-foreground");
    case "term-selection":
      // 30% of the accent color.
      return `${colorFor(theme, "primary").slice(0, 7)}4d`;
    default:
      return "#808080ff";
  }
}

function setColor(theme: ThemeDefinition, token: ThemeToken): string | null {
  return (
    normalizeThemeColor(theme.colors[token] ?? "") ??
    normalizeThemeColor(
      getComputedStyle(document.documentElement).getPropertyValue(`--${token}`),
    )
  );
}

function colorFor(theme: ThemeDefinition, token: ThemeToken): string {
  return setColor(theme, token) ?? followedColor(theme, token);
}

/** The colors a theme may leave unset. */
const FOLLOWING_TOKENS: ReadonlySet<ThemeToken> = new Set<ThemeToken>([
  "term-foreground",
  "term-background",
  "term-cursor",
  "term-selection",
]);

/** The two alpha digits are said only where the color is see-through. */
function colorText(color: string): string {
  return color.length === 9 && color.endsWith("ff") ? color.slice(0, 7) : color;
}

function ThemeContrastStatus({ draft }: { draft: ThemeDefinition }) {
  const contrast = wcagContrast(
    colorFor(draft, "background"),
    colorFor(draft, "foreground"),
  );
  const hasTransparency = (["background", "foreground"] as const).some(
    (token) => colorFor(draft, token).slice(7) !== "ff",
  );
  let message = `Main text contrast ${contrast.toFixed(2)}:1. Increase text or background contrast for easier reading.`;
  if (contrast >= 4.5)
    message = `Main text contrast ${contrast.toFixed(2)}:1. Meets the 4.5:1 target for normal text.`;
  if (hasTransparency)
    message =
      "These colors use transparency. Main text contrast depends on the underlying surface.";
  return (
    <p
      role="status"
      className={cn(
        "text-xs leading-relaxed",
        hasTransparency || contrast >= 4.5
          ? "text-muted-foreground"
          : "text-warning-foreground",
      )}
    >
      {message} Only the main text and background colors are checked.
    </p>
  );
}

function ColorField({
  token,
  label,
  color,
  automatic,
  selected,
  onChange,
  onSelect,
}: {
  token: ThemeToken;
  label: string;
  color: string;
  /** The theme leaves this color to follow another one. */
  automatic: boolean;
  selected: boolean;
  onChange: (token: ThemeToken, value: string) => void;
  onSelect: (token: ThemeToken) => void;
}) {
  const errorId = useId();
  const saved = automatic ? "" : colorText(color);
  const [input, setInput] = useState({ rendered: saved, text: saved });
  if (input.rendered !== saved) setInput({ rendered: saved, text: saved });
  const text = input.rendered === saved ? input.text : saved;
  const invalid =
    normalizeThemeColor(text) === null && !(automatic && text === "");
  return (
    <div
      data-theme-color={token}
      className={cn(
        "grid min-w-0 grid-cols-[minmax(0,1.1fr)_minmax(0,.5fr)_minmax(0,1fr)] items-center gap-2 rounded-md px-1 py-1",
        selected && "bg-primary/8 outline outline-ring/40",
      )}
    >
      <button
        type="button"
        className="rounded-sm text-left text-sm focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => onSelect(token)}
        aria-pressed={selected}
      >
        {label}
      </button>
      <input
        type="color"
        aria-label={`${label} color picker`}
        className="h-7 w-full cursor-pointer overflow-hidden rounded-md border border-control-border bg-transparent p-0 [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:rounded-md [&::-webkit-color-swatch]:border-0"
        value={color.slice(0, 7)}
        onChange={(event) => onChange(token, event.target.value)}
      />
      <Input
        aria-label={`${label} color value`}
        aria-invalid={invalid}
        aria-describedby={invalid ? errorId : undefined}
        value={text}
        placeholder={FOLLOWING_TOKENS.has(token) ? "Automatic" : undefined}
        className="h-7 min-w-0 bg-transparent text-xs"
        onChange={(event) => {
          const value = event.target.value;
          const normalized = normalizeThemeColor(value);
          setInput({
            rendered: normalized === null ? saved : colorText(normalized),
            text: value,
          });
          // Emptying a color that can follow another one gives it back.
          if (normalized || (value === "" && FOLLOWING_TOKENS.has(token)))
            onChange(token, value);
        }}
        font="mono"
      />
      {invalid ? (
        <p
          id={errorId}
          role="alert"
          className="col-span-full text-xs text-destructive"
        >
          Enter a color such as #8AB4F8. This value has not been applied.
        </p>
      ) : null}
    </div>
  );
}

interface Geometry {
  left: number;
  top: number;
  width: number;
  height: number;
}
interface Gesture {
  kind: "move" | "resize";
  x: number;
  y: number;
  geometry: Geometry;
}

function constrain(rect: Geometry): Geometry {
  const insets = readSafeAreaInsets();
  const left = Math.max(16, insets.left);
  const top = Math.max(16, insets.top);
  const availableWidth = Math.max(
    1,
    window.innerWidth - left - Math.max(16, insets.right),
  );
  const availableHeight = Math.max(
    1,
    window.innerHeight - top - Math.max(16, insets.bottom),
  );
  const width = Math.min(
    Math.max(Math.min(280, availableWidth), rect.width),
    availableWidth,
  );
  const height = Math.min(
    Math.max(Math.min(220, availableHeight), rect.height),
    availableHeight,
  );
  return {
    width,
    height,
    left: Math.max(left, Math.min(rect.left, left + availableWidth - width)),
    top: Math.max(top, Math.min(rect.top, top + availableHeight - height)),
  };
}

export function ThemeEditorPanel({ draft }: { draft: ThemeDefinition }) {
  const fieldId = useId();
  const setDraft = useThemeLibraryStore((state) => state.setDraft);
  const cancelDraft = useThemeLibraryStore((state) => state.cancelDraft);
  const error = useThemeLibraryStore((state) => state.error);
  const signOutQuestionOpen = useSignOutConfirmStore((state) => state.open);
  const [advanced, setAdvanced] = useState(false);
  const [query, setQuery] = useState("");
  const [minimized, setMinimized] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [selectedToken, setSelectedToken] = useState<ThemeToken | null>(null);
  const [copiedPair, setCopiedPair] = useState(false);
  const [geometry, setGeometry] = useState<Geometry | null>(null);
  const variants = useRef<Partial<Record<"light" | "dark", ThemeDefinition>>>(
    {},
  );
  const sessionIds = useRef(new Set([draft.id]));
  const panel = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);

  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || inspecting) return;
      event.stopPropagation();
      if (selectedToken) setSelectedToken(null);
      else cancelDraft();
    };
    element.addEventListener("keydown", handleKey);
    return () => element.removeEventListener("keydown", handleKey);
  }, [cancelDraft, inspecting, selectedToken]);

  useEffect(() => {
    if (sessionIds.current.has(draft.id)) return;
    sessionIds.current = new Set([draft.id]);
    variants.current = {};
    setSelectedToken(null);
    setInspecting(false);
    setCopiedPair(false);
  }, [draft.id]);

  useEffect(() => {
    const restoreFocus = document.activeElement;
    panel.current?.querySelector<HTMLInputElement>("input")?.focus();
    return () => {
      if (restoreFocus instanceof HTMLElement && restoreFocus.isConnected)
        restoreFocus.focus();
    };
  }, []);

  useEffect(() => {
    const resize = () =>
      setGeometry((current) => (current ? constrain(current) : null));
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  const selectToken = useCallback((token: ThemeToken) => {
    setSelectedToken(token);
    setAdvanced(true);
    setQuery("");
    setMinimized(false);
    requestAnimationFrame(() =>
      panel.current
        ?.querySelector(`[data-theme-color="${token}"]`)
        ?.scrollIntoView({ block: "nearest" }),
    );
  }, []);
  const stopInspecting = useCallback(() => setInspecting(false), []);

  const updateColor = (token: ThemeToken, value: string) => {
    if (value === "") {
      const colors = { ...draft.colors };
      delete colors[token];
      setDraft({ ...draft, colors });
      return;
    }
    const normalized = normalizeThemeColor(value);
    if (!normalized) return;
    const colors =
      !advanced && (token === "background" || token === "primary")
        ? {
            ...draft.colors,
            ...deriveThemeColors(
              token === "background"
                ? normalized
                : colorFor(draft, "background"),
              token === "primary" ? normalized : colorFor(draft, "primary"),
              draft.appearance,
            ),
          }
        : { ...draft.colors, [token]: normalized };
    setDraft({ ...draft, colors });
  };

  const changeAppearance = (appearance: "light" | "dark") => {
    if (appearance === draft.appearance) return;
    const installed = useThemeLibraryStore.getState().themes;
    const siblings = draft.collection
      ? installed.filter(
          (theme) => theme.collection?.id === draft.collection?.id,
        )
      : [];
    const isCustomPair =
      draft.collection?.id.startsWith("custom:") &&
      (["light", "dark"] as const).every(
        (mode) =>
          siblings.filter((theme) => theme.appearance === mode).length <= 1,
      );
    // A package groups independent variants, not necessarily a light/dark pair.
    // Copy this variant before adding an appearance so its source pack is untouched.
    const detached = draft.collection !== undefined && !isCustomPair;
    const current = detached
      ? { ...draft, id: crypto.randomUUID(), collection: undefined }
      : draft;
    if (detached) {
      variants.current = {};
      setCopiedPair(true);
    }
    const collection = current.collection ?? {
      id: `custom:${current.id}`,
      name: current.name,
    };
    variants.current[current.appearance] = { ...current, collection };
    sessionIds.current.add(current.id);
    const opposite =
      variants.current[appearance] ??
      installed.find(
        (theme) =>
          theme.collection?.id === collection.id &&
          theme.appearance === appearance,
      );
    const next: ThemeDefinition = opposite
      ? { ...opposite, name: draft.name, collection }
      : {
          ...current,
          id: `${current.id}-${appearance}`,
          appearance,
          collection,
          colors: deriveThemeColors(
            appearance === "dark" ? "#18181b" : "#fafafa",
            colorFor(draft, "primary"),
            appearance,
          ),
          syntax: null,
        };
    sessionIds.current.add(next.id);
    setDraft(next);
  };

  const startGesture = (
    event: ReactPointerEvent<HTMLElement>,
    kind: "move" | "resize",
  ) => {
    if (event.button !== 0 || !panel.current) return;
    if (
      kind === "move" &&
      event.target instanceof Element &&
      event.target.closest("button, input")
    )
      return;
    const rect = panel.current.getBoundingClientRect();
    gesture.current = {
      kind,
      x: event.clientX,
      y: event.clientY,
      geometry: {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: geometry?.height ?? rect.height,
      },
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveGesture = (event: ReactPointerEvent<HTMLElement>) => {
    const start = gesture.current;
    if (!start) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    setGeometry(
      constrain(
        start.kind === "move"
          ? {
              ...start.geometry,
              left: start.geometry.left + dx,
              top: start.geometry.top + dy,
            }
          : {
              ...start.geometry,
              width: start.geometry.width + dx,
              height: start.geometry.height + dy,
            },
      ),
    );
  };
  const endGesture = () => {
    gesture.current = null;
  };
  const groups = [...new Set(themeTokens.map((token) => token.group))];
  const visibleTokens = themeTokens.filter(
    (token) =>
      (advanced || token.key === "background" || token.key === "primary") &&
      `${token.label} ${token.key} ${token.group}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );

  return (
    <>
      <ThemeInspector
        inspecting={inspecting}
        token={selectedToken}
        onSelect={selectToken}
        onStop={stopInspecting}
      />
      <div
        ref={panel}
        data-theme-editor
        inert={signOutQuestionOpen}
        role="dialog"
        aria-modal={false}
        aria-label="Theme editor"
        className={cn(
          "fixed right-safe-right-gutter bottom-safe-bottom-gutter z-110 flex w-[min(90vw,var(--container-sm))] max-w-safe-dvw flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-xl",
          { invisible: signOutQuestionOpen },
          minimized
            ? "h-auto"
            : "max-h-[min(75svh,calc(var(--spacing-safe-svh)-var(--safe-area-inset-bottom)-2rem))]",
        )}
        style={{
          ...editorColors(draft.appearance),
          ...(geometry
            ? {
                ...geometry,
                right: "auto",
                bottom: "auto",
                ...(minimized ? { height: "auto" } : {}),
              }
            : {}),
        }}
      >
        <header
          className="flex shrink-0 touch-none items-center gap-1 border-b border-border px-3 py-2"
          onPointerDown={(event) => startGesture(event, "move")}
          onPointerMove={moveGesture}
          onPointerUp={endGesture}
          onPointerCancel={endGesture}
        >
          <Grip
            className="size-4 shrink-0 cursor-grab text-muted-foreground"
            aria-hidden
          />
          <h2 className="min-w-0 flex-1 truncate pl-1 text-sm font-medium">
            Theme editor
          </h2>
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={inspecting}
            onClick={() => {
              setInspecting(!inspecting);
              setSelectedToken(null);
            }}
          >
            <MousePointer2 />
            {inspecting ? "Cancel picking" : "Pick from interface"}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={
              minimized ? "Expand theme editor" : "Minimize theme editor"
            }
            onClick={() => setMinimized(!minimized)}
          >
            {minimized ? <ChevronUp /> : <ChevronDown />}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Cancel theme editing"
            onClick={cancelDraft}
          >
            <X />
          </Button>
        </header>
        {!minimized && (
          <>
            <div className="min-h-0 space-y-3 overflow-y-auto p-3">
              <p className="text-xs leading-relaxed text-muted-foreground">
                Changes preview immediately. Save theme keeps and selects your
                changes; Cancel restores your previous theme.
              </p>
              <label
                htmlFor={`${fieldId}-name`}
                className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-center gap-3 text-sm"
              >
                Theme name
                <Input
                  id={`${fieldId}-name`}
                  className="h-8 bg-transparent text-sm"
                  placeholder="e.g. Aurora"
                  maxLength={100}
                  value={draft.name}
                  onChange={(event) =>
                    setDraft({ ...draft, name: event.target.value })
                  }
                />
              </label>
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-center gap-3 text-sm">
                <span>Appearance</span>
                <div
                  role="group"
                  aria-label="Theme appearance"
                  className={cn("grid grid-cols-2", SEGMENT_TRACK_CLASS)}
                >
                  {(["light", "dark"] as const).map((appearance) => (
                    <button
                      key={appearance}
                      type="button"
                      aria-pressed={draft.appearance === appearance}
                      className={segmentClass(draft.appearance === appearance)}
                      onClick={() => changeAppearance(appearance)}
                    >
                      {appearance === "light" ? "Light" : "Dark"}
                    </button>
                  ))}
                </div>
              </div>
              {copiedPair ? (
                <p className="text-xs text-muted-foreground">
                  You’re editing a copy with light and dark versions. The
                  imported theme is unchanged.
                </p>
              ) : null}
              <div className="space-y-2">
                <div
                  role="group"
                  aria-label="Color editing mode"
                  className={cn("grid grid-cols-2", SEGMENT_TRACK_CLASS)}
                >
                  <button
                    type="button"
                    aria-pressed={!advanced}
                    className={segmentClass(!advanced)}
                    onClick={() => {
                      setAdvanced(false);
                      setQuery("");
                    }}
                  >
                    Basic colors
                  </button>
                  <button
                    type="button"
                    aria-pressed={advanced}
                    className={segmentClass(advanced)}
                    onClick={() => setAdvanced(true)}
                  >
                    All colors
                  </button>
                </div>
                {!advanced ? (
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Changing either basic color regenerates the other theme
                    colors and replaces individual color edits. Use All colors
                    to edit one color at a time.
                  </p>
                ) : null}
                {advanced ? (
                  <Input
                    aria-label="Filter theme colors"
                    placeholder="Filter colors…"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                ) : null}
              </div>
              {groups.map((group) => {
                const tokens = visibleTokens.filter(
                  (token) => token.group === group,
                );
                return (
                  tokens.length > 0 && (
                    <section key={group} className="space-y-1">
                      {advanced ? (
                        <h3 className="pb-1 text-xs font-medium text-muted-foreground">
                          {group}
                        </h3>
                      ) : null}
                      {tokens.map((token) => (
                        <ColorField
                          key={`${draft.appearance}:${token.key}`}
                          token={token.key}
                          label={token.label}
                          color={colorFor(draft, token.key)}
                          automatic={setColor(draft, token.key) === null}
                          selected={selectedToken === token.key}
                          onChange={updateColor}
                          onSelect={(key) =>
                            setSelectedToken(selectedToken === key ? null : key)
                          }
                        />
                      ))}
                    </section>
                  )
                );
              })}
              {visibleTokens.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No colors match your search.
                </p>
              )}
              <label
                htmlFor={`${fieldId}-artwork`}
                className="flex items-center justify-between gap-3 text-sm"
              >
                Show sidebar artwork for this theme
                <Switch
                  id={`${fieldId}-artwork`}
                  checked={draft.sidebarArtwork ?? false}
                  onCheckedChange={(sidebarArtwork) =>
                    setDraft({ ...draft, sidebarArtwork })
                  }
                />
              </label>
              <ThemeContrastStatus draft={draft} />
              {error ? (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}
            </div>
            <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-border px-3 py-2 pr-7">
              <Button variant="ghost" size="sm" onClick={cancelDraft}>
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={!draft.name.trim()}
                onClick={() => {
                  variants.current[draft.appearance] = draft;
                  const themes = Object.values(variants.current).map(
                    (theme) => ({
                      ...theme,
                      name: draft.name.trim(),
                      ...(theme.collection?.id.startsWith("custom:")
                        ? {
                            collection: {
                              ...theme.collection,
                              name: draft.name.trim(),
                            },
                          }
                        : {}),
                    }),
                  );
                  void useThemeLibraryStore.getState().saveThemes(themes);
                }}
              >
                Save theme
              </Button>
            </footer>
            <button
              type="button"
              aria-label="Resize theme editor by dragging or using arrow keys"
              className="absolute right-0 bottom-0 flex size-6 touch-none items-end justify-end p-1 text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
              onPointerDown={(event) => startGesture(event, "resize")}
              onPointerMove={moveGesture}
              onPointerUp={endGesture}
              onPointerCancel={endGesture}
              onKeyDown={(event) => {
                if (!event.key.startsWith("Arrow") || !panel.current) return;
                event.preventDefault();
                const rect = panel.current.getBoundingClientRect();
                setGeometry(
                  constrain({
                    left: rect.left,
                    top: rect.top,
                    width:
                      rect.width +
                      16 *
                        (Number(event.key === "ArrowRight") -
                          Number(event.key === "ArrowLeft")),
                    height:
                      rect.height +
                      16 *
                        (Number(event.key === "ArrowDown") -
                          Number(event.key === "ArrowUp")),
                  }),
                );
              }}
            >
              <Grip className="size-3" />
            </button>
          </>
        )}
      </div>
    </>
  );
}
