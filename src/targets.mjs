import { escapeContent } from "./content.mjs";

/** @param {any[]} targets @param {number} [limit] */
export function uniqueTargets(targets, limit = 10) {
  if (!Array.isArray(targets)) throw new TypeError("Entity target search must return an array");
  const seen = new Set(), result = [];
  for (const target of targets) {
    if (result.length >= limit) break;
    if (!target || typeof target.type !== "string" || typeof target.label !== "string" ||
      !["string","number"].includes(typeof target.id)) continue;
    const type = target.type.trim(), id = String(target.id).trim(), label = target.label.trim();
    const key = JSON.stringify([type,id]);
    if (!label || !type || !id || seen.has(key)) continue;
    seen.add(key);
    result.push(Object.freeze({type,id,label}));
  }
  return result;
}

/** In-memory adapter for the entity target provider port. Supply rows or a function returning current rows.
 * @param {any[] | Function} source
 */
export function createEntityTargetProvider(source) {
  return Object.freeze({
    search(query, { limit = 10 } = {}) {
      const rows = typeof source === "function" ? source() : source;
      const needle = query.trim().toLowerCase();
      return uniqueTargets(rows.filter(row => [row.type,row.label,row.id].some(value =>
        String(value).toLowerCase().includes(needle))),limit);
    }
  });
}

/** Track selected ranges through edits. A reference edited internally becomes ordinary text.
 * @param {any} state @param {string} next
 */
export function trackReferences(state,next) {
  const previous = state.previous ?? "";
  state.previous = next;
  if (!state.references?.length || previous === next) return;
  let start = 0, suffix = 0;
  while (start < Math.min(previous.length,next.length) && previous[start] === next[start]) start++;
  while (suffix < Math.min(previous.length,next.length)-start && previous[previous.length-1-suffix] === next[next.length-1-suffix]) suffix++;
  const delta = next.length - previous.length;
  state.references = state.references.filter(range => {
    if (range.end <= start) return true;
    if (range.start < previous.length - suffix) return false;
    range.start += delta;
    range.end += delta;
    return true;
  });
}

/** Serialize the exact ranges chosen from the menu. Never infer identity from free text.
 * @param {any} state @param {string} draft
 */
export function referenceContent(state,draft) {
  trackReferences(state,draft);
  if (!state.references?.length) return null;
  let html = "", cursor = 0;
  for (const {start,end,target,artifact} of state.references.slice().sort((a,b) => a.start-b.start)) {
    if (start < cursor) continue;
    const visible = draft.slice(start,end);
    if (artifact && visible === "[[" + artifact.title + "]]") {
      html += escapeContent(draft.slice(cursor,start)) + '<a data-artifact-type="' + escapeContent(artifact.type)
        + '" href="' + escapeContent(artifact.url) + '">' + escapeContent(artifact.title) + "</a>";
    } else if (target && visible === "@" + target.label) {
      html += escapeContent(draft.slice(cursor,start)) + '<span data-entity-type="' + escapeContent(target.type)
        + '" data-entity-id="' + escapeContent(target.id) + '">' + escapeContent(visible) + "</span>";
    } else continue;
    cursor = end;
  }
  return "<p>" + (html + escapeContent(draft.slice(cursor))).trim() + "</p>";
}
