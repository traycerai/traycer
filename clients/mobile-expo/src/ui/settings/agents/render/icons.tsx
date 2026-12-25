import type { SFSymbol } from "expo-symbols";
import { SymbolView } from "expo-symbols";
import { useContext, type ReactNode } from "react";
import { View } from "react-native";
import { CollectContext } from "./collect";
import { iconSymbols } from "./content";
import { TextStyleContext, usePalette } from "./context";
import { unspoken } from "./elements";
import { resolveClasses } from "./style";

/** The system symbol for each icon the reference pages draw. */
const SYMBOLS = {
  Activity: "waveform.path.ecg",
  AlertCircle: "exclamationmark.circle",
  AlertTriangle: "exclamationmark.triangle",
  Archive: "archivebox",
  ArrowDown: "arrow.down",
  ArrowLeft: "chevron.left",
  ArrowRight: "arrow.right",
  ArrowUp: "arrow.up",
  ArrowUpRight: "arrow.up.right",
  Ban: "nosign",
  Blocks: "puzzlepiece.extension",
  BookOpen: "book",
  Bot: "cpu",
  Box: "shippingbox",
  Boxes: "shippingbox",
  Braces: "curlybraces",
  Bug: "ladybug",
  Building2: "building.2",
  Calendar: "calendar",
  Check: "checkmark",
  CheckCircle2: "checkmark.circle",
  ChevronDown: "chevron.down",
  ChevronLeft: "chevron.left",
  ChevronRight: "chevron.right",
  ChevronUp: "chevron.up",
  ChevronsUpDown: "chevron.up.chevron.down",
  Circle: "circle",
  CircleAlert: "exclamationmark.circle",
  CircleArrowUp: "arrow.up.circle",
  CircleCheck: "checkmark.circle",
  CircleDot: "circle.inset.filled",
  CircleSlash: "nosign",
  CircleX: "xmark.circle",
  Clipboard: "doc.on.clipboard",
  Clock: "clock",
  Cloud: "cloud",
  Code: "chevron.left.forwardslash.chevron.right",
  Copy: "doc.on.doc",
  Cpu: "cpu",
  CreditCard: "creditcard",
  Database: "cylinder",
  Download: "arrow.down.circle",
  Ellipsis: "ellipsis",
  ExternalLink: "arrow.up.right",
  Eye: "eye",
  EyeOff: "eye.slash",
  File: "doc",
  FileText: "doc.text",
  FileUp: "arrow.up.doc",
  FileWarning: "exclamationmark.triangle",
  Folder: "folder",
  FolderGit2: "folder",
  FolderOpen: "folder",
  FolderPlus: "folder.badge.plus",
  Gauge: "gauge.with.dots.needle.33percent",
  GitBranch: "arrow.triangle.branch",
  GitMerge: "arrow.triangle.merge",
  Globe: "globe",
  Grip: "line.3.horizontal",
  GripVertical: "line.3.horizontal",
  HelpCircle: "questionmark.circle",
  History: "clock.arrow.circlepath",
  Hourglass: "hourglass",
  Image: "photo",
  Info: "info.circle",
  Key: "key",
  KeyRound: "key",
  Laptop: "laptopcomputer",
  Layers: "square.3.layers.3d",
  LayoutGrid: "square.grid.2x2",
  Link: "link",
  Link2: "link",
  List: "list.bullet",
  ListChecks: "checklist",
  ListFilter: "line.3.horizontal.decrease.circle",
  Lock: "lock",
  LockOpen: "lock.open",
  LogIn: "rectangle.portrait.and.arrow.right",
  LogOut: "rectangle.portrait.and.arrow.right",
  Mail: "envelope",
  MessageSquare: "bubble.left",
  Minus: "minus",
  Monitor: "desktopcomputer",
  MonitorSmartphone: "macbook.and.iphone",
  Moon: "moon",
  MoreHorizontal: "ellipsis",
  MoreVertical: "ellipsis",
  MousePointer2: "cursorarrow",
  Network: "network",
  Package: "shippingbox",
  Palette: "paintpalette",
  Paperclip: "paperclip",
  Pause: "pause",
  Pencil: "pencil",
  Pin: "pin",
  Play: "play",
  Plug: "powerplug",
  Plus: "plus",
  Puzzle: "puzzlepiece.extension",
  RefreshCw: "arrow.clockwise",
  RotateCcw: "arrow.counterclockwise",
  RotateCw: "arrow.clockwise",
  Route: "arrow.triangle.swap",
  Scale: "scalemass",
  Search: "magnifyingglass",
  Send: "paperplane",
  Server: "server.rack",
  Settings: "gearshape",
  Settings2: "slider.horizontal.3",
  Shapes: "square.on.circle",
  Share2: "square.and.arrow.up",
  Shield: "shield",
  ShieldAlert: "exclamationmark.shield",
  ShieldCheck: "checkmark.shield",
  SlidersHorizontal: "slider.horizontal.3",
  Smartphone: "iphone",
  Sparkle: "sparkle",
  Sparkles: "sparkles",
  Square: "square",
  SquareTerminal: "terminal",
  Star: "star",
  Sun: "sun.max",
  Tag: "tag",
  Terminal: "terminal",
  TerminalSquare: "terminal",
  Timer: "timer",
  Trash: "trash",
  Trash2: "trash",
  TriangleAlert: "exclamationmark.triangle",
  Undo2: "arrow.uturn.backward",
  Unplug: "powerplug",
  Upload: "arrow.up.circle",
  User: "person",
  UserPlus: "person.badge.plus",
  Users: "person.2",
  Wrench: "wrench",
  X: "xmark",
  XCircle: "xmark.circle",
  Zap: "bolt",
} as const satisfies Readonly<Record<string, SFSymbol>>;

function symbolFor(name: string): SFSymbol | undefined {
  const bare = name.replace(/^Lucide/, "").replace(/Icon$/, "");
  return Object.entries(SYMBOLS).find(([key]) => key === bare)?.[1];
}

interface IconProps {
  readonly className?: string;
  readonly size?: number | string;
  readonly color?: string;
}

type Icon = (props: IconProps) => ReactNode;
const made = new Map<string, Icon>();

/** The component a page imports as `name` from its icon library. */
export function iconFor(name: string): Icon {
  const held = made.get(name);
  if (held !== undefined) return held;
  const symbol = symbolFor(name);
  const Drawn: Icon = ({ className, size, color }) => {
    const palette = usePalette();
    const inherited = useContext(TextStyleContext);
    const collecting = useContext(CollectContext) !== null;
    const { box, text, hidden } = resolveClasses(className, palette, {
      disabled: false,
      onPage: false,
    });
    if (hidden || collecting || symbol === undefined) return null;
    const side =
      typeof box.width === "number"
        ? box.width * 1.15
        : typeof size === "number"
          ? size
          : 17;
    const ink =
      text.color ??
      (color === undefined || color === "currentColor" ? undefined : color) ??
      inherited.color ??
      palette.colors.text;
    return (
      <View style={{ flexShrink: 0, marginTop: box.marginTop }}>
        <SymbolView
          {...unspoken}
          name={symbol}
          size={side}
          tintColor={ink}
          resizeMode="scaleAspectFit"
          style={{ width: side, height: side }}
        />
      </View>
    );
  };
  const icon = Object.assign(Drawn, { tag: "icon", symbol, displayName: name });
  if (symbol !== undefined) iconSymbols.set(icon, symbol);
  made.set(name, icon);
  return icon;
}

/** The icons this folder's own controls draw. */
export const RevertIcon = iconFor("RotateCcw");
