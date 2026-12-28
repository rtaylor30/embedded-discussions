// src/model.mjs
function required(value, field) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError("Expected " + field);
  return value.trim();
}

function timestamp(date) {
  if (typeof date !== "string" || !Number.isFinite(Date.parse(date))) throw new TypeError("Invalid date");
  return new Date(date).toISOString();
}

// Copy values at the boundary. Never freeze an object belonging to the host.
function immutable(value, ancestors = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value)) return value;
  if (ancestors.has(value)) throw new TypeError("Cyclic widget data");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return Object.freeze(value.map(item => immutable(item, ancestors)));
    if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
      return Object.freeze(Object.fromEntries(Object.entries(value).map(([key,item]) => [key,immutable(item, ancestors)])));
    }
  } finally { ancestors.delete(value); }
  throw new TypeError("Expected JSON data");
}

function authorOf(user) {
  return Object.freeze({ id: required(user?.id, "author.id"), name: required(user.name, "author.name") });
}

/** A message carries an HTML body or plain text fallback and optional widget state. */
class Message {
  constructor(raw) {
    this.id = required(raw.id, "message ID");
    this.author = authorOf(raw.author);
    this.createdAt = timestamp(raw.createdAt);
    this.updateHistory = Object.freeze((raw.updateHistory ?? []).map(timestamp));
    this.text = String(raw.text ?? "").trim();
    this.html = String(raw.html ?? "").trim();
    this.widget = String(raw.widget ?? "").trim();
    this.data = immutable(raw.data ?? null);
    this.reactions = Object.freeze((raw.reactions ?? []).map(r => Object.freeze({
      emoji: required(r.emoji, "emoji"),
      userIds: Object.freeze([...new Set(r.userIds.map(id => required(id, "user ID")))])
    })));
    this.type = "Message";
    if (new.target === Message) {
      if (!this.text && !this.html && !this.widget) throw new TypeError("Empty message");
      Object.freeze(this);
    }
  }
}

/** Previews resolve the first message at read time, never copy the conversation. */
class TopicMessage extends Message {
  constructor(raw) {
    super(raw);
    this.type = "TopicMessage";
    this.topicId = required(raw.topicId, "child topic ID");
    Object.freeze(this);
  }
}

