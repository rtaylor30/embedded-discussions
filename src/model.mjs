import { Attachment } from "./attachments.mjs";
import { parseContent } from "./content.mjs";
export function required(value, field) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError("Expected " + field);
  return value.trim();
}

function timestamp(date) {
  if (typeof date !== "string" || !Number.isFinite(Date.parse(date))) throw new TypeError("Invalid date");
  return new Date(date).toISOString();
}

export function authorOf(user) {
  return Object.freeze({ id: required(user?.id, "author.id"), name: required(user.name, "author.name") });
}

/** Every message owns exactly one serialized HTML element. */
export class Message {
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
export class TopicMessage extends Message {
  constructor(raw) {
    super({ ...raw, content: '<button type="button"></button>' });
    this.type = "TopicMessage";
    this.topicId = required(raw.topicId, "child topic ID");
    Object.freeze(this);
  }
}

export class Topic {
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
