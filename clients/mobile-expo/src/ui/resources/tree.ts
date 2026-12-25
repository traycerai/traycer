export function nestedRows<T extends { id: string; parentId: string | null }>(
  items: T[],
) {
  const known = new Set(items.map((item) => item.id));
  const children = new Map<string | null, T[]>();
  for (const item of items) {
    const parent =
      item.parentId && known.has(item.parentId) ? item.parentId : null;
    const group = children.get(parent);
    if (group) group.push(item);
    else children.set(parent, [item]);
  }
  const rows: { item: T; depth: number }[] = [];
  const seen = new Set<string>();
  // An orphan or a parent cycle must not hide the only way to open an artifact.
  for (const root of [...(children.get(null) ?? []), ...items]) {
    const stack = [{ item: root, depth: 0 }];
    while (stack.length) {
      const row = stack.pop();
      if (!row || seen.has(row.item.id)) continue;
      seen.add(row.item.id);
      rows.push(row);
      const descendants = children.get(row.item.id);
      if (descendants)
        for (let i = descendants.length - 1; i >= 0; i--)
          stack.push({ item: descendants[i], depth: row.depth + 1 });
    }
  }
  return rows;
}
