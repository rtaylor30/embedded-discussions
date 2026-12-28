import { defineArtifactType } from "./artifacts.mjs";
import { defineWidget, defaultWidgets } from "./composer.mjs";
import { paragraph } from "./content.mjs";
import { Message, TopicMessage, Topic, authorOf, required, insertMessage } from "./model.mjs";
import { partitionTopic } from "./topics.mjs";
import { createEvents } from "./events.mjs";

/** Headless application. The storage port is synchronous so each command commits once. */
export function createController({ storage, rootTopicId = storage?.rootId, clock, ids, currentUser, hooks = {}, onEvent, onError = console.error }) {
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
