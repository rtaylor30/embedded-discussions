import { supportedArtifacts, decorateArtifact } from "./artifacts.mjs";
import { uniqueTargets, trackReferences, referenceContent } from "./targets.mjs";
import { componentContent, componentName, componentState, parseContent } from "./content.mjs";

/** @param {string} tag @param {any} definition */
export function defineWidget(tag, definition) {
  componentName(tag);
  if (typeof definition?.NewView !== "function" || typeof definition?.LiveView !== "function") {
    throw new TypeError(tag + " requires both NewView and LiveView");
  }
  return Object.freeze({ ...definition, tag, label: definition.label || tag });
}

/** Two usable defaults, even with no host extensions. */
export const defaultWidgets = Object.freeze({
  "ed-checklist": {
    label: "Checklist",
    NewView({ document, root, draft, data, updateData }) {
      const input = document.createElement("textarea");
      input.placeholder = "One task per line";
      input.setAttribute("aria-label", "Checklist items");
      input.value = data ? Object.keys(data).join("\n") : draft;
      input.oninput = () => {
        const tasks = input.value.split("\n").map(s => s.trim()).filter(Boolean);
        updateData(tasks.length ? Object.fromEntries(tasks.map(t => [t, data?.[t] === true])) : null, tasks.join(" · "));
      };
      root.append(input);
      input.oninput();
    },
    LiveView({ document, root, data, updateData, emit }) {
      for (const [task, done] of Object.entries(data)) {
        const label = document.createElement("label"), box = document.createElement("input");
        label.style.display = "block";
        box.type = "checkbox";
        box.checked = done;
        box.onchange = () => {
          updateData({ ...data, [task]:box.checked });
          emit("checked",task);
        };
        label.append(box, " " + task);
        root.append(label);
      }
    }
  },
  "ed-code": {
    label: "Code snippet",
    NewView({ document, root, draft, data, updateData }) {
      const input = document.createElement("textarea");
      input.placeholder = "Paste or type code";
      input.setAttribute("aria-label", "Code snippet");
      input.value = data?.code ?? draft;
      input.oninput = () => updateData(input.value.trim() ? { code:input.value } : null, input.value);
      root.append(input);
      input.oninput();
    },
    LiveView({ document, data }) {
      const pre = document.createElement("pre");
      pre.textContent = data.code;
      pre.style.whiteSpace = "pre-wrap";
      return pre;
    }
  }
});

let menuSerial = 0;

/** The owning topic retains state across panel re-mounts. Only the final HTML crosses the send boundary.
 * @param {HTMLTextAreaElement} field @param {any} options
 */
