/** The host owns resource discovery. Extensions own supported types and presentation. */
export function defineArtifactType(type, options) {
  if (typeof type !== "string" || !type.trim() || type !== type.trim() || !options || typeof options !== "object") {
    throw new TypeError("Expected an artifact type and presentation");
  }
  for (const key of ["label","icon","color","background"]) {
    if (options[key] != null && typeof options[key] !== "string") throw new TypeError("Invalid artifact " + key);
  }
  return Object.freeze({type, label:options.label || type, icon:options.icon, color:options.color, background:options.background});
}

export function artifactURL(value) {
  if (typeof value !== "string" || !/^(https?:\/\/|\/(?![\/\\]))/i.test(value) || /[\x00-\x1f]/.test(value)) return false;
  try { return Boolean(new URL(value,"https://example.invalid").host); }
  catch { return false; }
}

/** @param {any[]} rows @param {Map<string,any>} types */
export function supportedArtifacts(rows,types,limit = 10) {
  if (!Array.isArray(rows)) throw new TypeError("Artifact search must return an array");
  const seen = new Set(), result = [];
  for (const row of rows) {
    if (result.length >= limit) break;
    if (!types.has(row?.type) || !artifactURL(row.url) || typeof row.title !== "string" || !row.title.trim()) continue;
    const key = JSON.stringify([row.type,row.url]);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(Object.freeze({type:row.type,url:row.url,title:row.title.trim()}));
  }
  return result;
}

/** In-memory adapter for small resource catalogs. */
export function createArtifactProvider(rows) {
  return Object.freeze({
    search(query,{types,limit = 10}) {
      const needle = query.trim().toLowerCase();
      return rows.filter(row => types.includes(row.type) &&
        [row.type,row.title,row.url].some(value => String(value).toLowerCase().includes(needle))).slice(0,limit);
    }
  });
}

/** Apply trusted display preferences to both suggestions and posted links. */
export function decorateArtifact(element,style) {
  if (!style) return;
  const doc = element.ownerDocument;
  if (style.icon) {
    const icon = doc.createElement("span");
    icon.setAttribute("aria-hidden","true");
    icon.textContent = style.icon + " ";
    element.prepend(icon);
  }
  if (style.color) element.style.color = style.color;
  if (style.background) element.style.backgroundColor = style.background;
}
