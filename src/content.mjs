// Shared by the headless model and the DOM adapter. Require explicit end tags
// so the same input has one root even outside a browser.
const nativeTags = new Set(("a abbr article aside b bdi bdo blockquote br button caption cite code col colgroup " +
  "data dd del details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li " +
  "main mark meter nav ol p picture pre progress q s samp section small span strong sub summary sup table tbody " +
  "td tfoot th thead time tr u ul var wbr").split(" "));
const voidTags = new Set(["br","hr","img","col","wbr"]);

/** @param {string} name */
export function componentName(name) {
  if (!/^[a-z][a-z0-9._]*-[a-z0-9._-]+$/.test(name) ||
    /^(annotation-xml|color-profile|font-face(?:-src|-uri|-format|-name)?|missing-glyph)$/.test(name)) {
    throw new TypeError("Expected a custom element name");
  }
  return name;
}

/** @param {string} value */
export function escapeContent(value) {
  return String(value).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
    .replaceAll('"',"&quot;").replaceAll("'","&#39;");
}

/** @param {string} value */
export function paragraph(value) {
  return "<p>" + escapeContent(value) + "</p>";
}

/** @param {string} value */
function decodeContent(value) {
  const named = { amp:"&", lt:"<", gt:">", quot:'"', apos:"'", nbsp:" " };
  return value.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[0-9a-f]+);/gi, (full,key) => {
    if (key[0] !== "#") return named[key.toLowerCase()];
    const n = key[1].toLowerCase() === "x" ? parseInt(key.slice(2),16) : Number(key.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "�";
  });
}

/** Validate a single balanced element, including its nested markup and quoted attributes.
 * @param {string} input
 */
export function parseContent(input) {
  const invalid = () => new TypeError("content must be a single HTML root element");
  if (typeof input !== "string") throw invalid();
  const content = input.trim();
  const stack = [];
  const open = /<([a-z][a-z0-9._-]*)(?=[\s/>])/iy;
  const close = /<\/([a-z][a-z0-9._-]*)\s*>/iy;
  const attr = /\s+([a-z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/iy;
  const end = /\s*(\/?)>/y;
  let i = 0, tag = "", text = "", start = 0;
  const attributes = new Map();
  while (i < content.length) {
    if (!stack.length && i) throw invalid();
    if (content[i] !== "<") {
      const next = content.indexOf("<",i);
      if (next < 0 || !stack.length) throw invalid();
      text += content.slice(i,next);
      i = next;
      continue;
    }
    close.lastIndex = i;
    const closing = close.exec(content);
    if (closing) {
      if (stack.pop() !== closing[1].toLowerCase()) throw invalid();
      i = close.lastIndex;
      continue;
    }
    open.lastIndex = i;
    const match = open.exec(content);
    if (!match || stack.length >= 64) throw invalid();
    const name = match[1].toLowerCase();
    // These HTML start tags implicitly close the surrounding element in browsers.
    if ((stack.includes("p") && /^(article|aside|blockquote|div|dl|figure|footer|h[1-6]|header|hr|main|nav|ol|p|pre|section|table|ul)$/.test(name))
      || ((name === "button" || name === "a") && stack.includes(name))) throw invalid();
    if (!nativeTags.has(name)) {
      if (stack.length) throw invalid();
      componentName(name);
    }
    i = open.lastIndex;
    for (;;) {
      attr.lastIndex = i;
      const field = attr.exec(content);
      if (!field) break;
      if (!tag) {
        const key = field[1].toLowerCase();
        if (attributes.has(key)) throw invalid();
        attributes.set(key,decodeContent(field[2] ?? field[3] ?? field[4] ?? ""));
      }
      i = attr.lastIndex;
    }
    end.lastIndex = i;
    const ending = end.exec(content);
    if (!ending || (ending[1] && !voidTags.has(name))) throw invalid();
    i = end.lastIndex;
    if (!tag) { tag = name; start = i; }
    if (!voidTags.has(name)) stack.push(name);
    else if (name === "br") text += "\n";
  }
  if (!tag || stack.length) throw invalid();
  if (tag.includes("-") && attributes.has("data-state")) JSON.parse(attributes.get("data-state"));
  return { content, tag, attributes, start, text:decodeContent(text) };
}

/** @param {string} content */
export function contentText(content) {
  return parseContent(content).text;
}

/** @param {string} tag @param {any} state @param {string} [fallback] */
export function componentContent(tag, state, fallback = "") {
  return withComponentState("<" + componentName(tag) + ">" + escapeContent(fallback) + "</" + tag + ">",state);
}

/** @param {string} content @param {any} state */
export function withComponentState(content, state) {
  const parsed = parseContent(content);
  const tag = componentName(parsed.tag);
  const json = JSON.stringify(state);
  if (json === undefined) throw new TypeError("Expected JSON state");
  parsed.attributes.set("data-state",json);
  const attrs = [...parsed.attributes].map(([key,value]) => " " + key + '="' + escapeContent(value) + '"').join("");
  return "<" + tag + attrs + ">" + parsed.content.slice(parsed.start);
}

/** @param {string} content */
export function componentState(content) {
  return JSON.parse(parseContent(content).attributes.get("data-state") ?? "null");
}

/** Convert legacy records once at the input boundary. @param {any} raw */
export function migrateContent(raw) {
  if (raw.content !== undefined) return parseContent(raw.content).content;
  if (raw.widget) {
    const tag = raw.widget.includes("-") ? raw.widget : "ed-" + raw.widget;
    return componentContent(tag,raw.data ?? null,raw.text || "");
  }
  if (raw.html) return parseContent("<div>" + raw.html + "</div>").content;
  if (raw.text?.trim()) return paragraph(raw.text.trim());
  if (raw.topic || raw.topicId) return '<button type="button"></button>';
  if (raw.attachments?.length || raw.audioSegments?.length || raw.richObject) return "<div></div>";
  throw new TypeError("Missing message content");
}
