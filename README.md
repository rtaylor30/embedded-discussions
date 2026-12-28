# Embedded Discussions

A dependency-free JavaScript discussion panel. Turn one message or a scattered selection into an anonymous topic without losing the original messages. Open a topic beside its parent or drill into it on a phone.

## Include it

Copy [dist/embedded-discussions.mjs](dist/embedded-discussions.mjs) into a directory served by your app. The module includes its styles. It touches the DOM only when mounted.

```html
<div id="conversation" style="height: 640px"></div>
<script type="module">
  import { createDiscussions, createEntityTargetProvider } from "./embedded-discussions.mjs";

  const discussion = createDiscussions({
    currentUser: { id: "alex", name: "Alex Park" },
    seed: { title: "Launch room" },
    entityTargetProvider: createEntityTargetProvider([
      { type: "person", id: "alex", label: "Alex Park" },
      { type: "team", id: "qa", label: "Quality assurance" }
    ]),
    onEvent(name, detail) { console.log(name, detail); }
  });

  discussion.mount(document.querySelector("#conversation"));
  discussion.send({ content: "<p>What should we <strong>test first</strong>?</p>" });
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

Open [the local workbench](http://127.0.0.1:8917/tests/workbench.html). **Root view** has three shortcuts.

- [Launch room](http://127.0.0.1:8917/tests/workbench.html#topic/launch) and [Design studio](http://127.0.0.1:8917/tests/workbench.html#topic/design) are independent conversations. Start a draft, switch rooms, then return to see your draft.
- [Accessibility review](http://127.0.0.1:8917/tests/workbench.html#topic/accessibility-review) opens an embedded topic by itself. Click **‹ Launch room** to go to its parent. Open the blue preview in Launch room to see the same child beside its parent on a wide screen.
- Follow the message about focus order, then choose **View as root**. The URL follows the displayed root. The sample links survive a reload. Changes made in memory, including newly created topics, last until reset or reload.

Select two nonadjacent messages and choose **Create topic**. The new topic opens immediately. The pencil in its header lets you give it a title later.

Use `/`, `>` or `@` at the start of the composer or after whitespace. Type `[[` anywhere. Filter by typing, use the arrow keys and Enter or Tab to select, and Escape to dismiss.

| Key | Action |
| --- | --- |
| `/` | Search messages, rename, select messages, resolve or reopen, and run host commands. Try `/welcome` in the workbench. |
| `>` | Turn the current draft into a checklist or code snippet. The workbench adds a bar chart and flow diagram. Cancel restores the original text. |
| `@` | Search across entity types. Try `@42` to see a task and milestone with the same ID. |
| `[[` | Find an artifact by title or type. Try `[[topic mo` to insert a link to the topic model. |

The Events tab shows ordered payloads. Storage reads the live adapter. Source reads the actual files. Load 10,000 messages to exercise paging and search. Reset creates a fresh instance.

Run `npm run build` after editing the JavaScript. The [build script](build.mjs) links local named ESM imports into one file, without external tools, dynamic imports or source maps. The [plan](PLAN.md) maps features to modules.

## Choosing the root view

```js
const app = createDiscussions({
  seed: {
    rootId: "launch",
    topics: [{id: "launch", title: "Launch room"}, {id: "design", title: "Design studio"}],
    messages: []
  }
});
const opener = app.send("Check keyboard navigation");
const child = app.createTopic("Accessibility review", [opener.id]);
app.setRootTopic("design");
app.setRootTopic(child.id);
app.back(); // Shows Launch room, the stored parent.
```

The memory adapter's `rootIds` lists all parentless topics. Its `rootId` selects the default starting point. Pass `rootTopicId` to `createDiscussions` to start at any existing topic, or call `setRootTopic(id)` to change it at runtime. Neither command changes message ownership or storage revision. `getState().path` runs from the displayed root to the active topic. Use `topic().parentId` to find the actual parent, including when the path contains a single topic.

## Message and topic API

```js
const a = discussion.send("First");
discussion.send("Keep this in the original conversation");
const c = discussion.send("Third");
const child = discussion.createTopic([c.id, a.id]);
console.log(child.messageIds); // [a.id, c.id]
console.log(child.title, child.anonymous); // null, true
discussion.renameTopic("Review");
discussion.back();
discussion.openTopic(child.id);
discussion.renameTopic(""); // Return to an anonymous topic.
```

- `topic(id?)` reads a topic, defaulting to the active one. `message(id)` returns a frozen Message or TopicMessage. `getState()` includes the active topic ID, path, selection and revision.
- `send({content}, topicId?)` accepts one serialized HTML element. A plain string passed to `send` or `edit` becomes an escaped paragraph. Object inputs may also supply id, createdAt, author, reactions and updateHistory. Use `alsoSendToChannel: true` in a child to post a separate copy to its parent.
- `edit(id, {content})` replaces the element and appends a timestamp. `react(id, emoji)` toggles the current user's reaction. `remove(id)` removes an ordinary message from the active topic.
- `select(id, checked?)`, `clearSelection()` and `createTopic()` support interactive selections. Use `createTopic(ids)` for an explicit move or `createTopic(title, ids)` for a named one. One pointer takes the earliest selected position. Moving an existing pointer reparents its subtree. `toggleResolved()` changes the active topic's status.
- A topic defaults to `title: null` and `anonymous: true`. Its link displays the first message as ordinary text. Naming it adds a heading above a live preview. Clearing the title restores the original appearance. Authors and message history stay intact.
- Each article exposes JSON in `data-message` with id, author, date, createdAt, updateHistory, type and the child topicId when applicable. Read it using `JSON.parse(article.dataset.message)`.

## Attachments and clipboard files

Paste one or more images or files into the composer, or use the paperclip. Files stay in the current topic's draft until you send. Remove an individual item with its × button. A message can include files with text, a widget, or no caption. Click a posted image to enlarge it or its filename to download it.

```js
import { attachmentFromFile } from "./embedded-discussions.mjs";
const image = await attachmentFromFile(screenshotBlob, "capture.png");
discussion.send({ content: "<p>Review this screen</p>", attachments: [image] });
discussion.send({ attachments: [
  { name: "brief.pdf", url: "/files/brief.pdf", type: "application/pdf", size: 3200 }
] });
```

The `attachments` array contains immutable file records. `attachmentFromFile(file, name?)` accepts a File or Blob and produces a serializable data URL. A file-only message has an empty paragraph as its single content root. Edits, topic moves and memory adapter snapshots retain the files. Large data URLs increase memory use and snapshot size. For hosted files, supply an HTTP(S) or root-relative URL. A host that installs the optional `reviewTools` attachment command takes over handling picked and pasted files.

## Content and widget views

The only body field is `content`. Use one balanced HTML root, with explicit end tags except for void elements. Use `paragraph(text)` to escape plain text. The panel reconstructs allowed HTML, strips inline handlers and styles, and filters URLs. Store raw content as data and use the panel or `richContent(document, content)` to display it. Only register trusted extensions.

Register a hyphenated custom element name with **both** views. Supply the same shape in `options.components` or use `registerComponent`. The built-ins are `ed-checklist` and `ed-code`.

```js
const unregister = discussion.registerComponent("demo-counter", {
  label: "Counter",
  NewView({ document, root, draft, data, updateData }) {
    const field = document.createElement("input");
    field.placeholder = "Counter label";
    field.value = data?.label ?? draft;
    field.oninput = () => {
      const label = field.value.trim();
      updateData(label ? { label, count: 0 } : null, label);
    };
    root.append(field);
    field.oninput();
  },
  LiveView({ document, data, updateData, emit }) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = data.label + " · " + data.count;
    button.onclick = () => {
      updateData({ ...data, count: data.count + 1 });
      emit("voted", data.count + 1);
    };
    return button;
  }
});
```

`NewView` receives the original draft, the editor root, document, content, data, cancel, setContent and updateData. `updateData(data, fallback)` prepares the component. Passing null disables Send. For custom markup, call `setContent` with the registered element as the root. The serialized component holds JSON in its escaped `data-state` attribute and readable fallback text inside the element. Create one programmatically with `componentContent(tag, data, fallback)` and read it with `componentState(content)`.

`LiveView` receives the document, root, message, data, updateData and emit. Updates edit that message. View functions may append to the root or return a node, cleanup function or object with el and destroy. An HTMLElement subclass can read `this.discussion` in connectedCallback. The browser registers the live class under the tag and the editor class under the tag plus `-new`. Class definitions persist in the browser registry. Unregistering disconnects the widget from this panel. Unknown components render inert fallback content.

## Entity targets

Inject `entityTargetProvider` at creation. Its `search(query, {topicId, limit, signal})` method receives the text after @ and returns an array or promise of `{type, id, label}` records across all target types. The panel aborts superseded searches, ignores late responses, and deduplicates by type and ID. The built-in adapter searches labels, types and IDs. With no adapter supplied the panel offers the current user, message authors and linked topics.

A selected mention is serialized inside the paragraph as `<span data-entity-type="team" data-entity-id="qa">@Quality assurance</span>`. Typing the same label manually produces plain text. Editing within a selected mention in the draft drops its identity.

## Artifact links

Inject an `artifactProvider` with `search(query, { topicId, types, limit, signal })`. Return an array or promise of `{url, title, type}` records. The query is the text after `[[`, including spaces. The panel passes the registered type names, aborts superseded searches and ignores unsupported types. Use HTTP(S) or root-relative resource URLs.

Extensions register each type's label, text icon, foreground and background. A host can also supply the same definitions in `options.artifactTypes`. The example uses a small local catalog. Replace it with a search adapter for your application's resources.

```js
import { createArtifactProvider, createDiscussions } from "./embedded-discussions.mjs";

const app = createDiscussions({
  artifactProvider: createArtifactProvider([
    { type: "brief", title: "Launch plan", url: "/briefs/launch" }
  ]),
  extensions: [
    api => api.registerArtifactType("brief", {
      label: "Brief", icon: "◆", color: "#2151af", background: "#edf3ff"
    })
  ]
});
```

Choosing a result inserts `[[Launch plan]]` in the draft. Sending produces an anchor in the paragraph with `href`, `data-artifact-type` and the title. Presentation comes from the active extension at render time. After unregistering a type, existing links remain readable and clickable. The panel does not fetch the resource when displaying a link.

## Events and extensions

```js
const off = discussion.on("*", ({ sequence, type, detail, state }) => {
  console.log(sequence, type, detail, state.path);
});
const stop = discussion.subscribe(state => console.log(state.revision));
const remove = discussion.registerCommand("welcome", app => app.send("Welcome!"));
// Call off(), stop(), remove() and unregister() to disconnect individually.
```

`subscribe` immediately delivers the current state and then every event snapshot. `on(name, fn)` accepts a specific event, `*` or `onChange`. Named hooks in `options.hooks` receive the detail object. `hooks.onChange` receives the entire event and `options.onEvent` receives the name and detail. Listeners run synchronously. Emissions from inside listeners queue behind the current event. Errors go to `options.onError`.

| Area | Events |
| --- | --- |
| Messages | onMessageCreate, onMessageEdit, onMessageDelete, onReactionToggle, onReplyCreate, onBroadcastCreate |
| Topics | onRootTopicChange, onSelectionChange, onTopicCreate, onTopicRename, onTopicOpen, onTopicClose, onTopicResolve, onThreadOpen, onThreadClose, onThreadResolve |
| Composer and widgets | onMenuOpen, onEntityTargetSelect, onArtifactSelect, onWidgetSelect, onWidgetCancel, onRichObjectPaste, onRichObjectAction, onExtensionChange, onCommand |
| Lifecycle | onMount, onDestroy |
| Attachments | onAttachmentAdd, onAttachmentRemove |
| Optional review tools | onAnchorSelect, onRecordingStart, onRecordingStop, onDiarizationComplete, onSpeakerRename, onSegmentClick |

The standalone module also emits legacy onThreadOpen, onThreadClose, onThreadResolve and onReplyCreate notifications for existing listeners. All navigation and posts use topics.

Use `discussion.use(install)` or pass an `extensions` array. Installers receive the controller and may return a cleanup function. Invoke registered commands with `run(name, ...args)`. The slash menu passes the current draft as the first argument after the controller. Pass `{menu:false}` as the third registration argument for commands intended only for programmatic use. See the [workbench extensions](tests/workbench.mjs).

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