export function bindComposer(field, { state, widgets, commands, emit, changed, entityTargetProvider, artifactProvider, artifactTypes, topicId, onError = console.error }) {
  const doc = field.ownerDocument;
  const menu = doc.createElement("div"), editor = doc.createElement("div");
  menu.className = "dc-menu";
  menu.id = "discussion-menu-" + ++menuSerial;
  menu.setAttribute("role","listbox");
  editor.className = "dc-editor";
  menu.hidden = editor.hidden = true;
  field.before(menu, editor);
  field.setAttribute("aria-haspopup","listbox");
  field.setAttribute("aria-controls",menu.id);
  field.setAttribute("aria-expanded","false");
  let entries = [], current = 0, dispose, token, destroyed = false;

  let request;
  trackReferences(state,field.value);
  function close() {
    request?.abort();
    request = null;
    menu.hidden = true;
    menu.replaceChildren();
    field.setAttribute("aria-expanded","false");
    field.removeAttribute("aria-activedescendant");
    entries = [];
  }
  function select(index) {
    if (!entries.length) return;
    current = (index + entries.length) % entries.length;
    const buttons = menu.querySelectorAll("button");
    buttons.forEach((button,i) => button.setAttribute("aria-selected",String(i === current)));
    field.setAttribute("aria-activedescendant",buttons[current].id);
    buttons[current].scrollIntoView({ block:"nearest" });
  }
  function reset() {
    dispose?.();
    dispose = null;
    delete state.tag;
    delete state.content;
    editor.replaceChildren();
    editor.hidden = true;
    field.hidden = false;
    changed();
  }
  function cancel() {
    const tag = state.tag;
    reset();
    field.focus();
    emit("onWidgetCancel",{tag});
  }
  function edit(widget, focus) {
    state.tag = widget.tag;
    editor.hidden = false;
    field.hidden = true;
    const header = doc.createElement("div"), root = doc.createElement("div"), back = doc.createElement("button");
    header.className = "dc-widget-title";
    back.type = "button";
    back.textContent = "Cancel";
    back.onclick = cancel;
    header.append(widget.label, back);
    editor.replaceChildren(header,root);
    function setContent(value) {
      if (destroyed || state.tag !== widget.tag) return;
      if (value != null && parseContent(value).tag !== widget.tag) throw new TypeError("Expected " + widget.tag);
      state.content = value;
      changed();
    }
    const context = {
      document:doc, root, draft:field.value, content:state.content, cancel, setContent,
      data:state.content ? componentState(state.content) : null,
      updateData(data, fallback = widget.label) {
        setContent(data == null ? null : componentContent(widget.tag, data, fallback));
      }
    };
    try {
      const View = widget.NewView;
      if (View.prototype instanceof doc.defaultView.HTMLElement) {
        const name = widget.tag + "-new";
        const registry = doc.defaultView.customElements;
        if (!registry.get(name)) registry.define(name, View);
        if (registry.get(name) !== View) throw new TypeError("Conflicting NewView for " + widget.tag);
        const element = doc.createElement(name);
        element["discussion"] = { ...context, root:element };
        root.append(element);
      } else {
        const view = View(context);
        if (view?.el || view?.nodeType) root.append(view.el ?? view);
        dispose = typeof view === "function" ? view : () => view?.destroy?.();
      }
      changed();
      if (focus) {
        /** @type {HTMLElement} */ (root.querySelector("textarea,input,select,button,[tabindex]") ?? back).focus();
        emit("onWidgetSelect",{tag:widget.tag});
      }
    } catch (error) { reset(); onError(error); }
  }
  function choose(entry) {
    close();
    const { start,end } = token;
    const replacement = entry.artifact ? "[[" + entry.artifact.title + "]] "
      : entry.target ? "@" + entry.target.label + " " : "";
    field.setRangeText(replacement,start,end,"end");
    field.dispatchEvent(new doc.defaultView.Event("input",{bubbles:true}));
    close();
    if (entry.artifact) {
      (state.references ??= []).push({start, end:start+replacement.length-1, artifact:entry.artifact});
      emit("onArtifactSelect",{topicId, artifact:entry.artifact});
      field.focus();
    } else if (entry.target) {
      (state.references ??= []).push({start, end:start+replacement.length-1, target:entry.target});
      emit("onEntityTargetSelect",{topicId,target:entry.target});
      field.focus();
    } else if (entry.tag) edit(entry,true);
    else {
      try { Promise.resolve(entry.run(field.value)).catch(onError); }
      catch (error) { onError(error); }
    }
  }
  function show() {
    trackReferences(state,field.value);
    const end = field.selectionStart;
    const before = field.value.slice(0,end);
    const match = before.match(/(\[\[)([^\[\]\n]*)$/) ?? before.match(/(?:^|\s)([/>@])([\p{L}\p{N}_.-]*)$/u);
    if (!match || field.hidden || field.selectionEnd !== end) return close();
    const [,trigger,query] = match;
    token = { start:end-query.length-trigger.length, end };
    if (trigger === "@" || trigger === "[[") {
      close();
      const artifact = trigger === "[[";
      if (artifact && !artifactProvider) return;
      const controller = new AbortController();
      request = controller;
      const { signal } = controller;
      const fail = error => { if (!signal.aborted) { close(); onError(error); } };
      const display = rows => {
        if (signal.aborted || destroyed || field.selectionStart !== end) return;
        entries = artifact
          ? supportedArtifacts(rows,artifactTypes()).map(artifact => ({artifact}))
          : uniqueTargets(rows).map(target => ({target}));
        draw(artifact ? "Artifacts" : "Mention a target",trigger);
      };
      try {
        const result = artifact
          ? artifactProvider.search(query,{topicId,limit:10,signal,types:[...artifactTypes().keys()]})
          : entityTargetProvider.search(query,{topicId,limit:10,signal});
        if (result?.then) Promise.resolve(result).then(display).catch(fail);
        else display(result);
      } catch (error) { fail(error); }
      return;
    }
    request?.abort();
    entries = (trigger === "/" ? commands() : widgets()).filter(item =>
      [item.label,item.tag,item.name].some(s => s?.toLowerCase().includes(query.toLowerCase())));
    draw(trigger === "/" ? "Commands" : "Widgets",trigger);
  }
  function draw(type,trigger) {
    if (!entries.length) return close();
    const opening = menu.hidden;
    const title = doc.createElement("strong");
    title.textContent = type;
    menu.replaceChildren(title);
    menu.setAttribute("aria-label",type);
    menu.hidden = false;
    field.setAttribute("aria-expanded","true");
    entries.forEach((entry,i) => {
      const button = doc.createElement("button");
      button.id = menu.id + "-" + i;
      button.type = "button";
      button.tabIndex = -1;
      button.setAttribute("role","option");
      if (entry.artifact) {
        const style = artifactTypes().get(entry.artifact.type);
        const title = doc.createElement("span"), detail = doc.createElement("small");
        title.textContent = entry.artifact.title;
        detail.textContent = style.label;
        decorateArtifact(title,style);
        button.append(title,detail);
      } else if (entry.target) {
        const {label,type,id} = entry.target;
        const detail = doc.createElement("small");
        detail.textContent = type + " · " + id;
        button.append("@" + label,detail);
      } else button.textContent = entry.tag ? entry.label : "/" + entry.name + "   " + entry.label;
      button.onmousedown = e => e.preventDefault();
      button.onclick = () => choose(entry);
      menu.append(button);
    });
    select(0);
    if (opening) emit("onMenuOpen",{type,trigger});
  }
  function keydown(event) {
    if (event.isComposing) return;
    if (menu.hidden && request && event.key === "Escape") close();
    else if (menu.hidden) return;
    else if (event.key === "ArrowDown") select(current+1);
    else if (event.key === "ArrowUp") select(current-1);
    else if (event.key === "Enter" || event.key === "Tab") choose(entries[current]);
    else if (event.key === "Escape") close();
    else { if (["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) close(); return; }
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  function escape(event) {
    if (event.key === "Escape") { event.stopPropagation(); cancel(); }
  }
  field.addEventListener("input",show);
  field.addEventListener("keydown",keydown,true);
  field.addEventListener("blur",close);
  field.addEventListener("click",close);
  editor.addEventListener("keydown",escape);
  if (state.tag) {
    const widget = widgets().find(w => w.tag === state.tag);
    if (widget) edit(widget,false);
    else reset();
  }
  return {
    reset,
    content: () => state.content ?? referenceContent(state,field.value),
    sent() {
      close();
      state.previous = "";
      state.references = [];
      reset();
    },
    refresh() {
      if (state.tag && !widgets().some(w => w.tag === state.tag)) reset();
      if (!menu.hidden) show();
    },
    destroy() {
      destroyed = true;
      close();
      dispose?.();
      field.removeEventListener("input",show);
      field.removeEventListener("keydown",keydown,true);
      field.removeEventListener("blur",close);
      field.removeEventListener("click",close);
      editor.removeEventListener("keydown",escape);
      menu.remove();
      editor.remove();
    }
  };
}
