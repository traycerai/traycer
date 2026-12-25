import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import { deriveCollabUser } from "@/editor-core/awareness/derive-collab-user";
import { artifactFolderChain } from "@/lib/artifacts/artifact-folder-chain";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { MarkdownArtifactKind } from "@traycer/protocol/common/registry";
import { EPIC_NODE_PLACEHOLDER_TEXT } from "@/lib/artifacts/node-display";
import {
  memo,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import {
  Pressable,
  StyleSheet,
  View,
  type ScrollViewProps,
  type TextStyle,
} from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { common, Loading, useAppearance } from "../../appearance";
import { BlockList, gapAbove } from "../../chat/markdown/Blocks";
import {
  MarkdownHostProvider,
  type MarkdownHost,
} from "../../chat/markdown/host";
import { MONO, useLook, type Look } from "../../chat/markdown/look";
import type { Block } from "../../chat/markdown/types";
import { useLinkHost } from "../../chat/markdown/useLinkHost";
import { AppText, EmptyState, haptic, toast } from "../../parts";
import type { MenuItem } from "../../shell/bar";
import { useNavigator, useStage } from "../../shell/navigator";
import { composeComment, openThread } from "../comments/open";
import { useReveal } from "../comments/reveal";
import { openSendText } from "../comments/send";
import { useThreads } from "../comments/threads";
import { useRoots } from "../files/useRoots";
import { useArtifactBar } from "./bar";
import { BlockEditor, FormatBar, type BlockEditorHandle } from "./BlockEditor";
import { ChildList } from "./ChildList";
import { anchorName, paintAnchor } from "./document/anchor";
import { ATTACHED, itemNode, nodeBlocks, threadsIn } from "./document/blocks";
import {
  elementNode,
  elementOf,
  nodeKey,
  nodeText,
  numberAttribute,
} from "./document/node";
import { AttachedPicture, ComingPicture } from "./document/pictures";
import { useDocument } from "./document/source";
import { artifactsSlice, treeSlice } from "./live";
import { canListVersions, openMarkdownVersions } from "./MarkdownVersions";
import { PassageSheet, type Passage } from "./Passage";
import { People } from "./People";
import { isTracked, StatusControl } from "./status";
import type { ArtifactViewProps } from "./useArtifact";
import {
  useDocumentEditor,
  type DocumentEditor,
  type Editing,
} from "./useDocumentEditor";
import {
  canAddPictures,
  choosePicture,
  useAddPicture,
  type Coming,
} from "./useAddPicture";
import { useCanEdit } from "./writes";

const SLOW_MS = 15_000;
const LANDED_MS = 1_600;
const NO_NAMES: ReadonlyMap<string, string> = new Map();
const NOTHING: readonly JsonContent[] = [];
/** Parts that can be removed, but have no text to change. */
const NOT_TEXT = new Set(["image", "uiPreviewBlock", "horizontalRule"]);
/** Room for the format bar between the caret and the keyboard. */
const CARET_GAP = 64;

/** What a part of the document does when it is touched. */
interface RowActions {
  readonly hold: (node: JsonContent) => void;
  readonly tap: (node: JsonContent) => void;
  readonly tick: DocumentEditor["tick"];
}

/** The open field has the type of the part it stands in for. */
function fieldStyle({ place, draft }: Editing, look: Look): TextStyle {
  if (draft.code) return { ...look.code, fontFamily: MONO };
  const { node, below } = place;
  return node?.type === "heading" && !below
    ? look.headings[(numberAttribute(node, "level") ?? 1) - 1]
    : look.body;
}

function page(props: ScrollViewProps): ReactElement<ScrollViewProps> {
  return <KeyboardAwareScrollView {...props} bottomOffset={CARET_GAP} />;
}

export function MarkdownArtifact({
  threadId,
  ...props
}: ArtifactViewProps<MarkdownArtifactKind> & { threadId: string | null }) {
  const { remote, task, artifact, records } = props;
  const go = useNavigator();
  const { computer } = useStage();
  const { bottom } = useSafeAreaInsets();
  const look = useLook("plain", "document");
  const canEdit = useCanEdit(computer, task.id);
  const document = useDocument(props);
  const { nodes, status, write, stand } = document;
  const canWrite = write !== null;
  const editor = useDocumentEditor(write);
  const { editing, writing } = editor;
  const pictures = useAddPicture({
    remote,
    epicId: task.id,
    artifactId: artifact.id,
    write,
  });
  const takesPictures = canWrite && canAddPictures(remote);
  const typing = useRef<BlockEditorHandle>(null);
  const list = useRef<LegendListRef>(null);
  const [landing, setLanding] = useState(threadId);
  const [landed, setLanded] = useState<string | null>(null);

  const threads = useThreads(task.id, artifact.id, records);
  const markedIds = threads
    .filter((thread) => !thread.resolved || thread.threadId === landing)
    .map((thread) => thread.threadId)
    .sort()
    .join("\n");
  /** The same set until its threads change, so a reply draws no text again. */
  const marked = useMemo(() => new Set(markedIds.split("\n")), [markedIds]);

  const { roots } = useRoots(remote, task, "directory", null);
  const links = useLinkHost({
    taskId: task.id,
    hostId: remote.hostId,
    roots: () =>
      roots.status === "ready" ? roots.data.map(({ path }) => path) : [],
    folder: artifactFolderChain(
      treeSlice(records),
      artifactsSlice(records),
      artifact.id,
    ),
    names: NO_NAMES,
    openChat: null,
  });
  const latest = useRef<RowActions | null>(null);
  const rows = useMemo<RowActions>(
    () => ({
      hold: (node) => latest.current?.hold(node),
      tap: (node) => latest.current?.tap(node),
      tick: (task, done) => latest.current?.tick(task, done),
    }),
    [],
  );
  const host = useMemo<MarkdownHost>(
    () => ({
      ...links,
      setChecked: canWrite
        ? (item, checked) => {
            const task = itemNode(item);
            if (task !== null) rows.tick(task, checked);
          }
        : null,
      renderPicture: ({ src, alt }) =>
        src.startsWith(ATTACHED) ? (
          <AttachedPicture
            remote={remote}
            epicId={task.id}
            artifactId={artifact.id}
            hash={src.slice(ATTACHED.length)}
            alt={alt}
          />
        ) : undefined,
      openThread: (id) =>
        openThread(go, task, { artifactId: artifact.id, threadId: id }),
    }),
    [artifact.id, canWrite, go, links, remote, rows, task],
  );

  const scrollTo = (index: number): void => {
    void list.current?.scrollToIndex({
      index,
      animated: true,
      viewPosition: 0.2,
    });
    setLanded(nodeKey(nodes[index]));
  };
  function reveal(id: string): boolean {
    const index = nodes.findIndex((node) => threadsIn(node).includes(id));
    if (index >= 0) scrollTo(index);
    return index >= 0;
  }
  useReveal(artifact.id, (id) => {
    setLanding(id);
    if (!reveal(id))
      toast({ message: "This comment’s words are no longer in the document." });
  });
  const land = useEffectEvent(() => {
    if (landing !== null) reveal(landing);
  });
  const filled = nodes.length > 0;
  useEffect(() => {
    if (filled) land();
  }, [filled]);
  useEffect(() => {
    if (landed === null) return;
    const timer = setTimeout(() => setLanded(null), LANDED_MS);
    return () => clearTimeout(timer);
  }, [landed]);

  async function anchor(passage: Passage, id: string): Promise<void> {
    const element = elementOf(passage.node);
    if (element === null || write === null) return;
    const name = await anchorName(id);
    await write(() => {
      // An edit made meanwhile may have moved or removed the words.
      const words = nodeText(elementNode(element));
      if (
        element.parent !== null &&
        words.slice(passage.from, passage.to) === passage.quote
      )
        paintAnchor(element, passage.from, passage.to, name, id);
    });
  }
  function comment(passage: Passage): void {
    go.back();
    composeComment(go, remote, task, {
      artifact,
      anchor: null,
      quote: passage.quote,
      onClose: () => undefined,
      onSent: (id) =>
        void anchor(passage, id).catch(() =>
          toast({
            message: "The comment was saved, but its words are not marked.",
          }),
        ),
    });
  }
  function edit(node: JsonContent): void {
    if (!editor.edit(node))
      toast({ message: "Edit this table on your computer." });
  }
  async function addAtEnd(): Promise<void> {
    try {
      const picked = await choosePicture();
      if (picked !== null) pictures.add(picked, nodes.at(-1) ?? null);
    } catch {
      toast({ message: "Couldn’t read this image.", tone: "error" });
    }
  }
  function hold(node: JsonContent): void {
    if (nodeText(node).trim() === "" && !canWrite) return;
    haptic("tap");
    const then = (run: () => void) => (): void => {
      go.back();
      run();
    };
    go.present({
      title: "Passage",
      detents: "fit",
      render: () => (
        <PassageSheet
          node={node}
          onComment={comment}
          onSend={({ quote }) => {
            go.back();
            openSendText(go, computer, task, artifact, quote);
          }}
          change={
            canWrite
              ? {
                  onEdit: NOT_TEXT.has(node.type ?? "")
                    ? null
                    : then(() => edit(node)),
                  onAdd: then(() => editor.add(node)),
                  onPicture: takesPictures
                    ? (picked) => {
                        go.back();
                        pictures.add(picked, node);
                      }
                    : null,
                  onRemove: then(() => editor.remove(node)),
                }
              : null
          }
        />
      ),
    });
  }
  useLayoutEffect(() => {
    latest.current = {
      hold,
      tap: (node) => (NOT_TEXT.has(node.type ?? "") ? hold(node) : edit(node)),
      tick: editor.tick,
    };
  });

  const blank = nodes.every(
    (node) => node.type === "paragraph" && nodeText(node).trim() === "",
  );
  const nested = records.artifacts.some(
    ({ parentId }) => parentId === artifact.id,
  );
  const prompt =
    blank && !nested
      ? EPIC_NODE_PLACEHOLDER_TEXT[artifact.kind]
      : "Start writing…";
  const field = editing !== null && (
    <BlockEditor
      key={String(editing.place.below)}
      ref={typing}
      initial={editing.draft.text}
      code={editing.draft.code}
      placeholder={prompt}
      style={fieldStyle(editing, look)}
      onEnd={(text) => editor.finish(editing, text)}
    />
  );
  const target = editing?.place.node ?? null;
  const editedKey = target === null ? null : nodeKey(target);
  const below = editing?.place.below === true;
  useEffect(() => {
    if (target === null) return;
    const me = deriveCollabUser(
      useAuthStore.getState().profile ?? { userName: null, email: null },
    );
    stand(me, elementOf(target));
    return () => stand(me, null);
  }, [stand, target]);

  const contents: MenuItem[] = nodes.flatMap((node, index) => {
    const level = node.type === "heading" ? node.attrs?.level : null;
    const title = level === 1 || level === 2 ? nodeText(node).trim() : "";
    return title === ""
      ? []
      : [
          {
            title: level === 2 ? `    ${title}` : title,
            onPress: () => scrollTo(index),
          },
        ];
  });
  useArtifactBar(props, {
    title: null,
    buttons: canWrite
      ? [
          writing
            ? {
                label: "Done",
                prominent: true,
                onPress: () => editor.setWriting(false),
              }
            : {
                label: "Edit",
                symbol: "pencil",
                onPress: () => editor.setWriting(true),
              },
        ]
      : [],
    menu: [
      ...(contents.length > 1
        ? [
            {
              title: "Contents",
              symbol: "list.bullet.indent" as const,
              children: contents,
            },
          ]
        : []),
      ...(canListVersions(remote)
        ? [
            {
              title: "Version history",
              symbol: "clock.arrow.circlepath" as const,
              onPress: () =>
                openMarkdownVersions(go, {
                  remote,
                  task,
                  artifactId: artifact.id,
                  canEdit,
                }),
            },
          ]
        : []),
    ],
  });

  const renderItem = ({
    item,
    index,
  }: {
    item: JsonContent;
    index: number;
  }) => {
    const edited = editedKey !== null && nodeKey(item) === editedKey;
    const carets = document.body?.carets.get(nodeKey(item));
    return (
      <>
        {edited && !below ? (
          field
        ) : (
          <Node
            node={item}
            before={index === 0 ? null : nodes[index - 1]}
            marked={marked}
            look={look}
            landed={landed !== null && landed === nodeKey(item)}
            writing={writing}
            onHold={rows.hold}
            onTap={rows.tap}
          />
        )}
        {carets !== undefined && <People carets={carets} />}
        {edited && below && field}
        <ComingPictures
          pictures={pictures.coming.filter(
            (picture) => picture.below === nodeKey(item),
          )}
        />
      </>
    );
  };

  if (status === "failed")
    return (
      <EmptyState
        symbol="wifi.slash"
        title="This document isn’t available right now."
        detail="It couldn’t be opened on its host."
        action={{ label: "Retry", onPress: document.reload }}
      />
    );
  if (status === "loading") return <Waiting />;
  return (
    <MarkdownHostProvider value={host}>
      <LegendList<JsonContent>
        ref={list}
        style={common.fill}
        data={blank && canWrite ? NOTHING : nodes}
        extraData={renderItem}
        keyExtractor={nodeKey}
        getItemType={({ type }) => type}
        renderItem={renderItem}
        estimatedItemSize={64}
        drawDistance={600}
        renderScrollComponent={page}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        maintainVisibleContentPosition
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[
          styles.page,
          { paddingBottom: bottom + (editing === null ? 40 : 40 + CARET_GAP) },
        ]}
        ListHeaderComponent={
          isTracked(artifact) ? (
            <StatusControl
              remote={remote}
              epicId={task.id}
              artifact={artifact}
              canEdit={canEdit}
            />
          ) : null
        }
        ListEmptyComponent={
          <>
            {field || (
              <AddText
                label={canWrite ? prompt : "Nothing here yet."}
                onPress={
                  canWrite
                    ? () =>
                        nodes.length > 0 ? edit(nodes[0]) : editor.add(null)
                    : null
                }
              />
            )}
            <ComingPictures pictures={pictures.coming} />
          </>
        }
        ListFooterComponent={
          <>
            {writing && canWrite && !blank && (
              <AddText
                label="Add text"
                onPress={() => editor.add(nodes[nodes.length - 1])}
              />
            )}
            {writing && takesPictures && (
              <AddText label="Add image" onPress={() => void addAtEnd()} />
            )}
            <ChildList task={task} artifactId={artifact.id} records={records} />
          </>
        }
      />
      {editing !== null && (
        <FormatBar
          code={editing.draft.code}
          onChange={(change) => typing.current?.change(change)}
          onDone={editor.close}
        />
      )}
    </MarkdownHostProvider>
  );
}

