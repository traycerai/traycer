import {
  horizontalScrollFadeClass,
  useHorizontalScrollEdges,
} from "@/hooks/ui/use-horizontal-scroll-edges";
import { cn } from "@/lib/utils";
import { useRef, type ComponentPropsWithoutRef, type ReactNode } from "react";

interface TableProps {
  children?: ReactNode;
  node?: unknown;
  [key: string]: unknown;
}

export function TableWrapper({ children }: TableProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const edges = useHorizontalScrollEdges(scrollerRef, tableRef, false);
  return (
    <div
      ref={scrollerRef}
      className={cn("traycer-md-table-wrap", horizontalScrollFadeClass(edges))}
    >
      <table ref={tableRef}>{children}</table>
    </div>
  );
}

export function TableHead({
  children,
}: {
  children?: ReactNode;
  node?: unknown;
  [key: string]: unknown;
}) {
  return <thead>{children}</thead>;
}

/** A header with no alignment of its own reads left, as it did before. */
function resolveHeaderAlignClass(align: string | undefined): string {
  if (align === "center") return "text-center";
  if (align === "right") return "text-right";
  return "text-left";
}

/** A cell with no alignment inherits, so it gets no class at all. */
function resolveCellAlignClass(align: string | undefined): string | null {
  if (align === "center") return "text-center";
  if (align === "right") return "text-right";
  if (align === "left") return "text-left";
  return null;
}

type TableHeaderProps = ComponentPropsWithoutRef<"th"> & { node?: unknown };

export function TableHeader({
  children,
  className,
  align,
  node: _node,
  ...restProps
}: TableHeaderProps) {
  return (
    <th
      {...restProps}
      className={cn("traycer-md-th", resolveHeaderAlignClass(align), className)}
    >
      {children}
    </th>
  );
}

type TableCellProps = ComponentPropsWithoutRef<"td"> & { node?: unknown };

export function TableCell({
  children,
  className,
  align,
  node: _node,
  ...restProps
}: TableCellProps) {
  return (
    <td
      {...restProps}
      className={cn("traycer-md-td", resolveCellAlignClass(align), className)}
    >
      {children}
    </td>
  );
}

export function TableRow({
  children,
}: {
  children?: ReactNode;
  node?: unknown;
  [key: string]: unknown;
}) {
  return <tr className="traycer-md-tr">{children}</tr>;
}
