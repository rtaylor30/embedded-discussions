/**
 * Partition an already ordered timeline without using click order or re-sorting ties.
 * @template T
 * @param {readonly T[]} entries
 * @param {readonly string[]} ids
 * @param {(entry:T) => string} idOf
 * @returns {{moved:T[], remaining:T[], index:number}}
 */
export function partitionTopic(entries, ids, idOf) {
  const selected = new Set(ids);
  if (!selected.size || selected.size !== ids.length) throw new RangeError("Select distinct messages");
  const moved = [], remaining = [];
  let index = -1;
  for (const entry of entries) {
    if (selected.has(idOf(entry))) {
      if (index < 0) index = remaining.length;
      moved.push(entry);
    } else remaining.push(entry);
  }
  if (moved.length !== selected.size) throw new RangeError("Selection must belong to one topic");
  return { moved, remaining, index };
}
