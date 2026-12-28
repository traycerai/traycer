export type ArtifactDeleteOutcome<E> =
  | { readonly outcome: "deleted" }
  | { readonly outcome: "unknown" }
  | { readonly outcome: "refused"; readonly error: E };

export function hasArtifactAncestor(
  parents: ReadonlyMap<string, string | null>,
  id: string,
  ancestor: string,
): boolean {
  const seen = new Set([id]);
  for (
    let parent = parents.get(id);
    parent !== null && parent !== undefined;
    parent = parents.get(parent)
  ) {
    if (seen.has(parent)) return false;
    if (parent === ancestor) return true;
    seen.add(parent);
  }
  return false;
}

function selectedParent(
  parents: ReadonlyMap<string, string | null>,
  picks: ReadonlySet<string>,
  id: string,
): string | null {
  const seen = new Set([id]);
  let closest: string | null = null;
  for (
    let parent = parents.get(id);
    parent !== null && parent !== undefined;
    parent = parents.get(parent)
  ) {
    if (seen.has(parent)) return null;
    seen.add(parent);
    if (closest === null && picks.has(parent)) closest = parent;
  }
  return closest;
}

/** Other orders can create separate deletion groups for a parent and child. */
export function deleteArtifactSelection<E>({
  ids,
  parents,
  send,
  writeQueue,
  goesWith,
}: {
  readonly ids: readonly string[];
  readonly parents: ReadonlyMap<string, string | null>;
  readonly send: (id: string) => Promise<ArtifactDeleteOutcome<E>>;
  // The whole-list write queue controls dispatch. Admit its roots at the press.
  readonly writeQueue: {
    readonly isDeleted: (id: string) => boolean;
    readonly acknowledgeInheritedDelete: (id: string) => void;
  } | null;
  readonly goesWith: (id: string, ancestor: string) => boolean;
}): Promise<ReadonlyMap<string, ArtifactDeleteOutcome<E>>> {
  interface Ready {
    readonly id: string;
    readonly inherited: {
      readonly ancestor: string;
      readonly result: ArtifactDeleteOutcome<E>;
      readonly acknowledged: boolean;
    } | null;
  }
  const selected = new Set(ids);
  const children = new Map<string, string[]>();
  const ready: Ready[] = [];
  for (const id of selected) {
    const parent = selectedParent(parents, selected, id);
    if (parent === null) ready.push({ id, inherited: null });
    else {
      const siblings = children.get(parent);
      if (siblings === undefined) children.set(parent, [id]);
      else siblings.push(id);
    }
  }

  const limit = writeQueue === null ? 3 : selected.size;
  const deleted: ArtifactDeleteOutcome<never> = { outcome: "deleted" };
  const answers = new Map<string, ArtifactDeleteOutcome<E>>();
  const settle = async ({ id, inherited }: Ready): Promise<void> => {
    const covered = inherited !== null && goesWith(id, inherited.ancestor);
    const inheritedAcknowledgement = covered && inherited.acknowledged;
    let acknowledged = inheritedAcknowledgement;
    let result: ArtifactDeleteOutcome<E> = deleted;
    if (writeQueue?.isDeleted(id) !== true) {
      if (covered) {
        result = inherited.result;
      } else {
        result = await send(id);
        acknowledged = result.outcome === "deleted";
      }
      // Observing a tombstone can settle a row without acknowledging our Delete.
      if (result.outcome !== "deleted" && writeQueue?.isDeleted(id) === true)
        result = deleted;
    }
    if (inheritedAcknowledgement) writeQueue?.acknowledgeInheritedDelete(id);
    answers.set(id, result);
    const next =
      result.outcome === "refused"
        ? null
        : { ancestor: covered ? inherited.ancestor : id, result, acknowledged };
    for (const child of children.get(id) ?? [])
      ready.push({ id: child, inherited: next });
  };
  const done =
    Promise.withResolvers<ReadonlyMap<string, ArtifactDeleteOutcome<E>>>();
  let next = 0;
  let active = 0;
  let failed = false;
  const dispatchReady = (): void => {
    if (failed) return;
    while (active < limit && next < ready.length) {
      active++;
      void settle(ready[next++]).then(
        () => {
          active--;
          dispatchReady();
        },
        (error: unknown) => {
          failed = true;
          done.reject(error);
        },
      );
    }
    if (active === 0) done.resolve(answers);
  };
  dispatchReady();
  return done.promise;
}
