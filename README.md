# Embedded Discussions

A dependency-free JavaScript discussion panel. Turn one message or a scattered selection into a named topic without losing the original messages. Open a topic beside its parent or drill into it on a phone.

## Include it

Copy [dist/embedded-discussions.mjs](dist/embedded-discussions.mjs) into a directory served by your app. The module includes its styles. It touches the DOM only when mounted.

```html
<div id="conversation" style="height: 640px"></div>
<script type="module">
  import { createDiscussions } from "./embedded-discussions.mjs";

  const discussion = createDiscussions({
    currentUser: { id: "alex", name: "Alex Park" },
    seed: { title: "Launch room" },
    onEvent(name, detail) { console.log(name, detail); }
  });

  discussion.mount(document.querySelector("#conversation"));
  discussion.send({ html: "What should we <strong>test first</strong>?" });
  discussion.send("I can check the invitation flow.");
  // When the host view goes away, call discussion.destroy().
</script>
```

Use a modern browser on HTTPS or localhost for the default ID generator. You can inject `ids(kind)` and `clock()` to supply unique strings and ISO dates.

## Run the workbench

With Node.js 22 or newer, run the following from the project root. There are no packages to install.

```sh
npm test
npm start
```

Open [the local workbench](http://127.0.0.1:8917/tests/workbench.html). Click the blue **Accessibility review** preview and follow **Keyboard navigation** to see a diagram. Check a release task, return to the launch room, then select two messages with a gap and name a topic. Open the event rows to inspect payloads. Storage reads from the live adapter and Source reads the actual files. Load 10,000 messages to exercise paging and search. Reset creates a fresh instance.

Run `npm run build` after editing the JavaScript. The [build script](build.mjs) links local named ESM imports into one file, without external tools, dynamic imports or source maps. The [plan](PLAN.md) maps features to modules.

## Message and topic API

```js
const a = discussion.send("First");
discussion.send("Keep this in the original conversation");
const c = discussion.send("Third");
const child = discussion.createTopic("Review", [c.id, a.id]);
console.log(child.messageIds); // [a.id, c.id]
discussion.back();
discussion.openTopic(child.id);
```

- `topic(id?)` reads a topic, defaulting to the active one. `message(id)` returns a frozen Message or TopicMessage. `getState()` includes the active topic ID, path, selection and storage revision.
- `send(input, topicId?)` accepts a string or an object with text, html, widget, data and optional id, createdAt, author, reactions and updateHistory. Add `alsoSendToChannel: true` in a child to post a separate copy to its parent.
- `edit(id, patch)` accepts a string to switch to plain text or a patch for text, html, widget and data. `react(id, emoji)` toggles the current user’s reaction. `remove(id)` removes a regular message from the active topic. A topic pointer cannot be deleted with this method.
- `select(id, checked?)`, `clearSelection()` and `createTopic(title, ids?)` support both explicit and interactive selections. The new pointer inherits the earliest selected creation time and position. Moving a pointer also reparents its subtree. `renameTopic(title)` and `toggleResolved()` target the active topic.
- Each rendered article has a JSON `data-message` attribute. Read it with `JSON.parse(article.dataset.message)`. It includes id, author, date, createdAt, updateHistory, type, widget and the child topicId when applicable. History records ISO edit times. Widget data lives in storage.
- Rich HTML is reconstructed with a restricted vocabulary of text formatting, lists, quotations, code and HTTP(S) or mail links. The stored input remains raw. Use the panel or the exported `richContent(document, html)` when displaying it. Only install trusted renderer and extension code.

## Events and extensions

```js
const off = discussion.on("*", ({ sequence, type, detail, state }) => {
  console.log(sequence, type, detail, state.path);
});
const stop = discussion.subscribe((state, event) => console.log(state.revision));
const unregister = discussion.registerWidget("counter", ({ document, data, updateData, emit }) => {
  const button = document.createElement("button");
  button.textContent = "Votes · " + data.count;
  button.onclick = () => {
    updateData({ count: data.count + 1 });
    emit("voted", data.count + 1);
  };
  return button;
});
discussion.send({ text: "Votes", widget: "counter", data: { count: 0 } });
// Call off(), stop() and unregister() to disconnect these individually.
```

`subscribe` immediately delivers the current state and then every event snapshot. `on(name, fn)` accepts a specific event, `*` or `onChange`. Named hooks in `options.hooks` receive the detail object. `hooks.onChange` receives the entire event and `options.onEvent` receives the name and detail. Listeners run synchronously. Emissions from inside listeners queue behind the current event. Errors go to `options.onError`.

| Area | Events |
| --- | --- |
| Messages | onMessageCreate, onMessageEdit, onMessageDelete, onReactionToggle, onReplyCreate, onBroadcastCreate |
| Topics | onSelectionChange, onTopicCreate, onTopicRename, onTopicOpen, onTopicClose, onThreadOpen, onThreadClose, onThreadResolve |
| Widgets | onRichObjectPaste, onRichObjectAction, onExtensionChange, onCommand |
| Lifecycle | onMount, onDestroy |
| Optional review tools | onAttachmentAdd, onAnchorSelect, onRecordingStart, onRecordingStop, onDiarizationComplete, onSpeakerRename, onSegmentClick |

Renderers receive a document, root, message, data, updateData and emit. Return a DOM node, a cleanup function, or an object with el and destroy. Missing widgets fall back to rich HTML or text. Paste a JSON object with `"$schema": "looking-glass.message/v1"`, a registered widget name, title and data into a composer to prepare a widget post.

Use `discussion.use(install)` or pass an `extensions` array. Installers receive the controller and may return a cleanup function. Register commands with `registerCommand(name, (app, ...args) => result)` and invoke them with `run(name, ...args)`. See the [chart, flow and checklist examples](tests/workbench.mjs).

The exported `reviewTools({ audio, attachment })` installer accepts optional host adapters. An attachment function receives a File and returns a message input or a promise for one. The audio adapter implements start(), stop() and cancel(). Stop returns JSON with durationMs, an optional playable url and optional segments with id, speakerId, speakerName and text. The host handles permissions, recording, file hosting and transcription. Use the startRecording, stopRecording, selectAnchor, selectSegment and renameSpeaker commands. No audio or uploads leave the browser through this module on their own.

## Storage

The default InMemoryStorageAdapter lasts for the life of the instance. Pass a snapshot to a fresh adapter to restore a conversation.

```js
import { InMemoryStorageAdapter } from "./embedded-discussions.mjs";
const json = JSON.stringify(discussion.storage.exportData());
const storage = new InMemoryStorageAdapter(JSON.parse(json));
const restored = createDiscussions({ storage });
```

A replacement adapter exposes rootId, integer revision, getTopic(id), getMessage(id) and synchronous commit({ revision, topics, messages, remove }). Commit the changed rows and removed message IDs together, increment revision once, and reject stale writes before modifying data. Keep unchanged records referentially stable. Use one controller per store. The sample adapter provides exportData() for inspection. The host is responsible for persistence, authorization and synchronization.
