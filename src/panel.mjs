import { renderAttachment, stageFiles } from "./attachments.mjs";
import { createEntityTargetProvider } from "./targets.mjs";
import { bindComposer } from "./composer.mjs";
import { paragraph, parseContent, contentText, withComponentState } from "./content.mjs";
import { messageMetadata, mountMessage, richContent } from "./message_html.mjs";
import { styles } from "./styles.mjs";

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
export function mountPanel(host, api, { pageSize = 50, entityTargetProvider, artifactProvider, onError = console.error } = {}) {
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
