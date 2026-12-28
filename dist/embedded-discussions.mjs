// src/attachments.mjs
/** Serialized attachment records survive export and restore without live File objects. */
class Attachment {
  constructor({name, url, type = "application/octet-stream", size = null}) {
    if (typeof name !== "string" || !name.trim()) throw new TypeError("Attachment needs a filename");
    if (typeof type !== "string" || (size !== null && (!Number.isSafeInteger(size) || size < 0))) {
      throw new TypeError("Invalid attachment metadata");
    }
    if (typeof url !== "string" || !/^(?:https?:\/\/|\/(?![\/\\])|blob:|data:[\w.+/-]+;base64,)/i.test(url)) {
      throw new TypeError("Invalid attachment URL");
    }
    this.name = name.trim();
    this.url = url;
    this.type = type.toLowerCase();
    this.size = size;
    Object.freeze(this);
  }
}

/** Local default for pasted files and generated screenshots. Hosts may supply hosted URLs instead. */
function attachmentFromFile(file, name = file.name || "attachment") {
  const type = file.type?.split(";")[0] || "application/octet-stream";
  if (typeof FileReader !== "undefined") {
    return new Promise((resolve,reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        try { resolve(new Attachment({name,type,size:file.size,url:reader.result})); }
        catch (error) { reject(error); }
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file.slice(0,file.size,type));
    });
  }
  return file.arrayBuffer().then(buffer => {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let i=0;i<bytes.length;i+=32768) binary += String.fromCharCode(...bytes.subarray(i,i+32768));
    return new Attachment({name,type,size:file.size,url:"data:"+type+";base64,"+btoa(binary)});
  });
}

function isPhoto(file) {
  return /^image\/(png|jpe?g|webp|gif|avif|bmp)$/i.test(file.type);
}

function renderAttachment(doc, file) {
  const card = doc.createElement("div");
  card.className = "ed-file";
  const link = doc.createElement("a");
  link.href = file.url;
  link.download = file.name;
  link.rel = "noopener noreferrer";
  link.textContent = "↓ " + file.name + (file.size == null ? "" : " · " + (file.size < 1024 ? file.size + " B" : Math.ceil(file.size/1024) + " KB"));
  if (isPhoto(file)) {
    const preview = doc.createElement("button");
    preview.type = "button";
    preview.setAttribute("aria-label","Preview " + file.name);
    const image = doc.createElement("img");
    image.src = file.url;
    image.alt = file.name;
    image.loading = "lazy";
    preview.append(image);
    preview.onclick = () => {
      const dialog = doc.createElement("dialog");
      dialog.className = "ed-photo-dialog";
      dialog.setAttribute("aria-label",file.name);
      const close = doc.createElement("button");
      close.type = "button";
      close.textContent = "Close";
      close.onclick = () => dialog.close();
      dialog.onclick = e => { if (e.target === dialog) dialog.close(); };
      dialog.onclose = () => dialog.remove();
      dialog.append(close,image.cloneNode(),link.cloneNode(true));
      card.append(dialog);
      dialog.showModal();
    };
    card.append(preview);
  }
  card.append(link);
  return card;
}

/** A draft remains associated with its topic while reads finish, even if the panel is unmounted. */
function stageFiles(files, draft, topicId, api, onError) {
  for (const file of files) {
    const item = { name:file.name || "attachment" };
    draft.items.push(item);
    attachmentFromFile(file).then(attachment => {
      if (!draft.items.includes(item)) return;
      item.attachment = attachment;
      draft.redraw?.();
      api.emit("onAttachmentAdd",{topicId,attachment});
    }).catch(error => {
      if (!draft.items.includes(item)) return;
      draft.items.splice(draft.items.indexOf(item),1);
      draft.error = "Could not read " + item.name;
      draft.redraw?.();
      onError(error);
    });
  }
  draft.redraw?.();
}

// src/content.mjs
// Shared by the headless model and the DOM adapter. Require explicit end tags
// so the same input has one root even outside a browser.
const nativeTags = new Set(("a abbr article aside b bdi bdo blockquote br button caption cite code col colgroup " +
  "data dd del details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li " +
  "main mark meter nav ol p picture pre progress q s samp section small span strong sub summary sup table tbody " +
  "td tfoot th thead time tr u ul var wbr").split(" "));
const voidTags = new Set(["br","hr","img","col","wbr"]);

/** @param {string} name */
function componentName(name) {
  if (!/^[a-z][a-z0-9._]*-[a-z0-9._-]+$/.test(name) ||
    /^(annotation-xml|color-profile|font-face(?:-src|-uri|-format|-name)?|missing-glyph)$/.test(name)) {
    throw new TypeError("Expected a custom element name");
  }
  return name;
}

/** @param {string} value */
function escapeContent(value) {
  return String(value).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
    .replaceAll('"',"&quot;").replaceAll("'","&#39;");
}

