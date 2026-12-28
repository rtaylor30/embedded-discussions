export function required(value, field) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError("Expected " + field);
  return value.trim();
}

function timestamp(date) {
  if (typeof date !== "string" || !Number.isFinite(Date.parse(date))) throw new TypeError("Invalid date");
  return new Date(date).toISOString();
}

// Copy values at the boundary. Never freeze an object belonging to the host.
export function immutable(value, ancestors = new Set()) {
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

export function authorOf(user) {
  return Object.freeze({ id: required(user?.id, "author.id"), name: required(user.name, "author.name") });
}

/** A message carries an HTML body or plain text fallback and optional widget state. */
export class Message {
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
export class TopicMessage extends Message {
  constructor(raw) {
    super(raw);
    this.type = "TopicMessage";
    this.topicId = required(raw.topicId, "child topic ID");
    Object.freeze(this);
  }
}

export class Topic {
  constructor({ id, title, parentId = null, messageIds = [], resolved = false }) {
    this.id = required(id, "topic ID");
    this.parentId = parentId === null ? null : required(parentId, "parent ID");
    this.title = required(title, "title");
    this.messageIds = Object.freeze([...messageIds]);
    this.resolved = Boolean(resolved);
    Object.freeze(this);
  }
}

export function orderedIds(messages) {
  return messages.slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(m => m.id);
}

/** Upper bound keeps equal timestamps in commit order. */
export function insertMessage(topic, message, storage) {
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
