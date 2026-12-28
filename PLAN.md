# Project plan

## Features

- Render chronological HTML messages with author, ID, creation date and edit history metadata.
- Support rich text, charts, diagrams and editable widgets with a text fallback and explicit cleanup.
- Promote one or more non-contiguous messages into a title and live first-message preview. Preserve the earliest position, stable timestamp ties and the selected records.
- Open nested topics beside the parent on wide displays and use a back stack on narrow screens. Preserve drafts, allow search and support keyboard navigation.
- Expose commands, state subscriptions, named hooks and an ordered event stream. Keep the storage adapter replaceable.
- Ship one self-contained ESM file and a workbench that can inspect source, events and live storage.

## File responsibilities

| Files | Responsibilities |
| --- | --- |
| src/model.mjs, src/topics.mjs | Immutable Messages, TopicMessages and Topics, stable insertion and ordered partition |
| src/discussions.mjs | Validate commands, coordinate moves, own navigation and extension registration |
| src/storage.mjs | Index messages and topics, commit batches and validate snapshots |
| src/events.mjs, src/review.mjs | Dispatch ordered events and connect optional host services |
| src/message_html.mjs | Encode metadata, render limited HTML and manage widget lifecycles |
| src/panel.mjs, src/styles.mjs | Reconcile visible rows by ID, display a second pane and handle input |
| src/index.mjs, build.mjs | Wire defaults and build dist/embedded-discussions.mjs |
| tests/workbench.html, tests/workbench.mjs, tests/serve.mjs | Run the example and live inspectors on localhost |
| tests/discussions.test.mjs | Verify the built public surface and domain behavior |

## Architecture and checks

- Keep the model and move algorithm pure. The controller depends on storage, time and ID contracts. The browser panel and extensions call the controller. The entry point wires the concrete memory adapter and browser defaults.
- Prepare a move before committing. Selecting D then B in A B C D must leave A →T C, with B D in T. Moving a pointer must reparent its child. Reject stale or mixed selections without partially writing.
- Publish immutable state with each event. Separate renderer teardown from extension teardown. Verify disposal, listener errors and nested event ordering.
- Keep the initial DOM bounded by page size and render at most two topics. Test a 10,000-record history and verify existing widgets remain mounted when unrelated messages change.
- Verify desktop, tablet and phone interaction, live previews, storage restoration, HTML filtering and all inspector tabs. Build twice and compare artifacts. Import the bundle in Node without browser globals.