/** @param {string} value */
function paragraph(value) {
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
function parseContent(input) {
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
function contentText(content) {
  return parseContent(content).text;
}

/** @param {string} tag @param {any} state @param {string} [fallback] */
function componentContent(tag, state, fallback = "") {
  return withComponentState("<" + componentName(tag) + ">" + escapeContent(fallback) + "</" + tag + ">",state);
}

/** @param {string} content @param {any} state */
function withComponentState(content, state) {
  const parsed = parseContent(content);
  const tag = componentName(parsed.tag);
  const json = JSON.stringify(state);
  if (json === undefined) throw new TypeError("Expected JSON state");
  parsed.attributes.set("data-state",json);
  const attrs = [...parsed.attributes].map(([key,value]) => " " + key + '="' + escapeContent(value) + '"').join("");
  return "<" + tag + attrs + ">" + parsed.content.slice(parsed.start);
}

/** @param {string} content */
function componentState(content) {
  return JSON.parse(parseContent(content).attributes.get("data-state") ?? "null");
}

/** Convert legacy records once at the input boundary. @param {any} raw */
function migrateContent(raw) {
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

// src/targets.mjs
/** @param {any[]} targets @param {number} [limit] */
function uniqueTargets(targets, limit = 10) {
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
function createEntityTargetProvider(source) {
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
function trackReferences(state,next) {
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
function referenceContent(state,draft) {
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

// src/model.mjs
function required(value, field) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError("Expected " + field);
  return value.trim();
}

function timestamp(date) {
  if (typeof date !== "string" || !Number.isFinite(Date.parse(date))) throw new TypeError("Invalid date");
  return new Date(date).toISOString();
}

function authorOf(user) {
  return Object.freeze({ id: required(user?.id, "author.id"), name: required(user.name, "author.name") });
}

/** Every message owns exactly one serialized HTML element. */
class Message {
  constructor(raw) {
    this.id = required(raw.id, "message ID");
    this.author = authorOf(raw.author);
    this.createdAt = timestamp(raw.createdAt);
    this.updateHistory = Object.freeze((raw.updateHistory ?? []).map(timestamp));
    this.attachments = Object.freeze((raw.attachments ?? []).map(file =>
      file instanceof Attachment ? file : new Attachment(file)));
    this.content = parseContent(raw.content === undefined && this.attachments.length ? "<p></p>" : raw.content).content;
    this.reactions = Object.freeze((raw.reactions ?? []).map(r => Object.freeze({
      emoji: required(r.emoji, "emoji"),
      userIds: Object.freeze([...new Set(r.userIds.map(id => required(id, "user ID")))])
    })));
    this.type = "Message";
    if (new.target === Message) Object.freeze(this);
  }
}

/** Previews resolve the first message at read time, never copy the conversation. */
class TopicMessage extends Message {
  constructor(raw) {
    super({ ...raw, content: '<button type="button"></button>' });
    this.type = "TopicMessage";
    this.topicId = required(raw.topicId, "child topic ID");
    Object.freeze(this);
  }
}

class Topic {
  constructor({ id, title, parentId = null, messageIds = [], resolved = false }) {
    this.id = required(id, "topic ID");
    this.parentId = parentId === null ? null : required(parentId, "parent ID");
    if (title != null && typeof title !== "string") throw new TypeError("Invalid topic title");
    this.title = title?.trim() || null;
    this.anonymous = this.title === null;
    this.messageIds = Object.freeze([...messageIds]);
    this.resolved = Boolean(resolved);
    Object.freeze(this);
  }
}

function orderedIds(messages) {
  return messages.slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(m => m.id);
}

/** Upper bound keeps equal timestamps in commit order. */
function insertMessage(topic, message, storage) {
  const ids = topic.messageIds.slice();
  let low = 0, high = ids.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (storage.getMessage(ids[mid]).createdAt <= message.createdAt) low = mid + 1;
    else high = mid;
  }
  ids.splice(low, 0, message.id);
  return new Topic({ ...topic, messageIds: ids });
}

// src/review.mjs
/**
 * Optional review tools. The host owns recording permissions, transcription and file URLs.
 * The adapter returns JSON data so a saved topic never depends on a live MediaStream.
 */
function reviewTools({ audio, attachment } = {}) {
  return api => {
    let recording = null;
    const cleanup = [];
    function command(name, fn) { cleanup.push(api.registerCommand(name, fn, {menu:false})); }
    command("selectAnchor", (app, anchor, messageId) => app.emit("onAnchorSelect", { anchor, messageId }));
    command("selectSegment", (app, messageId, segmentId) => {
      const segment = componentState(app.message(messageId).content).segments.find(s => s.id === segmentId);
      if (!segment) throw new RangeError("Unknown segment");
      app.emit("onSegmentClick", { messageId, segment });
    });
    command("renameSpeaker", (app, messageId, speakerId, name) => {
      const data = componentState(app.message(messageId).content);
      const nextName = required(name, "speaker name");
      if (!data.segments.some(s => s.speakerId === speakerId)) throw new RangeError("Unknown speaker");
      const segments = data.segments.map(s => s.speakerId === speakerId ? { ...s, speakerName: nextName } : s);
      app.edit(messageId, { content:withComponentState(app.message(messageId).content, { ...data, segments }) });
      app.emit("onSpeakerRename", { messageId, speakerId, nextName });
    });
    if (attachment) command("attach", async (app, file) => {
      const topicId = app.topic().id;
      const result = await attachment(file);
      const message = app.send(result, topicId);
      app.emit("onAttachmentAdd", { topicId, message });
      return message;
    });
    if (audio) {
      for (const method of ["start","stop","cancel"]) {
        if (typeof audio[method] !== "function") throw new TypeError("Missing audio." + method);
      }
      command("startRecording", async app => {
        if (recording) throw new Error("Already recording");
        const session = { topicId: app.topic().id, ready: false };
        recording = session;
        try {
          await audio.start();
          if (recording !== session) return;
          session.ready = true;
          app.emit("onRecordingStart", { topicId: session.topicId });
        } catch (error) { recording = null; throw error; }
      });
      command("stopRecording", async app => {
        const session = recording;
        if (!session?.ready) throw new Error("No active recording");
        session.ready = false;
        const { topicId } = session;
        try {
          const data = await audio.stop();
          if (recording !== session) return;
          app.emit("onRecordingStop", { topicId, durationMs: data.durationMs });
          const message = app.send({ content:componentContent("ed-voice",data,"Voice note") }, topicId);
          if (data.segments) app.emit("onDiarizationComplete", { topicId, message, segments: componentState(message.content).segments });
          return message;
        } finally { recording = null; }
      });
    }
    if (!api.renderer("ed-voice")) cleanup.push(api.registerComponent("ed-voice", {
      label:"Voice note",
      NewView({ root, document, updateData }) {
        const file = document.createElement("input");
        file.type = "file";
        file.accept = "audio/*";
        file.setAttribute("aria-label","Choose audio");
        const reader = new document.defaultView.FileReader();
        file.onchange = () => {
          reader.abort();
          updateData(null);
          const clip = file.files[0];
          if (!clip?.type.startsWith("audio/")) return;
          reader.onload = () => updateData({url:reader.result},clip.name);
          reader.readAsDataURL(clip);
        };
        root.append(file);
        return () => reader.abort();
      },
      LiveView({ root, document, data, message }) {
        if (typeof data?.url === "string" && /^(https:\/\/|blob:|data:audio\/)/i.test(data.url)) {
          const player = document.createElement("audio");
          player.controls = true;
          player.preload = "none";
          player.style.maxWidth = "100%";
          player.src = data.url;
          root.append(player);
        }
        if (Array.isArray(data?.segments)) {
          for (const segment of data.segments) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.textContent = segment.speakerName + " · " + segment.text;
            btn.onclick = () => api.run("selectSegment",message.id,segment.id);
            root.append(btn);
          }
        }
        if (!root.childNodes.length) root.textContent = contentText(message.content);
      }
    }));
    return () => {
      if (recording) { recording = null; audio.cancel(); }
      for (const off of cleanup) off();
    };
  };
}

// src/storage.mjs
/** The synchronous storage port uses one commit for all rows changed by a command. */
class InMemoryStorageAdapter {
  #topics = new Map();
  #messages = new Map();
  #revision = 0;
  #rootId;

  /** Supply a single seed topic with messages or a snapshot from exportData(). */
  constructor(seed = {}) {
    const { id = "root", title = null, messages = [], topics, rootId = id } = seed;
    const rows = messages.map(m => m.type === "TopicMessage" ? new TopicMessage(m) : new Message(m.content === undefined && !m.attachments?.length ? { ...m, content:migrateContent(m) } : m));
    const groups = topics ?? [{ id, title, messageIds: orderedIds(rows) }];
    for (const row of rows) {
      if (this.#messages.has(row.id)) throw new RangeError("Duplicate message ID");
      this.#messages.set(row.id, row);
    }
    for (const group of groups) {
      const topic = new Topic(group);
      if (this.#topics.has(topic.id)) throw new RangeError("Duplicate topic ID");
      this.#topics.set(topic.id, topic);
    }
    this.#rootId = rootId;
    this.#validate();
  }

  #validate() {
    const seen = new Set(), used = new Set();
    if (this.getTopic(this.rootId)?.parentId !== null) throw new RangeError("Invalid default root");
    const queue = this.rootIds.map(id => [id, null]);
    while (queue.length) {
      const [id, parent] = queue.pop();
      const topic = this.getTopic(id);
      if (!topic || seen.has(id) || topic.parentId !== parent) throw new RangeError("Invalid topic hierarchy");
      seen.add(id);
      let last = "";
      for (const key of topic.messageIds) {
        const row = this.getMessage(key);
        if (!row || used.has(key) || row.createdAt < last) throw new RangeError("Invalid timeline");
        last = row.createdAt;
        used.add(key);
        if (row.topicId) queue.push([row.topicId, id]);
      }
    }
    if (seen.size !== this.#topics.size || used.size !== this.#messages.size) throw new RangeError("Detached records");
  }

  get revision() { return this.#revision; }
  get rootId() { return this.#rootId; }
  get rootIds() {
    return Object.freeze([...this.#topics.values()].filter(t => !t.parentId).map(t => t.id));
  }
  getTopic(id) { return this.#topics.get(id); }
  getMessage(id) { return this.#messages.get(id); }
  exportData() {
    return { rootId: this.rootId, topics: [...this.#topics.values()], messages: [...this.#messages.values()] };
  }

  /** Internal port for trusted commands. Reject stale writes before mutating either index. */
  commit({ revision, topics = [], messages = [], remove = [] }) {
    if (revision !== this.revision) throw new Error("Stale revision");
    if (topics.some(t => !(t instanceof Topic)) || messages.some(m => !(m instanceof Message))) {
      throw new TypeError("Invalid records");
    }
    for (const id of remove) this.#messages.delete(id);
    for (const row of messages) this.#messages.set(row.id, row);
    for (const topic of topics) this.#topics.set(topic.id, topic);
    this.#revision++;
  }
}

// src/artifacts.mjs
/** The host owns resource discovery. Extensions own supported types and presentation. */
function defineArtifactType(type, options) {
  if (typeof type !== "string" || !type.trim() || type !== type.trim() || !options || typeof options !== "object") {
    throw new TypeError("Expected an artifact type and presentation");
  }
  for (const key of ["label","icon","color","background"]) {
    if (options[key] != null && typeof options[key] !== "string") throw new TypeError("Invalid artifact " + key);
  }
  return Object.freeze({type, label:options.label || type, icon:options.icon, color:options.color, background:options.background});
}

function artifactURL(value) {
  if (typeof value !== "string" || !/^(https?:\/\/|\/(?![\/\\]))/i.test(value) || /[\x00-\x1f]/.test(value)) return false;
  try { return Boolean(new URL(value,"https://example.invalid").host); }
  catch { return false; }
}

/** @param {any[]} rows @param {Map<string,any>} types */
function supportedArtifacts(rows,types,limit = 10) {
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
function createArtifactProvider(rows) {
  return Object.freeze({
    search(query,{types,limit = 10}) {
      const needle = query.trim().toLowerCase();
      return rows.filter(row => types.includes(row.type) &&
        [row.type,row.title,row.url].some(value => String(value).toLowerCase().includes(needle))).slice(0,limit);
    }
  });
}

/** Apply trusted display preferences to both suggestions and posted links. */
function decorateArtifact(element,style) {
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

// src/composer.mjs
/** @param {string} tag @param {any} definition */
function defineWidget(tag, definition) {
  componentName(tag);
  if (typeof definition?.NewView !== "function" || typeof definition?.LiveView !== "function") {
    throw new TypeError(tag + " requires both NewView and LiveView");
  }
  return Object.freeze({ ...definition, tag, label: definition.label || tag });
}

/** Two usable defaults, even with no host extensions. */
const defaultWidgets = Object.freeze({
  "ed-checklist": {
    label: "Checklist",
    NewView({ document, root, draft, data, updateData }) {
      const input = document.createElement("textarea");
      input.placeholder = "One task per line";
      input.setAttribute("aria-label", "Checklist items");
      input.value = data ? Object.keys(data).join("\n") : draft;
      input.oninput = () => {
        const tasks = input.value.split("\n").map(s => s.trim()).filter(Boolean);
        updateData(tasks.length ? Object.fromEntries(tasks.map(t => [t, data?.[t] === true])) : null, tasks.join(" · "));
      };
      root.append(input);
      input.oninput();
    },
    LiveView({ document, root, data, updateData, emit }) {
      for (const [task, done] of Object.entries(data)) {
        const label = document.createElement("label"), box = document.createElement("input");
        label.style.display = "block";
        box.type = "checkbox";
        box.checked = done;
        box.onchange = () => {
          updateData({ ...data, [task]:box.checked });
          emit("checked",task);
        };
        label.append(box, " " + task);
        root.append(label);
      }
    }
  },
  "ed-code": {
    label: "Code snippet",
    NewView({ document, root, draft, data, updateData }) {
      const input = document.createElement("textarea");
      input.placeholder = "Paste or type code";
      input.setAttribute("aria-label", "Code snippet");
      input.value = data?.code ?? draft;
      input.oninput = () => updateData(input.value.trim() ? { code:input.value } : null, input.value);
      root.append(input);
      input.oninput();
    },
    LiveView({ document, data }) {
      const pre = document.createElement("pre");
      pre.textContent = data.code;
      pre.style.whiteSpace = "pre-wrap";
      return pre;
    }
  }
});

let menuSerial = 0;

/** The owning topic retains state across panel re-mounts. Only the final HTML crosses the send boundary.
 * @param {HTMLTextAreaElement} field @param {any} options
 */
function bindComposer(field, { state, widgets, commands, emit, changed, entityTargetProvider, artifactProvider, artifactTypes, topicId, onError = console.error }) {
  const doc = field.ownerDocument;
  const menu = doc.createElement("div"), editor = doc.createElement("div");
  menu.className = "dc-menu";
  menu.id = "discussion-menu-" + ++menuSerial;
  menu.setAttribute("role","listbox");
  editor.className = "dc-editor";
  menu.hidden = editor.hidden = true;
  field.before(menu, editor);
  field.setAttribute("aria-haspopup","listbox");
  field.setAttribute("aria-controls",menu.id);
  field.setAttribute("aria-expanded","false");
  let entries = [], current = 0, dispose, token, destroyed = false;

  let request;
  trackReferences(state,field.value);
  function close() {
    request?.abort();
    request = null;
    menu.hidden = true;
    menu.replaceChildren();
    field.setAttribute("aria-expanded","false");
    field.removeAttribute("aria-activedescendant");
    entries = [];
  }
  function select(index) {
    if (!entries.length) return;
    current = (index + entries.length) % entries.length;
    const buttons = menu.querySelectorAll("button");
    buttons.forEach((button,i) => button.setAttribute("aria-selected",String(i === current)));
    field.setAttribute("aria-activedescendant",buttons[current].id);
    buttons[current].scrollIntoView({ block:"nearest" });
  }
  function reset() {
    dispose?.();
    dispose = null;
    delete state.tag;
    delete state.content;
    editor.replaceChildren();
    editor.hidden = true;
    field.hidden = false;
    changed();
  }
  function cancel() {
    const tag = state.tag;
    reset();
    field.focus();
    emit("onWidgetCancel",{tag});
  }
  function edit(widget, focus) {
    state.tag = widget.tag;
    editor.hidden = false;
    field.hidden = true;
    const header = doc.createElement("div"), root = doc.createElement("div"), back = doc.createElement("button");
    header.className = "dc-widget-title";
    back.type = "button";
    back.textContent = "Cancel";
    back.onclick = cancel;
    header.append(widget.label, back);
    editor.replaceChildren(header,root);
    function setContent(value) {
      if (destroyed || state.tag !== widget.tag) return;
      if (value != null && parseContent(value).tag !== widget.tag) throw new TypeError("Expected " + widget.tag);
      state.content = value;
      changed();
    }
    const context = {
      document:doc, root, draft:field.value, content:state.content, cancel, setContent,
      data:state.content ? componentState(state.content) : null,
      updateData(data, fallback = widget.label) {
        setContent(data == null ? null : componentContent(widget.tag, data, fallback));
      }
    };
    try {
      const View = widget.NewView;
      if (View.prototype instanceof doc.defaultView.HTMLElement) {
        const name = widget.tag + "-new";
        const registry = doc.defaultView.customElements;
        if (!registry.get(name)) registry.define(name, View);
        if (registry.get(name) !== View) throw new TypeError("Conflicting NewView for " + widget.tag);
        const element = doc.createElement(name);
        element["discussion"] = { ...context, root:element };
        root.append(element);
      } else {
        const view = View(context);
        if (view?.el || view?.nodeType) root.append(view.el ?? view);
        dispose = typeof view === "function" ? view : () => view?.destroy?.();
      }
      changed();
      if (focus) {
        /** @type {HTMLElement} */ (root.querySelector("textarea,input,select,button,[tabindex]") ?? back).focus();
        emit("onWidgetSelect",{tag:widget.tag});
      }
    } catch (error) { reset(); onError(error); }
  }
  function choose(entry) {
    close();
    const { start,end } = token;
    const replacement = entry.artifact ? "[[" + entry.artifact.title + "]] "
      : entry.target ? "@" + entry.target.label + " " : "";
    field.setRangeText(replacement,start,end,"end");
    field.dispatchEvent(new doc.defaultView.Event("input",{bubbles:true}));
    close();
    if (entry.artifact) {
      (state.references ??= []).push({start, end:start+replacement.length-1, artifact:entry.artifact});
      emit("onArtifactSelect",{topicId, artifact:entry.artifact});
      field.focus();
    } else if (entry.target) {
      (state.references ??= []).push({start, end:start+replacement.length-1, target:entry.target});
      emit("onEntityTargetSelect",{topicId,target:entry.target});
      field.focus();
    } else if (entry.tag) edit(entry,true);
    else {
      try { Promise.resolve(entry.run(field.value)).catch(onError); }
      catch (error) { onError(error); }
    }
  }
  function show() {
    trackReferences(state,field.value);
    const end = field.selectionStart;
    const before = field.value.slice(0,end);
    const match = before.match(/(\[\[)([^\[\]\n]*)$/) ?? before.match(/(?:^|\s)([/>@])([\p{L}\p{N}_.-]*)$/u);
    if (!match || field.hidden || field.selectionEnd !== end) return close();
    const [,trigger,query] = match;
    token = { start:end-query.length-trigger.length, end };
    if (trigger === "@" || trigger === "[[") {
      close();
      const artifact = trigger === "[[";
      if (artifact && !artifactProvider) return;
      const controller = new AbortController();
      request = controller;
      const { signal } = controller;
      const fail = error => { if (!signal.aborted) { close(); onError(error); } };
      const display = rows => {
        if (signal.aborted || destroyed || field.selectionStart !== end) return;
        entries = artifact
          ? supportedArtifacts(rows,artifactTypes()).map(artifact => ({artifact}))
          : uniqueTargets(rows).map(target => ({target}));
        draw(artifact ? "Artifacts" : "Mention a target",trigger);
      };
      try {
        const result = artifact
          ? artifactProvider.search(query,{topicId,limit:10,signal,types:[...artifactTypes().keys()]})
          : entityTargetProvider.search(query,{topicId,limit:10,signal});
        if (result?.then) Promise.resolve(result).then(display).catch(fail);
        else display(result);
      } catch (error) { fail(error); }
      return;
    }
    request?.abort();
    entries = (trigger === "/" ? commands() : widgets()).filter(item =>
      [item.label,item.tag,item.name].some(s => s?.toLowerCase().includes(query.toLowerCase())));
    draw(trigger === "/" ? "Commands" : "Widgets",trigger);
  }
  function draw(type,trigger) {
    if (!entries.length) return close();
    const opening = menu.hidden;
    const title = doc.createElement("strong");
    title.textContent = type;
    menu.replaceChildren(title);
    menu.setAttribute("aria-label",type);
    menu.hidden = false;
    field.setAttribute("aria-expanded","true");
    entries.forEach((entry,i) => {
      const button = doc.createElement("button");
      button.id = menu.id + "-" + i;
      button.type = "button";
      button.tabIndex = -1;
      button.setAttribute("role","option");
      if (entry.artifact) {
        const style = artifactTypes().get(entry.artifact.type);
        const title = doc.createElement("span"), detail = doc.createElement("small");
        title.textContent = entry.artifact.title;
        detail.textContent = style.label;
        decorateArtifact(title,style);
        button.append(title,detail);
      } else if (entry.target) {
        const {label,type,id} = entry.target;
        const detail = doc.createElement("small");
        detail.textContent = type + " · " + id;
        button.append("@" + label,detail);
      } else button.textContent = entry.tag ? entry.label : "/" + entry.name + "   " + entry.label;
      button.onmousedown = e => e.preventDefault();
      button.onclick = () => choose(entry);
      menu.append(button);
    });
    select(0);
    if (opening) emit("onMenuOpen",{type,trigger});
  }
  function keydown(event) {
    if (event.isComposing) return;
    if (menu.hidden && request && event.key === "Escape") close();
    else if (menu.hidden) return;
    else if (event.key === "ArrowDown") select(current+1);
    else if (event.key === "ArrowUp") select(current-1);
    else if (event.key === "Enter" || event.key === "Tab") choose(entries[current]);
    else if (event.key === "Escape") close();
    else { if (["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) close(); return; }
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  function escape(event) {
    if (event.key === "Escape") { event.stopPropagation(); cancel(); }
  }
  field.addEventListener("input",show);
  field.addEventListener("keydown",keydown,true);
  field.addEventListener("blur",close);
  field.addEventListener("click",close);
  editor.addEventListener("keydown",escape);
  if (state.tag) {
    const widget = widgets().find(w => w.tag === state.tag);
    if (widget) edit(widget,false);
    else reset();
  }
  return {
    reset,
    content: () => state.content ?? referenceContent(state,field.value),
    sent() {
      close();
      state.previous = "";
      state.references = [];
      reset();
    },
    refresh() {
      if (state.tag && !widgets().some(w => w.tag === state.tag)) reset();
      if (!menu.hidden) show();
    },
    destroy() {
      destroyed = true;
      close();
      dispose?.();
      field.removeEventListener("input",show);
      field.removeEventListener("keydown",keydown,true);
      field.removeEventListener("blur",close);
      field.removeEventListener("click",close);
      editor.removeEventListener("keydown",escape);
      menu.remove();
      editor.remove();
    }
  };
}

// src/topics.mjs
/**
 * Partition an already ordered timeline without using click order or re-sorting ties.
 * @template T
 * @param {readonly T[]} entries
 * @param {readonly string[]} ids
 * @param {(entry:T) => string} idOf
 * @returns {{moved:T[], remaining:T[], index:number}}
 */
function partitionTopic(entries, ids, idOf) {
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

// src/events.mjs
/** Instance-local synchronous delivery. Nested events wait for the current listeners. */
function createEvents(hooks, onEvent, onError) {
  const listeners = new Map(), queue = [];
  let serial = 0, dispatching = false;
  const invoke = (fn, ...args) => {
    try { fn(...args); } catch (error) { onError(error); }
  };
  function on(name, fn) {
    if (typeof fn !== "function") throw new TypeError("Expected listener");
    if (!listeners.has(name)) listeners.set(name, new Set());
    const set = listeners.get(name);
    set.add(fn);
    return () => set.delete(fn);
  }
  function emit(type, detail, state) {
    queue.push(Object.freeze({ type, detail, state, sequence: ++serial }));
    if (dispatching) return;
    dispatching = true;
    try {
      while (queue.length) {
        const event = queue.shift();
        for (const name of new Set([event.type, "onChange", "*"])) {
          for (const fn of [...(listeners.get(name) ?? [])]) invoke(fn, event);
        }
        if (Object.hasOwn(hooks, event.type)) invoke(hooks[event.type], event.detail);
        if (hooks.onChange && event.type !== "onChange") invoke(hooks.onChange, event);
        if (onEvent) invoke(onEvent, event.type, event.detail);
      }
    } finally { dispatching = false; }
  }
  return { on, emit, clear() { listeners.clear(); queue.length = 0; } };
}

// src/discussions.mjs
/** Headless application. The storage port is synchronous so each command commits once. */
function createController({ storage, rootTopicId = storage?.rootId, clock, ids, currentUser, hooks = {}, onEvent, onError = console.error }) {
  for (const method of ["getTopic", "getMessage", "commit"]) {
    if (typeof storage?.[method] !== "function") throw new TypeError("Missing storage." + method);
  }
  if (typeof clock !== "function" || typeof ids !== "function") throw new TypeError("Expected clock and ids functions");
  const user = authorOf(currentUser);
  const bus = createEvents(hooks, onEvent, onError);
  const components = new Map(), artifacts = new Map(), commands = new Map(), disposers = [];
  for (const [tag, definition] of Object.entries(defaultWidgets)) components.set(tag,defineWidget(tag,definition));
  const hiddenCommands = new Set();
  let path = [rootTopicId], selected = new Set(), destroyed = false, disposing = false;
  if (!Number.isInteger(storage.revision)) throw new TypeError("Missing storage.revision");
  const active = () => {
    if (destroyed) throw new Error("Discussions destroyed");
  };
  function topic(id = path.at(-1)) {
    active();
    const result = storage.getTopic(id);
    if (!result) throw new RangeError("Unknown topic");
    return result;
  }
  topic();
  function message(id) {
    active();
    const result = storage.getMessage(id);
    if (!result) throw new RangeError("Unknown message");
    return result;
  }
  function unique(id) {
    const key = required(id, "ID");
    if (storage.getTopic(key) || storage.getMessage(key)) throw new RangeError("Duplicate ID");
    return key;
  }
  function state() {
    return Object.freeze({ path: Object.freeze([...path]), selected: Object.freeze([...selected]),
      rootTopicId: path[0], topicId: path.at(-1), revision: storage.revision });
  }
  function emit(name, detail = {}) {
    active();
    bus.emit(name, Object.freeze({ topicId: path.at(-1), ...detail }), state());
  }
  function commit(change) {
    storage.commit({ ...change, revision: storage.revision });
  }
  function navigationEvent(opening, previousId) {
    const current = topic();
    const id = opening ? current.id : previousId;
    const parent = opening ? current.parentId && topic(current.parentId) : current;
    const messageId = parent ? parent.messageIds.find(key => message(key).topicId === id) : null;
    const detail = { topicId: current.id, previousId, messageId };
    emit(opening ? "onTopicOpen" : "onTopicClose", detail);
    emit(opening ? "onThreadOpen" : "onThreadClose", detail);
  }
  // The view path starts at the chosen entry point. Stored ancestry is independent.
  function changePath(next, explicitRoot = false) {
    const previousRootId = path[0], previousId = path.at(-1);
    path = next;
    selected.clear();
    if (previousRootId !== path[0] || explicitRoot) {
      emit("onRootTopicChange", { rootTopicId:path[0], previousRootId, previousId });
    }
  }
  function setRootTopic(id) {
    const next = topic(required(id,"root topic ID"));
    if (path.length !== 1 || path[0] !== next.id) changePath([next.id], true);
  }
  function navigate(id) {
    const old = topic();
    if (id === old.id) return;
    if (id === old.parentId && id !== null) {
      topic(id);
      changePath(path.length > 1 ? path.slice(0,-1) : [id]);
      navigationEvent(false, old.id);
      return;
    }
    const opening = !path.includes(id);
    const next = [];
    for (let item = topic(id); item; item = item.parentId ? topic(item.parentId) : null) {
      next.push(item.id);
      if (item.id === path[0]) break;
    }
    changePath(next.reverse());
    navigationEvent(opening, old.id);
  }
  function send(input, topicId = path.at(-1)) {
    const parent = topic(topicId);
    const raw = typeof input === "string" ? { content: paragraph(required(input, "message")) } : input;
    const row = new Message({ ...raw, author: raw.author ?? user, createdAt: raw.createdAt ?? clock(),
      id: unique(raw.id ?? ids("message")) });
    const topics = [insertMessage(parent, row, storage)], messages = [row];
    let broadcastMessage = null;
    if (raw.alsoSendToChannel && parent.parentId) {
      broadcastMessage = new Message({ ...row, id: unique(ids("broadcast")) });
      if (row.id === broadcastMessage.id) throw new RangeError("Duplicate ID");
      topics.push(insertMessage(topic(parent.parentId),broadcastMessage,storage));
      messages.push(broadcastMessage);
    }
    commit({ topics, messages });
    emit("onMessageCreate", { topicId, message: row });
    if (parent.parentId) emit("onReplyCreate", { topicId, parentId: parent.parentId, reply: row, broadcastMessage });
    if (broadcastMessage) emit("onBroadcastCreate", { topicId:parent.parentId, parentId:topicId, message:broadcastMessage });
    return row;
  }
  function select(id, checked = !selected.has(id)) {
    if (!topic().messageIds.includes(id)) throw new RangeError("Select within the active topic");
    if (checked) selected.add(id);
    else selected.delete(id);
    emit("onSelectionChange", { messageIds: Object.freeze([...selected]) });
  }
  function clearSelection() {
    active();
    selected.clear();
    emit("onSelectionChange", { messageIds: Object.freeze([]) });
  }

  /** Partition only the current topic. Pointer moves reparent the linked topic in the same commit. */
  function createTopic(title = null, messageIds = [...selected]) {
    if (Array.isArray(title)) { messageIds = title; title = null; }
    const parent = topic();
    const { moved, remaining, index } = partitionTopic(parent.messageIds, messageIds, id => id);
    const child = new Topic({ id: unique(ids("topic")), parentId: parent.id, title, messageIds: moved });
    const pointer = new TopicMessage({ id: unique(ids("pointer")), topicId: child.id, author: user,
      createdAt: message(moved[0]).createdAt });
    if (pointer.id === child.id) throw new RangeError("Duplicate ID");
    remaining.splice(index, 0, pointer.id);
    const topics = [new Topic({ ...parent, messageIds: remaining }), child];
    for (const key of moved) {
      const link = message(key);
      if (link.topicId) topics.push(new Topic({ ...topic(link.topicId), parentId: child.id }));
    }
    commit({ topics, messages: [pointer] });
    selected.clear();
    path = [...path, child.id];
    emit("onTopicCreate", { parentId: parent.id, pointer, topic: child, messageIds: child.messageIds });
    navigationEvent(true, parent.id);
    return child;
  }
  function edit(id, patch) {
    const row = message(id);
    if (row.topicId) throw new TypeError("Use renameTopic for a topic");
    const content = typeof patch === "string" ? paragraph(required(patch,"message")) : patch.content;
    const next = new Message({ ...row, content,
      updateHistory: [...row.updateHistory, clock()] });
    commit({ messages: [next] });
    emit("onMessageEdit", { messageId: id, message: next });
    return next;
  }
  function remove(id) {
    const parent = topic();
    if (!parent.messageIds.includes(id) || message(id).topicId) throw new RangeError("Expected a message in this topic");
    commit({ topics: [new Topic({ ...parent, messageIds: parent.messageIds.filter(key => key !== id) })], remove: [id] });
    selected.delete(id);
    emit("onMessageDelete", { messageId: id });
  }
  function react(id, emoji = "👍") {
    const row = message(id);
    const reactions = row.reactions.filter(r => r.emoji !== emoji);
    const users = new Set(row.reactions.find(r => r.emoji === emoji)?.userIds);
    if (!users.delete(user.id)) users.add(user.id);
    if (users.size) reactions.push({ emoji, userIds: [...users] });
    const RecordType = row.topicId ? TopicMessage : Message;
    commit({ messages: [new RecordType({ ...row, reactions })] });
    emit("onReactionToggle", { messageId: id, emoji, userId: user.id });
  }
  function changeTopic(patch, event) {
    const next = new Topic({ ...topic(), ...patch });
    commit({ topics: [next] });
    emit(event, { topic: next });
    if (event === "onTopicResolve") emit("onThreadResolve", { topic: next });
  }
  function register(map, name, fn) {
    active();
    required(name, "extension name");
    if ((map === commands && typeof fn !== "function") || map.has(name)) throw new TypeError("Invalid or duplicate extension " + name);
    map.set(name, fn);
    emit("onExtensionChange", { name });
    return () => {
      if (map.get(name) === fn && map.delete(name)) emit("onExtensionChange", { name });
    };
  }
  const api = {
    storage, currentUser: user, topic, message, getState: state, send, select, clearSelection,
    createTopic, setRootTopic, openTopic: navigate, back() { if (topic().parentId) navigate(topic().parentId); },
    edit, remove, react, renameTopic: title => changeTopic({ title }, "onTopicRename"),
    toggleResolved: () => changeTopic({ resolved: !topic().resolved }, "onTopicResolve"),
    on(name, listener) { active(); return bus.on(name, listener); },
    subscribe(listener) {
      active();
      listener(state());
      return bus.on("*", event => listener(event.state, event));
    },
    hasCommand: name => commands.has(name),
    emit, renderer: name => components.get(name)?.LiveView,
    artifactTypes: () => new Map(artifacts),
    registerArtifactType: (type,style) => register(artifacts,type,defineArtifactType(type,style)),
    widgets: () => [...components.values()],
    registerComponent: (tag, definition) => register(components, tag, defineWidget(tag,definition)),
    commandNames: () => [...commands.keys()].filter(name => !hiddenCommands.has(name)),
    registerCommand(name, fn, { menu = true } = {}) {
      if (!commands.has(name)) {
        if (menu) hiddenCommands.delete(name);
        else hiddenCommands.add(name);
      }
      return register(commands, name, fn);
    },
    run(name, ...args) {
      active();
      if (!commands.has(name)) throw new RangeError("Unknown command");
      const result = commands.get(name)(api, ...args);
      const complete = value => {
        if (!destroyed) emit("onCommand", { name });
        return value;
      };
      return result?.then ? Promise.resolve(result).then(complete) : complete(result);
    },
    use(install) {
      active();
      const dispose = install(api);
      if (typeof dispose === "function") disposers.push(dispose);
      return api;
    },
    destroy() {
      if (destroyed || disposing) return;
      disposing = true;
      for (const dispose of disposers.reverse()) {
        try { dispose(); } catch (error) { onError(error); }
      }
      emit("onDestroy");
      destroyed = true;
      disposers.length = 0;
      components.clear();
      commands.clear();
      artifacts.clear();
      bus.clear();
    }
  };
  return api;
}

// src/message_html.mjs
/** @param {any} message */
function messageMetadata(message) {
  const { id, author, createdAt, updateHistory, type } = message;
  return JSON.stringify({ id, author, date:createdAt, createdAt, updateHistory, type,
    topicId:message.topicId ?? message.topic?.id });
}

/** Rebuild native HTML in an inert document. Unknown components only display their fallback.
 * @param {Document} doc @param {string} content @param {any} [extension]
 * @returns {HTMLElement}
 */
function richContent(doc, content, extension) {
  const { tag } = parseContent(content);
  const template = doc.createElement("template");
  template.innerHTML = content.trim();
  const source = template.content.firstElementChild;
  if (template.content.childNodes.length !== 1 || source?.localName !== tag) {
    throw new TypeError("Browser parsing changed the content root");
  }
  const custom = tag.includes("-");
  const registry = doc.defaultView?.customElements;
  if (custom && extension?.prototype instanceof doc.defaultView.HTMLElement) {
    if (!registry.get(tag)) registry.define(tag,extension);
    if (registry.get(tag) !== extension) throw new TypeError("Component already defined for " + tag);
  } else if (custom && extension && registry?.get(tag)) {
    throw new TypeError("Use the registered constructor for " + tag);
  }
  function copy(node) {
    const name = node.localName;
    const isComponent = name === tag && custom && extension;
    const element = doc.createElement(name.includes("-") && !isComponent ? "span" : name);
    for (const { name:key, value } of node.attributes) {
      if (/^(on|style$|is$|srcdoc$|form|autofocus$|id$|name$|slot$|data-message$)/i.test(key)) continue;
      if (key === "href" || key === "src") {
        if (!(key === "href" && artifactURL(value)) && !/^(https?:\/\/|mailto:)/i.test(value)) continue;
      } else if (!isComponent && !/^(data-|aria-|title$|lang$|dir$|alt$|datetime$|value$|min$|max$|open$|colspan$|rowspan$)/.test(key)) continue;
      element.setAttribute(key,value);
    }
    if (name === "button") element.type = "button";
    for (const child of node.childNodes) {
      if (child.nodeType === 3) element.append(child.data);
      if (child.nodeType === 1) element.append(copy(child));
    }
    return element;
  }
  return copy(source);
}

/** @param {HTMLElement} host @param {any} message @param {any} extension @param {Record<string,any>} context */
function mountMessage(host, message, extension, context) {
  const doc = host.ownerDocument;
  const root = richContent(doc,message.content,extension);
  root.setAttribute("data-message",messageMetadata(message));
  function styleLink(link) {
    if (!artifactURL(link.getAttribute("href"))) return;
    const style = context.artifactTypes?.get(link.getAttribute("data-artifact-type"));
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    decorateArtifact(link,style);
  }
  if (message.content.includes("data-artifact-type")) {
    if (root.matches("a[data-artifact-type]")) styleLink(root);
    root.querySelectorAll("a[data-artifact-type]").forEach(styleLink);
  }
  const state = extension && root.getAttribute("data-state");
  const options = { ...context, document:doc, root, message, data:state ? JSON.parse(state) : null };
  let view;
  if (extension) {
    if (extension.prototype instanceof doc.defaultView.HTMLElement) {
      root["discussion"] = options;
    } else {
      root.replaceChildren();
      view = extension(options);
      if (view?.el || view?.nodeType) root.append(view.el ?? view);
    }
  }
  host.append(root);
  return typeof view === "function" ? view : () => view?.destroy?.();
}

// src/styles.mjs
const styles = `
.ed-root {
  --ed-blue: var(--discussion-accent,#2855cc);
  --ed-line: #e0e5ed;
  --ed-muted: #606d82;
  display:flex; height:100%; min-height:300px; background:#fff; color:#1b2639;
  font:14px/1.5 system-ui,sans-serif; container-type:inline-size; color-scheme:light;
}
.ed-root *, .ed-root *:before, .ed-root *:after { box-sizing:border-box }
.ed-root [hidden],.ed-root [disabled].ed-check { display:none!important }
.ed-root button, .ed-root input, .ed-root textarea { font:inherit; color:inherit; accent-color:var(--ed-blue) }
.ed-root button { border:0; display:inline-flex; align-items:center; justify-content:center; background:none; cursor:pointer; padding:6px; border-radius:7px; color:var(--ed-muted); min-width:32px; min-height:32px }
.ed-root button:hover,.ed-root button[aria-pressed=true] { background:#ebf0ff; color:var(--ed-blue) }
.ed-root :focus-visible { outline:2px solid var(--ed-blue); outline-offset:1px }
.ed-root button > svg { width:18px; height:18px; stroke:currentColor; fill:none; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round; flex:none }
.ed-panes,.ed-panel { display:flex; min-width:0; min-height:0; flex:1 }
.ed-panel { flex-direction:column; overflow:hidden }
.ed-panel + .ed-panel { border-left:1px solid var(--ed-line) }
.ed-hierarchy { display:flex; align-items:center; justify-content:space-between; padding:5px 12px; gap:8px; border-bottom:1px solid var(--ed-line); background:#f7f9fd; font-size:13px }
.ed-root .ed-hierarchy button { gap:6px; color:var(--ed-blue); min-width:0; white-space:nowrap }
.ed-hierarchy button:last-child { flex:none; font-weight:600 }
.ed-hierarchy span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.ed-header { padding:15px 18px; border-bottom:1px solid var(--ed-line); display:flex; gap:4px; align-items:center }
.ed-header h2 { margin:0; font-size:17px; letter-spacing:-.025em; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.ed-header .ed-count { margin:0 auto 0 5px }
.ed-count { display:inline-block; padding:1px 7px; background:#eef1f6; color:#506079; font-size:12px; border-radius:6px; font-weight:600 }
.ed-list { overflow:auto; flex:1; padding:8px 0; overscroll-behavior:contain; scrollbar-width:thin; scrollbar-color:#d6dde9 transparent }
.ed-row { position:relative; display:flex; gap:11px; padding:12px 22px; align-items:flex-start }
.ed-row:hover,.ed-row:focus-within { background:#f8faff }
.ed-row.ed-selected,.ed-row.ed-open { background:#edf3ff }
.ed-avatar { width:34px; height:34px; flex:none; display:grid; place-items:center; background:#dfe8ff; color:#264896; font-weight:700; font-size:12px; border-radius:50% }
.ed-avatar[data-tone="1"] { color:#006454; background:#d1f1e9 }
.ed-avatar[data-tone="2"] { color:#923e19; background:#ffe2ca }
.ed-avatar[data-tone="3"] { color:#7144a2; background:#eee0ff }
.ed-avatar[data-tone="4"] { color:#913456; background:#ffe0ed }
.ed-content { min-width:0; flex:1; overflow-wrap:anywhere }
.ed-meta,.ed-reactions,.ed-inline,.ed-composer { display:flex; align-items:center; gap:8px }
.ed-meta { flex-wrap:wrap; margin-bottom:2px }
.ed-meta time,.ed-meta small { font-size:11px; color:var(--ed-muted) }
.ed-body { white-space:pre-wrap; color:#354158 }
.ed-body :is(p,pre,ul,ol,blockquote) { margin:4px 0 }
.ed-body pre { white-space:pre-wrap }
.ed-body code { font-size:.94em; background:#eef1f8; padding:1px 4px; border-radius:4px }
.ed-body a { color:var(--ed-blue) }
.ed-root .ed-pointer { width:100%; margin-top:4px; background:#f2f6ff; color:var(--ed-blue); text-align:left; gap:12px; border:1px solid #dbe5ff; padding:11px 14px; border-radius:10px }
.ed-pointer span:first-of-type { flex:1; min-width:0 }
.ed-pointer small { display:block; font-size:13px; color:#53617a; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.ed-root .ed-pointer.ed-anonymous { color:#354158; background:#fff; font-weight:400 }
.ed-root .ed-pointer.ed-anonymous:hover { background:#f2f6ff }
.ed-original { white-space:pre-wrap; overflow-wrap:anywhere }
.ed-body a[data-artifact-type] { border-radius:5px; padding:1px 4px; text-underline-offset:3px; font-weight:500 }
.ed-body [data-entity-type] { border-radius:4px; padding:1px 3px; color:var(--ed-blue); background:#edf3ff }
.ed-root .dc-menu button small { margin-left:auto; padding-left:10px; opacity:.8; overflow-wrap:anywhere }
.ed-pointer .ed-count { background:#e0eaff; color:var(--ed-blue) }
.ed-reactions { margin-top:7px }
.ed-reactions button { border:1px solid var(--ed-line); font-size:12px; min-height:24px; padding:2px 8px; border-radius:30px }
.ed-actions { display:none; position:absolute; top:0; right:16px; background:white; box-shadow:0 1px 5px #1b36551a; border:1px solid var(--ed-line); border-radius:8px }
.ed-panel[data-current=true] .ed-row:is(:hover,:focus-within) .ed-actions { display:flex }
.ed-check { position:absolute; margin:0; top:21px; left:4px; width:15px; height:15px; opacity:0; cursor:pointer }
.ed-row:is(:hover,:focus-within) .ed-check, .ed-choosing .ed-check { opacity:1 }
.ed-inline { padding:8px; flex-wrap:wrap; font-size:13px }
.ed-selection { padding:10px 14px; background:#f2f6ff }
.ed-inline :is(input,textarea),.ed-search { padding:6px 10px; background:white; border:1px solid #bac7dd; border-radius:7px; flex:1; min-width:80px }
.ed-inline textarea { width:100%; flex-basis:100% }
.ed-search { flex:none; margin:10px 16px 0 }
.ed-files { display:flex; gap:6px; flex-wrap:wrap; max-height:110px; overflow:auto; padding:10px 15px 0 }
.ed-panel[data-current=false] .ed-files { display:none }
.ed-chip,.ed-file { display:flex; background:#f6f8fc; border:1px solid var(--ed-line); border-radius:9px; gap:6px; font-size:12px; max-width:100%; align-items:center }
.ed-chip { padding-left:8px }
.ed-chip span { overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.ed-chip img { width:30px; height:30px; object-fit:cover; border-radius:4px }
.ed-file { flex-direction:column; width:fit-content; margin-top:6px; overflow:hidden; gap:0 }
.ed-file a,.ed-photo-dialog a { display:block; color:var(--ed-blue); padding:7px 10px; overflow-wrap:anywhere; text-decoration:none }
.ed-file a:hover { text-decoration:underline }
.ed-root .ed-file > button { max-width:100%; padding:0; cursor:zoom-in }
.ed-file > button img { max-width:100%; width:auto; max-height:200px; object-fit:contain }
.ed-photo-dialog { max-width:94vw; max-height:92dvh; background:white; color:#19263c; border:none; border-radius:14px; padding:12px }
.ed-photo-dialog::backdrop { background:#0c172caa }
.ed-photo-dialog img { display:block; max-width:100%; height:auto }
.ed-root .ed-photo-dialog button { display:block; margin-left:auto; position:sticky; top:0; background:#f4f6fb; color:#19263c }
.ed-composer { position:relative; background:white; border:1px solid #cdd6e4; border-radius:12px; margin:12px 18px 18px; padding:10px; box-shadow:0 2px 5px #23386208 }
.ed-root .dc-menu { position:absolute; bottom:calc(100% + 6px); left:0; z-index:5; padding:6px; width:min(340px,100%); max-height:220px; overflow:auto; background:white; border:1px solid var(--ed-line); border-radius:12px; box-shadow:0 8px 24px #20355220 }
.ed-root .dc-menu strong { display:block; padding:4px 9px; color:var(--ed-muted); font-size:12px }
.ed-root .dc-menu button { width:100%; justify-content:flex-start; text-align:left; white-space:pre-wrap; padding:7px 9px }
.ed-root .dc-menu button[aria-selected=true] { color:var(--ed-blue); background:#ebf0ff }
.ed-root .dc-editor { flex:1; min-width:0; max-height:190px; overflow:auto }
.ed-root .dc-editor .dc-widget-title { display:flex; align-items:center; justify-content:space-between; color:var(--ed-blue); font-weight:600 }
.ed-root .dc-editor :is(textarea,input) { width:100%; border-radius:6px; min-height:64px; border:1px solid var(--ed-line); padding:6px }
.ed-root .dc-editor [aria-invalid=true] { border-color:#bc4040 }
.ed-root .dc-editor small { color:var(--ed-muted) }
.ed-composer:focus-within { border-color:var(--ed-blue) }
.ed-composer textarea { flex:1; min-width:0; padding:4px 6px; resize:none; border:0; outline:none; background:none; align-self:center; height:48px }
.ed-root .ed-primary { background:var(--ed-blue); color:white; padding:7px 11px; font-weight:600 }
.ed-root .ed-primary:hover { color:white; background:#153fac }
.ed-root .ed-primary:disabled { background:#e8edf5; color:#596b89; cursor:default }
.ed-root .ed-older { display:flex; margin:4px auto; color:var(--ed-blue); font-size:13px }
.ed-empty { text-align:center; color:var(--ed-muted) }
@container (max-width:679px) {
  .ed-panel[data-current=false] { display:none }
  .ed-header { padding:10px; gap:1px }
  .ed-header h2 { font-size:15px }
  .ed-row { padding-right:14px; gap:8px }
  .ed-composer { margin:8px 12px 12px }
}
@media (hover:none) {
  .ed-root button { min-width:42px; min-height:42px }
  .ed-root .ed-actions { display:flex; position:static; box-shadow:none; border:none; background:transparent; margin-left:42px }
  .ed-panel[data-current=false] .ed-actions { display:none }
  .ed-row { flex-wrap:wrap }
  .ed-content { flex-basis:75% }
  .ed-check { height:24px; width:20px; left:1px }
}
`;

// src/panel.mjs
const paths = {
  clip:"M18 12l-7 7a5 5 0 0 1-7-7l9-9a4 4 0 0 1 6 6l-9 9a2 2 0 0 1-3-3l8-8",
  back: "M14 5l-7 7 7 7", close:"M6 6l12 12M18 6L6 18", send:"M4 12L20 4l-5 16-4-6-7-2Zm7 2 9-10",
  topic:"M4 4h16v12H9l-5 4zM8 8h8m-8 4h5", edit:"M4 20l5-1L20 8l-4-4L5 15zM13 7l4 4",
  check:"M5 12l4 4L19 6", more:"M6 12h.2M12 12h.2M18 12h.2", next:"M9 5l7 7-7 7",
  search:"M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6",
  smile:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM9 10h.2m5.8 0h.2M8 14q4 5 8 0",
  select:"M9 4H4v16h16V9M9 10l3 3 8-9"
};

/** Render at most two topics. Panels own their DOM, drafts and extension cleanup. */
function mountPanel(host, api, { pageSize = 50, entityTargetProvider, artifactProvider, onError = console.error } = {}) {
  if (!Number.isInteger(pageSize) || pageSize < 1) throw new RangeError("Expected positive pageSize");
  const doc = host.ownerDocument;
  function el(tag, cls, text) {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function icon(name) {
    const svg = doc.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("viewBox","0 0 24 24");
    svg.setAttribute("aria-hidden","true");
    const path = doc.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", paths[name]);
    svg.append(path);
    return svg;
  }
  function button(label, action, glyph, cls = "") {
    const b = el("button", cls);
    b.type = "button";
    b.title = label;
    b.setAttribute("aria-label", label);
    if (glyph) b.append(icon(glyph));
    else b.textContent = label;
    b.onclick = action;
    return b;
  }
  const root = el("section","ed-root");
  root.setAttribute("aria-label", "Discussions");
  const panes = el("div","ed-panes");
  root.append(el("style", "", styles), panes);
  host.append(root);
  const fileDrafts = new Map();
  const mounted = new Map(), drafts = new Map(), positions = new Map(), widgetDrafts = new Map(), pendingWidgets = new Map();
  const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  function preview(first, full = false) {
    if (!first) return "No messages yet";
    while (first.topicId) {
      const child = api.topic(first.topicId);
      if (child.title) return child.title;
      if (!child.messageIds.length) return "No messages yet";
      first = api.message(child.messageIds[0]);
    }
    const text = contentText(first.content) || first.attachments[0]?.name || parseContent(first.content).tag;
    return full ? text : text.slice(0,140);
  }
  function firstLine(t, full = false) {
    return preview(t.messageIds.length ? api.message(t.messageIds[0]) : null, full);
  }

  function makeRow(row, panel) {
    const node = el("article", "ed-row");
    node.dataset.message = messageMetadata(row);
    node.dataset.id = row.id;
    const select = el("input","ed-check");
    select.type = "checkbox";
    select.setAttribute("aria-label", "Select message from " + row.author.name);
    select.onchange = () => api.select(row.id, select.checked);
    const avatar = el("span","ed-avatar",row.author.name.split(/\s+/).slice(0,2).map(v => v[0]).join("").toUpperCase());
    avatar.dataset.tone = String([...row.author.id].reduce((a,c) => a+c.codePointAt(0),0) % 5);
    const content = el("div","ed-content");
    const meta = el("div","ed-meta");
    const date = el("time","",time.format(new Date(row.createdAt)));
    date.dateTime = row.createdAt;
    date.title = new Date(row.createdAt).toLocaleString();
    meta.append(el("strong","",row.author.name),date);
    if (row.updateHistory.length) meta.append(el("small","", "edited"));
    content.append(meta);
    node.append(select,avatar,content);
    const body = el("div","ed-body");
    let dispose = () => {};
    if (row.topicId) {
      const child = api.topic(row.topicId);
      const excerpt = firstLine(child,child.anonymous);
      const link = richContent(doc,row.content);
      link.className = "ed-pointer";
      link.dataset.message = messageMetadata(row);
      link.title = "Open " + (child.title ?? excerpt);
      link.setAttribute("aria-label",link.title);
      link.onclick = () => api.openTopic(child.id);
      link.append(icon("topic"));
      const summary = el("span");
      if (child.title) summary.append(el("strong","",child.title));
      summary.append(el(child.title ? "small" : "span", child.title ? "" : "ed-original",excerpt));
      link.classList.toggle("ed-anonymous", child.anonymous);
      link.append(summary,el("span","ed-count",String(child.messageIds.length)),icon("next"));
      body.append(link);
    } else {
      try {
        dispose = mountMessage(body, row, api.renderer(parseContent(row.content).tag), {
          artifactTypes: row.content.includes("data-artifact-type") ? api.artifactTypes() : null,
          updateData: data => api.edit(row.id, { content:withComponentState(row.content,data) }),
          emit: (action, data) => api.emit("onRichObjectAction", { messageId: row.id, action, data })
        });
      } catch (error) {
        body.textContent = contentText(row.content) || "Could not display component";
        onError(error);
      }
    }
    content.append(body);
    for (const file of row.attachments) content.append(renderAttachment(doc,file));
    const reactions = el("div","ed-reactions");
    for (const r of row.reactions) {
      const pill = button(r.emoji + " " + r.userIds.length, () => api.react(row.id,r.emoji));
      pill.setAttribute("aria-pressed", String(r.userIds.includes(api.currentUser.id)));
      reactions.append(pill);
    }
    if (row.reactions.length) content.append(reactions);
    const menu = el("div","ed-actions");
    menu.append(button("React with thumbs up", () => api.react(row.id), "smile"),
      button("Create topic from message", () => {
        if (!select.checked) api.select(row.id,true);
        panel.create.focus();
      }, "topic"));
    if (!row.topicId && row.author.id === api.currentUser.id) {
      menu.append(button("Edit message", () => {
        const edit = el("form","ed-inline");
        const field = el("textarea");
        field.setAttribute("aria-label","Edit message");
        const plain = paragraph(contentText(row.content)) === row.content;
        field.value = plain ? contentText(row.content) : row.content;
        field.oninput = () => field.setCustomValidity("");
        field.required = true;
        const cancel = () => { edit.remove(); body.hidden = false; menu.hidden = false; };
        edit.append(field,button("Cancel",cancel),el("button","ed-primary","Save"));
        edit.onsubmit = e => {
          e.preventDefault();
          try { api.edit(row.id,plain ? field.value : {content:field.value}); }
          catch (error) { field.setCustomValidity(error.message); field.reportValidity(); }
        };
        edit.onkeydown = e => { if (e.key === "Escape") { e.stopPropagation(); cancel(); } };
        body.hidden = menu.hidden = true;
        content.append(edit);
        field.focus();
      },"edit"));
      menu.append(button("Delete message", () => {
        if (doc.defaultView.confirm("Delete this message?")) api.remove(row.id);
      },"close"));
    }
    node.append(menu);
    return { node, row, select, dispose() {
      try { dispose(); } catch (error) { onError(error); }
    } };
  }

  function makePanel(id) {
    const section = el("section","ed-panel");
    const header = el("header","ed-header");
    const heading = el("h2");
    const total = el("span","ed-count");
    const hierarchy = el("nav","ed-hierarchy");
    hierarchy.setAttribute("aria-label","Topic navigation");
    const parent = button("Back to parent", () => api.back(), "back");
    const parentName = el("span");
    parent.append(parentName);
    const asRoot = button("View as root", () => api.setRootTopic(id));
    hierarchy.append(parent,asRoot);
    const search = el("input","ed-search");
    search.type = "search";
    search.placeholder = "Find a message";
    search.setAttribute("aria-label",search.placeholder);
    search.hidden = true;
    const find = button("Search messages", () => {
      search.hidden = !search.hidden;
      if (!search.hidden) search.focus();
      else { search.value = ""; refresh(); }
    }, "search");
    const resolve = button("Resolve topic", () => api.toggleResolved(), "check");
    const choose = button("Select messages", () => {
      panel.choosing = !panel.choosing;
      if (!panel.choosing) api.clearSelection();
      else refresh();
    }, "select");
    const rename = button("Rename topic", () => {
      titleInput.value = api.topic(id).title ?? "";
      editor.hidden = false;
      titleInput.focus();
      titleInput.select();
    },"edit");
    header.append(heading,total,rename,find,choose,resolve);
    const selection = el("form","ed-inline ed-selection");
    const count = el("span");
    const titleInput = el("input");
    const editor = el("form","ed-inline ed-selection");
    editor.hidden = true;
    titleInput.placeholder = "Topic title";
    titleInput.setAttribute("aria-label","Topic title");
    const cancelSelection = () => { panel.choosing = false; api.clearSelection(); };
    const create = el("button","ed-primary","Create topic");
    selection.append(count,create,button("Cancel selection",cancelSelection,"close"));
    selection.onsubmit = e => {
      e.preventDefault();
      panel.choosing = false;
      api.createTopic();
    };
    editor.append(titleInput,el("button","ed-primary","Save"),button("Cancel rename",()=>{editor.hidden=true;},"close"));
    editor.onsubmit = e => {
      e.preventDefault();
      editor.hidden = true;
      api.renameTopic(titleInput.value);
      rename.focus();
    };
    const list = el("div","ed-list");
    list.setAttribute("role","feed");
    const older = button("Load older messages", () => {
      const height = list.scrollHeight;
      panel.limit += pageSize;
      refresh();
      list.scrollTop += list.scrollHeight - height;
    }, null, "ed-older");
    const empty = el("p","ed-empty");
    list.append(older,empty);
    const compose = el("form","ed-composer");
    const field = el("textarea");
    field.rows = 2;
    field.value = drafts.get(id) ?? "";
    const state = widgetDrafts.get(id) ?? {};
    widgetDrafts.set(id,state);
    field.placeholder = "Message…  / commands  ·  > widgets  ·  @ mention";
    field.setAttribute("aria-label","Write a message");
    const submit = button("Send message", null, "send", "ed-primary");
    submit.type = "submit";
    const files = fileDrafts.get(id) ?? { items:[] };
    fileDrafts.set(id,files);
    const tray = el("div","ed-files");
    tray.setAttribute("aria-live","polite");
    const changed = () => {
      submit.disabled = files.items.some(item => !item.attachment) ||
        (state.tag ? !state.content : !field.value.trim() && !files.items.length);
    };
    files.redraw = () => {
      tray.replaceChildren();
      for (const item of files.items) {
        const chip = el("div","ed-chip");
        if (item.attachment && /^image\/(png|jpe?g|webp|gif|avif|bmp)$/.test(item.attachment.type)) {
          const thumb = el("img");
          thumb.alt = "";
          thumb.src = item.attachment.url;
          chip.append(thumb);
        }
        chip.append(el("span","",item.name + (item.attachment ? "" : "…")),button("Remove " + item.name,() => {
          files.items.splice(files.items.indexOf(item),1);
          files.redraw();
          api.emit("onAttachmentRemove",{topicId:id,name:item.name});
        },"close"));
        tray.append(chip);
      }
      if (files.error) tray.append(el("span","",files.error));
      tray.hidden = !tray.childElementCount;
      changed();
    };
    files.redraw();
    function attach(chosen) {
      files.error = "";
      if (api.hasCommand("attach")) {
        for (const file of chosen) Promise.resolve(api.run("attach",file)).catch(onError);
      } else stageFiles(chosen,files,id,api,onError);
    }
    changed();
    field.oninput = () => {
      drafts.set(id,field.value);
      changed();
      if (!field.value.trim()) pendingWidgets.delete(id);
    };
    compose.onpaste = e => {
      const chosen = Array.from(e.clipboardData?.files ?? []);
      if (chosen.length) {
        e.preventDefault();
        attach(chosen);
        return;
      }
      if (e.target !== field) return;
      const text = e.clipboardData?.getData("text/plain");
      if (!text?.trimStart().startsWith("<")) return;
      let parsed;
      try { parsed = parseContent(text); } catch { return; }
      if (!api.renderer(parsed.tag)) return;
      e.preventDefault();
      pendingWidgets.set(id,parsed.content);
      field.value = parsed.content;
      field.oninput();
      api.emit("onRichObjectPaste", { content:parsed.content });
    };
    field.onkeydown = e => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); compose.requestSubmit(); }
    };
    compose.onsubmit = e => {
      e.preventDefault();
      if (submit.disabled) return;
      const pending = pendingWidgets.get(id);
      api.send({ content:tools.content() ?? (pending === field.value ? pending : paragraph(field.value.trim())),
        attachments:files.items.map(item => item.attachment) }, id);
      files.items.length = 0;
      files.error = "";
      files.redraw();
      tools.sent();
      pendingWidgets.delete(id);
      field.value = "";
      field.oninput();
      list.scrollTop = list.scrollHeight;
      field.focus();
    };
    const file = el("input");
    file.type = "file";
    file.multiple = true;
    file.hidden = true;
    file.onchange = () => {
      attach(Array.from(file.files));
      file.value = "";
    };
    compose.append(file, button("Attach file", () => file.click(), "clip"),field,submit);
    section.append(hierarchy,header,editor,search,selection,list,tray,compose);
    const tools = bindComposer(field, {
      state, widgets:api.widgets, changed, emit:api.emit, onError, topicId:id,
      artifactProvider, artifactTypes:api.artifactTypes,
      entityTargetProvider:entityTargetProvider ?? createEntityTargetProvider(() => {
        const targets = [{type:"person",id:api.currentUser.id,label:api.currentUser.name}];
        for (const key of api.topic(id).messageIds) {
          const row = api.message(key);
          targets.push({type:"person",id:row.author.id,label:row.author.name});
          if (row.topicId) {
            const child = api.topic(row.topicId);
            targets.push({type:"topic",id:child.id,label:child.title ?? firstLine(child)});
          }
        }
        return targets;
      }),
      commands:() => [
        { name:"search", label:"Find messages", run:() => { search.hidden = false; search.focus(); } },
        { name:"rename", label:"Name this topic", run:() => rename.click() },
        { name:"select", label:"Select messages for a topic", run:() => choose.click() },
        { name:api.topic(id).resolved ? "reopen" : "resolve", label:"Change topic status", run:() => resolve.click() }
      ].map(item => ({ ...item, run:() => { item.run(); api.emit("onCommand",{name:item.name}); } })).concat(
        api.commandNames().map(name => ({name,label:"",run:draft => api.run(name,draft)})))
    });
    const rows = new Map();
    const panel = { section, create, list, rows, parent, limit: pageSize, choosing: false };
    search.oninput = () => { refresh(); list.scrollTop = 0; };
    section.onkeydown = e => {
      if (e.key !== "Escape") return;
      if (!editor.hidden) { editor.hidden=true; rename.focus(); }
      else if (!search.hidden) find.click();
      else if (!selection.hidden || panel.choosing) cancelSelection();
      else api.back();
    };
    panel.update = (state, event, fresh) => {
      if (event?.type === "onExtensionChange") tools.refresh();
      const t = api.topic(id), current = state.topicId === id;
      const selected = new Set(state.selected);
      section.dataset.topic = id;
      section.dataset.current = String(current);
      const label = t.title ?? (t.parentId ? "Topic" : "Discussion");
      section.setAttribute("aria-label", label);
      heading.hidden = t.anonymous && Boolean(t.parentId);
      heading.textContent = heading.title = label;
      rename.hidden = !current;
      if (!current) editor.hidden = true;
      total.textContent = t.messageIds.length;
      const isRoot = state.rootTopicId === id;
      hierarchy.hidden = !current || !t.parentId;
      asRoot.hidden = isRoot;
      if (t.parentId && current) {
        const destination = api.topic(t.parentId);
        parentName.textContent = destination.title ?? firstLine(destination);
        parent.title = "Back to parent";
        parent.setAttribute("aria-label","Back to parent: " + parentName.textContent);
      }
      tray.hidden = !current || !tray.childElementCount;
      compose.hidden = choose.hidden = resolve.hidden = !current;
      choose.setAttribute("aria-pressed", String(panel.choosing));
      resolve.setAttribute("aria-pressed", String(t.resolved));
      resolve.title = t.resolved ? "Reopen topic" : "Resolve topic";
      resolve.setAttribute("aria-label",resolve.title);
      selection.hidden = !current || !state.selected.length;
      count.textContent = state.selected.length + " selected";
      section.classList.toggle("ed-choosing",current && (panel.choosing || state.selected.length > 0));
      const query = search.value.trim().toLowerCase();
      const keys = query ? t.messageIds.filter(key => {
        const m = api.message(key);
        return [m.author.name,...m.attachments.map(a => a.name),preview(m),m.topicId && firstLine(api.topic(m.topicId))].join(" ").toLowerCase().includes(query);
      }) : t.messageIds;
      const visible = keys.slice(-panel.limit);
      // Keep the opening message visible even when the child has several pages.
      if (t.parentId && !query && keys.length > panel.limit) visible.unshift(keys[0]);
      older.hidden = visible.length === keys.length;
      empty.hidden = !!keys.length;
      empty.textContent = query ? "No matches" : "Start the conversation";
      const keep = new Set(visible);
      for (const [key, item] of rows) {
        if (!keep.has(key)) { item.dispose(); item.node.remove(); rows.delete(key); }
      }
      let previous = empty;
      for (const key of visible) {
        const row = api.message(key);
        let item = rows.get(key);
        const pointer = row.topicId && api.topic(row.topicId);
        const first = pointer?.messageIds[0] && api.message(pointer.messageIds[0]);
        const previewTitle = first?.topicId && preview(first);
        if (!item || item.row !== row || item.pointer !== pointer || item.first !== first ||
          item.previewTitle !== previewTitle || event?.type === "onExtensionChange") {
          if (item) { item.dispose(); item.node.remove(); }
          item = makeRow(row,panel);
          Object.assign(item,{ pointer, first, previewTitle });
          rows.set(key,item);
        }
        item.select.checked = current && selected.has(key);
        item.select.disabled = !current;
        item.node.classList.toggle("ed-selected",item.select.checked);
        item.node.classList.toggle("ed-open",!!row.topicId && state.path.includes(row.topicId));
        if (previous.nextSibling !== item.node) previous.after(item.node);
        previous = item.node;
      }
      if (fresh) list.scrollTop = positions.get(id) ?? (t.parentId ? 0 : list.scrollHeight);
      if (event?.type === "onMessageCreate" && event.detail.topicId === id) list.scrollTop = list.scrollHeight;
    };
    panel.destroy = () => {
      files.redraw = null;
      tools.destroy();
      positions.set(id,list.scrollTop);
      for (const item of rows.values()) item.dispose();
      section.remove();
    };
    return panel;
  }

  function refresh(state = api.getState(), event) {
    const visible = state.path.slice(-2);
    for (const [id,p] of mounted) {
      if (!visible.includes(id)) { p.destroy(); mounted.delete(id); }
    }
    const dirty = !event || ["onSelectionChange","onTopicOpen","onTopicClose","onRootTopicChange","onExtensionChange"].includes(event.type);
    if (!dirty && event.state.revision === lastRevision) return;
    lastRevision = state.revision;
    let previous = null;
    for (const id of visible) {
      const fresh = !mounted.has(id);
      if (fresh) mounted.set(id,makePanel(id));
      const p = mounted.get(id);
      if (!p.section.isConnected || p.section.previousSibling !== previous) {
        if (previous) previous.after(p.section);
        else panes.prepend(p.section);
      }
      p.update(state,event,fresh);
      previous = p.section;
    }
    const current = mounted.get(state.topicId);
    if (event?.type === "onTopicOpen" || event?.type === "onRootTopicChange") {
      current.parent.focus({preventScroll:true});
    }
    if (event?.type === "onTopicClose") {
      const key = api.topic().messageIds.find(k => api.message(k).topicId === event.detail.previousId);
      const pointer = current.rows.get(key)?.node.querySelector(".ed-pointer");
      pointer?.focus({preventScroll:true});
      pointer?.scrollIntoView({ block:"nearest" });
    }
  }
  let lastRevision;
  const unsubscribe = api.subscribe(refresh);
  return () => {
    unsubscribe();
    for (const draft of fileDrafts.values()) draft.items.length = 0;
    for (const p of mounted.values()) p.destroy();
    root.remove();
  };
}

// src/index.mjs
export { Attachment, attachmentFromFile };
export { createArtifactProvider };
export const ArtifactProviderPort = Object.freeze({
  name:"ArtifactProviderPort", methods:Object.freeze(["search"])
});
export { createEntityTargetProvider };
export const EntityTargetProviderPort = Object.freeze({
  name:"EntityTargetProviderPort", methods:Object.freeze(["search"])
});

export { InMemoryStorageAdapter, reviewTools };
export { Message, TopicMessage, Topic };
export { paragraph, componentContent, componentState, contentText, parseContent };
export { messageMetadata, richContent };

/** Create a headless discussion. Mounting is optional and has no global side effects. */
export function createDiscussions(options = {}) {
  if (options.artifactProvider != null && typeof options.artifactProvider.search !== "function") {
    throw new TypeError("ArtifactProviderPort requires search(query, options)");
  }
  if (options.entityTargetProvider != null && typeof options.entityTargetProvider.search !== "function") {
    throw new TypeError("EntityTargetProviderPort requires search(query, options)");
  }
  const api = createController({
    clock: () => new Date().toISOString(),
    ids: kind => kind + "-" + globalThis.crypto.randomUUID(),
    currentUser: { id: "me", name: "You" },
    ...options,
    storage: options.storage ?? new InMemoryStorageAdapter(options.seed)
  });
  let unmount;
  const destroy = api.destroy;
  api.mount = host => {
    api.topic();
    unmount?.();
    unmount = mountPanel(host, api, options);
    api.emit("onMount");
    return api;
  };
  api.destroy = () => { unmount?.(); unmount = null; destroy(); };
  for (const [name, renderer] of Object.entries(options.components ?? {})) api.registerComponent(name, renderer);
  for (const [type,style] of Object.entries(options.artifactTypes ?? {})) api.registerArtifactType(type,style);
  for (const install of options.extensions ?? []) api.use(install);
  return Object.freeze(api);
}
