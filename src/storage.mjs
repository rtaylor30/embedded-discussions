import { migrateContent } from "./content.mjs";
import { Message, TopicMessage, Topic, orderedIds } from "./model.mjs";

/** The synchronous storage port uses one commit for all rows changed by a command. */
export class InMemoryStorageAdapter {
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