const Node = memo(function Node({
  node,
  before,
  marked,
  look,
  landed,
  writing,
  onHold,
  onTap,
}: {
  node: JsonContent;
  before: JsonContent | null;
  marked: ReadonlySet<string>;
  look: Look;
  landed: boolean;
  /** A tap edits the part, so nothing in it takes the tap. */
  writing: boolean;
  onHold: (node: JsonContent) => void;
  onTap: (node: JsonContent) => void;
}) {
  const { colors } = useAppearance();
  const blocks = nodeBlocks(node, marked);
  const above: Block | undefined =
    before === null ? undefined : nodeBlocks(before, marked).at(-1);
  const gap = blocks.length === 0 ? 0 : gapAbove(above, blocks[0], look);
  return (
    <Pressable
      accessible={false}
      onPress={writing ? () => onTap(node) : undefined}
      onLongPress={() => onHold(node)}
      style={({ pressed }) => [
        styles.node,
        { paddingTop: gap },
        (landed || (writing && pressed)) && {
          backgroundColor: colors.selected,
        },
      ]}
    >
      <View pointerEvents={writing ? "none" : "auto"}>
        <BlockList
          blocks={blocks}
          look={look}
          base={look.body}
          muted={false}
          depth={0}
          selectable={false}
        />
      </View>
    </Pressable>
  );
});

function ComingPictures({ pictures }: { pictures: readonly Coming[] }) {
  return pictures.map(({ id, uri }) => <ComingPicture key={id} uri={uri} />);
}

/** Where something new can be started. */
function AddText({
  label,
  onPress,
}: {
  label: string;
  /** `null` when the document cannot be changed here. */
  onPress: (() => void) | null;
}) {
  return (
    <Pressable
      accessibilityRole={onPress === null ? undefined : "button"}
      disabled={onPress === null}
      onPress={() => onPress?.()}
      style={styles.add}
    >
      <AppText kind="body" tone="muted">
        {label}
      </AppText>
    </Pressable>
  );
}

/** A document that is taking long says so instead of loading for ever. */
function Waiting() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <View style={common.fill}>
      {slow ? (
        <EmptyState
          symbol="hourglass"
          title="This document hasn’t loaded yet."
        />
      ) : (
        <Loading label="Loading artifact" />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 20, paddingTop: 16 },
  node: { borderRadius: 8, borderCurve: "continuous" },
  add: { minHeight: 44, justifyContent: "center" },
});