class Topic {
  constructor({ id, title, parentId = null, messageIds = [], resolved = false }) {
    this.id = required(id, "topic ID");
    this.parentId = parentId === null ? null : required(parentId, "parent ID");
    this.title = required(title, "title");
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
 * The adapter returns JSON data so a saved thread never depends on a live MediaStream.
 */
function reviewTools({ audio, attachment } = {}) {
  return api => {
    let recording = null;
    const cleanup = [];
    function command(name, fn) { cleanup.push(api.registerCommand(name, fn)); }
    command("selectAnchor", (app, anchor, messageId) => app.emit("onAnchorSelect", { anchor, messageId }));
    command("selectSegment", (app, messageId, segmentId) => {
      const segment = app.message(messageId).data.segments.find(s => s.id === segmentId);
      if (!segment) throw new RangeError("Unknown segment");
      app.emit("onSegmentClick", { messageId, segment });
    });
    command("renameSpeaker", (app, messageId, speakerId, name) => {
      const data = app.message(messageId).data;
      const nextName = required(name, "speaker name");
      if (!data.segments.some(s => s.speakerId === speakerId)) throw new RangeError("Unknown speaker");
      const segments = data.segments.map(s => s.speakerId === speakerId ? { ...s, speakerName: nextName } : s);
      app.edit(messageId, { data: { ...data, segments } });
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
          const message = app.send({ widget: "voice", text:"Voice note", data }, topicId);
          if (data.segments) app.emit("onDiarizationComplete", { topicId, message, segments: message.data.segments });
          return message;
        } finally { recording = null; }
      });
    }
    if (!api.renderer("voice")) cleanup.push(api.registerWidget("voice", ({ root, document, data, message }) => {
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
      if (!root.childNodes.length) root.textContent = message.text;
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
    const { id = "root", title = "Discussion", messages = [], topics, rootId = id } = seed;
    const rows = messages.map(m => m.type === "TopicMessage" ? new TopicMessage(m) : new Message(m));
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
    const queue = [[this.rootId, null]];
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
function createController({ storage, clock, ids, currentUser, hooks = {}, onEvent, onError = console.error }) {
  for (const method of ["getTopic", "getMessage", "commit"]) {
    if (typeof storage?.[method] !== "function") throw new TypeError("Missing storage." + method);
  }
  if (typeof clock !== "function" || typeof ids !== "function") throw new TypeError("Expected clock and ids functions");
  const user = authorOf(currentUser);
  const bus = createEvents(hooks, onEvent, onError);
  const widgets = new Map(), commands = new Map(), disposers = [];
  let path = [storage.rootId], selected = new Set(), destroyed = false, disposing = false;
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
      topicId: path.at(-1), revision: storage.revision });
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
  function navigate(id) {
    if (id === topic().id) return;
    const next = [];
    for (let item = topic(id); item; item = item.parentId ? topic(item.parentId) : null) next.push(item.id);
    const old = path.at(-1);
    const opening = !path.includes(id);
    path = next.reverse();
    selected.clear();
    navigationEvent(opening, old);
  }
  function send(input, topicId = path.at(-1)) {
    const parent = topic(topicId);
    const raw = typeof input === "string" ? { text: input } : input;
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
  function createTopic(title, messageIds = [...selected]) {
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
    const changes = typeof patch === "string" ? { text: patch, html: "" } : patch;
    const next = new Message({ ...row,
      ...Object.fromEntries(["text","html","widget","data"].filter(k => Object.hasOwn(changes,k)).map(k => [k,changes[k]])),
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
  }
  function register(map, name, fn) {
    active();
    required(name, "extension name");
    if (typeof fn !== "function" || map.has(name)) throw new TypeError("Invalid or duplicate extension " + name);
    map.set(name, fn);
    emit("onExtensionChange", { name });
    return () => {
      if (map.get(name) === fn && map.delete(name)) emit("onExtensionChange", { name });
    };
  }
  const api = {
    storage, currentUser: user, topic, message, getState: state, send, select, clearSelection,
    createTopic, openTopic: navigate, back() { if (topic().parentId) navigate(topic().parentId); },
    edit, remove, react, renameTopic: title => changeTopic({ title }, "onTopicRename"),
    toggleResolved: () => changeTopic({ resolved: !topic().resolved }, "onThreadResolve"),
    on(name, listener) { active(); return bus.on(name, listener); },
    subscribe(listener) {
      active();
      listener(state());
      return bus.on("*", event => listener(event.state, event));
    },
    hasCommand: name => commands.has(name),
    emit, renderer: name => widgets.get(name), registerWidget: (name, view) => register(widgets, name, view),
    registerCommand: (name, fn) => register(commands, name, fn),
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
      widgets.clear();
      commands.clear();
      bus.clear();
    }
  };
  return api;
}

// src/message_html.mjs
/** Serialize only the envelope. Widget data and descendants stay out of attributes.
 * @param {any} message
 * @returns {string}
 */
function messageMetadata(message) {
  const { id, author, createdAt, updateHistory, widget, type } = message;
  return JSON.stringify({ id, author, date: createdAt, createdAt, updateHistory, widget, type,
    topicId: message.topicId ?? message.topic?.id });
}

/** Rebuild a small HTML vocabulary from an inert template. Never attach parsed nodes.
 * @param {Document} doc
 * @param {string} html
 * @returns {DocumentFragment}
 */
function richContent(doc, html) {
  const template = doc.createElement("template");
  template.innerHTML = html;
  const result = doc.createDocumentFragment();
  const allowed = /^(p|br|b|strong|i|em|u|s|mark|code|pre|blockquote|ul|ol|li|sub|sup|a|span)$/;
  function copy(from, to, depth) {
    for (const node of from.childNodes) {
      if (node.nodeType === 3) to.append(node.data);
      if (node.nodeType !== 1 || depth > 40) continue;
      const tag = node.localName;
      if (/^(script|style|iframe|object|svg|math|template)$/.test(tag)) continue;
      if (!allowed.test(tag)) {
        copy(node, to, depth + 1);
        continue;
      }
      const el = doc.createElement(tag);
      const href = node.getAttribute("href") || "";
      if (tag === "a" && /^(https?:\/\/|mailto:)/i.test(href)) {
        el.href = href;
        el.rel = "noopener noreferrer";
      }
      copy(node, el, depth + 1);
      to.append(el);
    }
  }
  copy(template.content, result, 0);
  return result;
}

/** Mount a trusted extension with a safe HTML/text fallback and explicit teardown.
 * @param {HTMLElement} root
 * @param {any} message
 * @param {any} renderer
 * @param {Record<string, any>} context
 * @returns {() => void}
 */
function mountMessage(root, message, renderer, context) {
  if (renderer) {
    const view = renderer({ ...context, document: root.ownerDocument, root, message, data: message.data });
    if (view?.el || view?.nodeType) root.append(view.el ?? view);
    return typeof view === "function" ? view : () => view?.destroy?.();
  }
  if (message.html) root.append(richContent(root.ownerDocument, message.html));
  else root.textContent = message.text || message.widget;
  return () => {};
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
.ed-composer { background:white; border:1px solid #cdd6e4; border-radius:12px; margin:12px 18px 18px; padding:10px; box-shadow:0 2px 5px #23386208 }
.ed-composer:focus-within { border-color:var(--ed-blue) }
.ed-composer textarea { flex:1; min-width:0; padding:4px 6px; resize:none; border:0; outline:none; background:none; align-self:center; height:32px }
.ed-composer textarea:focus { height:54px }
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
function mountPanel(host, api, { pageSize = 50, onError = console.error } = {}) {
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
  const mounted = new Map(), drafts = new Map(), positions = new Map(), pendingWidgets = new Map();
  const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  function preview(first) {
    if (!first) return "No messages yet";
    if (first.topicId) return api.topic(first.topicId).title;
    return (first.html ? richContent(doc, first.html).textContent : first.text || first.widget).slice(0, 140);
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
      const link = button("Open " + child.title, () => {
        api.openTopic(child.id);
      }, "topic","ed-pointer");
      const summary = el("span");
      summary.append(el("strong","",child.title), el("small","",preview(child.messageIds.length ? api.message(child.messageIds[0]) : null)));
      link.append(summary,el("span","ed-count",String(child.messageIds.length)),icon("next"));
      body.append(link);
    } else {
      try {
        dispose = mountMessage(body, row, api.renderer(row.widget), {
          updateData: data => api.edit(row.id, { data }),
          emit: (action, data) => api.emit("onRichObjectAction", { messageId: row.id, action, data })
        });
      } catch (error) {
        body.textContent = row.text || "Could not display " + row.widget;
        onError(error);
      }
    }
    content.append(body);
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
        panel.titleInput.focus();
      }, "topic"));
    if (!row.topicId && row.author.id === api.currentUser.id) {
      if (row.text || row.html) menu.append(button("Edit message", () => {
        const edit = el("form","ed-inline");
        const field = el("textarea");
        field.setAttribute("aria-label","Edit message");
        field.value = row.html || row.text;
        field.required = true;
        const cancel = () => { edit.remove(); body.hidden = false; menu.hidden = false; };
        edit.append(field,button("Cancel",cancel),el("button","ed-primary","Save"));
        edit.onsubmit = e => {
          e.preventDefault();
          if (field.value.trim()) api.edit(row.id,row.html ? {html:field.value} : field.value);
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
    const back = button("Back to parent", () => api.back(), "back");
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
    header.append(back,heading,total,find,choose,resolve);
    const selection = el("form","ed-inline ed-selection");
    const count = el("span");
    const titleInput = el("input");
    titleInput.required = true;
    titleInput.placeholder = "Topic title";
    titleInput.setAttribute("aria-label","Topic title");
    const cancelSelection = () => { panel.choosing = false; api.clearSelection(); };
    selection.append(count,titleInput,el("button","ed-primary","Create topic"),button("Cancel selection",cancelSelection,"close"));
    selection.onsubmit = e => {
      e.preventDefault();
      const title = titleInput.value.trim();
      if (!title) return titleInput.focus();
      api.createTopic(title);
      titleInput.value = "";
      panel.choosing = false;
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
    field.placeholder = "Write a message…";
    field.setAttribute("aria-label","Write a message");
    const submit = button("Send message", null, "send", "ed-primary");
    submit.type = "submit";
    submit.disabled = !field.value.trim();
    field.oninput = () => {
      drafts.set(id,field.value);
      submit.disabled = !field.value.trim();
      if (submit.disabled) pendingWidgets.delete(id);
    };
    field.onpaste = e => {
      const file = e.clipboardData?.files[0];
      if (file && api.hasCommand("attach")) {
        e.preventDefault();
        api.run("attach", file).catch(onError);
        return;
      }
      const text = e.clipboardData?.getData("text/plain");
      if (!text?.trimStart().startsWith("{")) return;
      let payload;
      try { payload = JSON.parse(text); } catch { return; }
      if (payload?.$schema !== "looking-glass.message/v1" || !api.renderer(payload.widget)) return;
      e.preventDefault();
      pendingWidgets.set(id,payload);
      field.value = field.value || payload.title || payload.widget;
      field.oninput();
      api.emit("onRichObjectPaste", { widget: payload.widget });
    };
    field.onkeydown = e => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); compose.requestSubmit(); }
    };
    compose.onsubmit = e => {
      e.preventDefault();
      if (!field.value.trim()) return;
      const pending = pendingWidgets.get(id);
      api.send(pending ? { text:field.value, widget:pending.widget, data:pending.data ?? pending } : field.value, id);
      pendingWidgets.delete(id);
      field.value = "";
      field.oninput();
      list.scrollTop = list.scrollHeight;
      field.focus();
    };
    if (api.hasCommand("attach")) {
      const file = el("input");
      file.type = "file";
      file.hidden = true;
      file.onchange = () => {
        if (file.files.length) api.run("attach",file.files[0]).catch(onError);
        file.value = "";
      };
      compose.append(file, button("Attach file", () => file.click(), "clip"));
    }
    compose.append(field,submit);
    section.append(header,search,selection,list,compose);
    const rows = new Map();
    const panel = { section, titleInput, list, rows, back, limit: pageSize, choosing: false };
    search.oninput = () => { refresh(); list.scrollTop = 0; };
    section.onkeydown = e => {
      if (e.key !== "Escape") return;
      if (!search.hidden) find.click();
      else if (!selection.hidden || panel.choosing) cancelSelection();
      else api.back();
    };
    panel.update = (state, event, fresh) => {
      const t = api.topic(id), current = state.topicId === id;
      const selected = new Set(state.selected);
      section.dataset.topic = id;
      section.dataset.current = String(current);
      section.setAttribute("aria-label", t.title);
      heading.textContent = t.title;
      heading.title = t.title;
      total.textContent = t.messageIds.length;
      back.hidden = !current || !t.parentId;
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
        return [m.author.name,m.text,m.html,m.widget,m.topicId && api.topic(m.topicId).title].join(" ").toLowerCase().includes(query);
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
        const previewTitle = first?.topicId && api.topic(first.topicId).title;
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
    const dirty = !event || ["onSelectionChange","onTopicOpen","onTopicClose","onExtensionChange"].includes(event.type);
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
    if (event?.type === "onTopicOpen") current.back.focus({preventScroll:true});
    if (event?.type === "onTopicClose") {
      const key = api.topic().messageIds.find(k => api.message(k).topicId === event.detail.previousId);
      current.rows.get(key)?.node.querySelector(".ed-pointer")?.focus({preventScroll:true});
    }
  }
  let lastRevision;
  const unsubscribe = api.subscribe(refresh);
  return () => {
    unsubscribe();
    for (const p of mounted.values()) p.destroy();
    root.remove();
  };
}

// src/index.mjs
export { InMemoryStorageAdapter, reviewTools };
export { Message, TopicMessage, Topic };
export { messageMetadata, richContent };

/** Create a headless discussion. Mounting is optional and has no global side effects. */
export function createDiscussions(options = {}) {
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
  for (const [name, renderer] of Object.entries(options.widgets ?? {})) api.registerWidget(name, renderer);
  for (const install of options.extensions ?? []) api.use(install);
  return Object.freeze(api);
}
