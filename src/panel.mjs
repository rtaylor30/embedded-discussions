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
export function mountPanel(host, api, { pageSize = 50, onError = console.error } = {}) {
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
