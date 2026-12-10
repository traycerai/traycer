import {
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import * as m from "motion/react-m";
import { shallow } from "zustand/shallow";
import { useAppearanceHeaderStripItem } from "@/stores/tabs/use-header-tabs";
import type { HeaderTab } from "@/stores/tabs/types";
import { useHeaderTabDisplacementTransition } from "../tab-chrome-tokens";
import {
  useStripTabItem,
  type HeaderTabDndConfig,
} from "../use-strip-tab-item";
import { useStripItemDisplacement } from "../use-strip-item-displacement";
import { stripItemPinPropsEqual, stripItemTabs } from "../tab-strip-rows";
import {
  stripTabItemInputOf,
  type SideStripHandlers,
  type SideStripItemProps,
} from "./side-strip-item-input";
import { SideSplitItem } from "./side-strip-split-item";
import { SideStripTabRow } from "./side-strip-tab-row";
import { StripAgentGroup } from "./strip-agent-group";
import { memberRowOf, stripTabMembersEqual } from "./strip-sections";
import { useStripTaskGroup } from "./strip-task-group";
import { useSideTabJoin } from "./side-tab-join";

/** `members` by what they draw, every other prop by identity. */
function sideStripItemPropsEqual(
  prev: SideStripItemProps,
  next: SideStripItemProps,
): boolean {
  const { members: prevMembers, ...prevRest } = prev;
  const { members: nextMembers, ...nextRest } = next;
  return (
    shallow(prevRest, nextRest) &&
    stripTabMembersEqual(prevMembers, nextMembers)
  );
}

/** One strip item, a lone tab or a split pair, with its reorder frame. */
export const SideStripItem = memo(function SideStripItem(
  props: SideStripItemProps,
): ReactNode {
  const item = useAppearanceHeaderStripItem(props.itemId);
  if (item === null) return null;
  if (item.kind === "split")
    return <PinAwareSideSplitItem {...props} item={item} />;
  return <PinAwareSideTabItem {...props} tab={item.tab} />;
}, sideStripItemPropsEqual);

/**
 * {@link sideStripItemPropsEqual} one level down, where the item's tabs are
 * known: the handlers' pin batch by each tab's reading, since the batch is
 * rebuilt whenever the strip's task list changes.
 */
function sideItemPropsEqual<P extends SideStripItemProps>(
  tabsOf: (props: P) => ReadonlyArray<HeaderTab>,
): (prev: P, next: P) => boolean {
  return (prev, next) => {
    const { members: prevMembers, handlers: prevHandlers, ...prevRest } = prev;
    const { members: nextMembers, handlers: nextHandlers, ...nextRest } = next;
    return (
      shallow(prevRest, nextRest) &&
      stripTabMembersEqual(prevMembers, nextMembers) &&
      stripItemPinPropsEqual<SideStripHandlers>(() => tabsOf(next))(
        prevHandlers,
        nextHandlers,
      )
    );
  };
}

/** A lone tab: its reorder frame, displaced along y, around its row. */
function SideTabItem(
  props: SideStripItemProps & { readonly tab: HeaderTab },
): ReactNode {
  const transition = useHeaderTabDisplacementTransition();
  const frameRef = useRef<HTMLDivElement | null>(null);
  const y = useStripItemDisplacement({
    nodeRef: frameRef,
    offset: props.offset,
    transition,
  });
  const dnd = useMemo<HeaderTabDndConfig>(
    () => ({
      stripItemId: props.itemId,
      index: props.stripIndex,
      isDropSlot: true,
    }),
    [props.itemId, props.stripIndex],
  );
  const input = stripTabItemInputOf(
    {
      tab: props.tab,
      index: props.memberOffset,
      dnd,
      isActive: props.isActive,
    },
    props.handlers,
  );
  const { rootRef, ...item } = useStripTabItem(input);
  const [rowNode, setRowNode] = useState<HTMLDivElement | null>(null);
  const bindRow = useCallback(
    (node: HTMLDivElement | null) => {
      rootRef(node);
      setRowNode(node);
    },
    [rootRef],
  );
  const joined = useSideTabJoin(
    props.isActive && !item.isDragging,
    rowNode,
    props.tab,
  );
  const section = memberRowOf(props.members, props.tab);
  const group = useStripTaskGroup(props.tab, props.isActive, section);
  return (
    <m.div
      ref={frameRef}
      initial={false}
      // Hidden on the frame the overlay first paints, so the column never
      // shows two copies of the dragged row.
      animate={{ opacity: item.isDragging ? 0 : 1 }}
      style={{ y }}
      transition={transition}
      data-strip-item-id={props.itemId}
      data-strip-item-mergeable="true"
      data-strip-lane={props.lane ?? undefined}
      className="relative flex flex-col"
    >
      <SideStripTabRow
        item={item}
        rootRef={bindRow}
        input={input}
        variant={props.variant}
        shape="row"
        inBlock={props.inBlock}
        dropIndicator={props.dropIndicator}
        joined={joined}
        group={group}
        section={section}
      />
      <StripAgentGroup group={group} caption={null} />
    </m.div>
  );
}

const PinAwareSideTabItem = memo(
  SideTabItem,
  sideItemPropsEqual<SideStripItemProps & { readonly tab: HeaderTab }>(
    (props) => [props.tab],
  ),
);

const PinAwareSideSplitItem = memo(
  SideSplitItem,
  sideItemPropsEqual<ComponentProps<typeof SideSplitItem>>((props) =>
    stripItemTabs(props.item),
  ),
);
