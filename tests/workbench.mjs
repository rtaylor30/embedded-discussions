import { paragraph, componentContent, createDiscussions, InMemoryStorageAdapter } from "../dist/embedded-discussions.mjs";

const byId = id => document.getElementById(id);
const host = byId("host"), output = byId("output"), tools = byId("tools");
let api, storage, tab = "Events", source = "tests/workbench.mjs", started;
const tabs = document.querySelectorAll(".tabs button");
const log = [], cache = new Map();
const people = [
  { id: "alex", name: "Alex Park" }, { id: "maya", name: "Maya Torres" },
  { id: "jo", name: "Jo Wilson" }, { id: "sam", name: "Sam Patel" }
];
const node = (tag, text, cls) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (cls) element.className = cls;
  return element;
};

function chart({data,root}) {
  const box = node("div",undefined,"chart");
  box.append(node("b","Onboarding completion · last 7 days"));
  for (const [label,value] of data) {
    const bar = node("i"), fill = node("span"), line = node("div");
    fill.style.width = value + "%";
    bar.append(fill);
    line.append(node("span",label),bar,node("em",value + "%"));
    box.append(line);
  }
  root.append(box);
}

class FlowDiagram extends HTMLElement {
  connectedCallback() {
    const { data, root } = this.discussion;
    root.replaceChildren();
  const diagram = node("div",undefined,"flow");
  for (const step of data) {
    if (diagram.childNodes.length) diagram.append("→");
    diagram.append(node("b",step));
  }
    root.append(diagram);
  }
}

// A command and an editable message widget share an extension lifecycle.
function checklist(api) {
  const offView = api.registerComponent("ed-checklist", ({ data, root, updateData, emit }) => {
    for (const [label,done] of Object.entries(data)) {
      const line = node("label"), box = node("input");
      line.style.display = "block";
      box.type = "checkbox";
      box.checked = done;
      box.onchange = () => {
        updateData({ ...data, [label]: box.checked });
        emit("checked", label);
      };
      line.append(box," " + label);
      root.append(line);
    }
  });
  const offCommand = api.registerCommand("checklist", (app, data) =>
    app.send({content:componentContent("ed-checklist",data,"Release checks")}));
  return () => { offCommand(); offView(); };
}

function seed(size) {
  const messages = [];
  function add(person, text, extra = {}) {
    const n = messages.length;
    messages.push({ id: "m" + n, author: people[person], content:paragraph(text),
      createdAt:new Date(Date.UTC(2025, 4, 5, 14, 0) + (n-size)*60000).toISOString(), ...extra });
  }
  for (let i=0; i<size; i++) add(i%4, "Test session " + (i+1) + " · " +
    ["Invite sent","Workspace created","Walkthrough finished","Feedback recorded"][i%4]);
  add(1,"", { content:"<p>Morning! We’re reviewing the <strong>new onboarding flow</strong> before Friday’s launch. How did the pilot go?</p>" });
  add(2,"Completion is up. The shorter setup made the biggest difference.");
  add(2,"", {content:componentContent("ed-chart",[["Baseline",58],["Pilot A",74],["Pilot B",89]],"Onboarding by cohort")});
  add(3,"Can we get one last accessibility pass on the invite screen?");
  add(1,"The focus order should follow the same path as the visual layout.");
  add(3,"", {content:componentContent("ed-flow",["Email","Role","Send invite","Done"],"Keyboard path")});
  add(2,"Let's keep the success announcement in a live region.");
  add(0,"I’ll check with a screen reader and post the results here.");
  add(1,"Great. We’ll keep the pilot open until the checks are in.", {reactions:[{emoji:"👍",userIds:["sam","jo"]}]});
  add(0,"I’ll share the final numbers tomorrow morning.");
  return { id:"launch", title:"Launch room", messages };
}

function load(size = 0) {
  api?.destroy();
  log.length = 0;
  output.replaceChildren();
  started = performance.now();
  storage = new InMemoryStorageAdapter(seed(size));
  const key = i => "m" + (size+i);
  api = createDiscussions({ storage, currentUser: people[0], components: { "ed-chart":chart, "ed-flow":FlowDiagram },
    extensions:[checklist], pageSize:40 });
  api.on("*", event => {
    log.unshift({ ...event, time:new Date().toLocaleTimeString() });
    if (log.length > 150) log.pop();
    if (tab === "Events") appendEvent(log[0]);
    else if (tab === "Storage") showStorage();
  });
  api.createTopic("Accessibility review",[7,5,3,6,4].map(key));
  api.createTopic([key(4),key(5)]);
  api.back();
  api.run("checklist",{"Check focus order":true,"Test screen reader":false});
  api.back();
  api.mount(host);
  const elapsed = Math.round(performance.now() - started);
  byId("stats").textContent = (size+10).toLocaleString() + " seed messages · " + elapsed + " ms to mount";
  show();
}

function record(label, data, time, open = false) {
  const details = node("details"), summary = node("summary",label);
  if (time) summary.prepend(node("span",time));
  details.append(summary);
  const render = () => {
    if (details.open && details.childElementCount === 1) details.append(node("pre",JSON.stringify(data,null,2)));
  };
  details.ontoggle = render;
  details.open = open;
  render();
  return details;
}
function appendEvent(event) {
  if (tab !== "Events") return;
  output.prepend(record(event.type, {sequence:event.sequence, ...event.detail},event.time));
  if (output.childElementCount > 150) output.lastChild.remove();
}
function showStorage() {
  const { topics,messages } = storage.exportData();
  const before = output.scrollTop;
  tools.replaceChildren(node("span","InMemoryStorageAdapter"),node("span","rev " + storage.revision));
  const search = node("input");
  search.placeholder = "Filter records by ID";
  search.setAttribute("aria-label",search.placeholder);
  search.style.cssText = "margin:10px 16px;padding:8px;width:calc(100% - 32px)";
  const records = node("div");
  function filter() {
    records.replaceChildren();
    for (const [label, rows] of [["Topics",topics],["Messages",messages]]) {
      const matches = rows.filter(r => r.id.includes(search.value));
      records.append(node("p",label + " · " + matches.length + (matches.length > 100 ? " (last 100 shown)" : "")));
      for (const row of matches.slice(-100)) {
        records.append(record(row.title ?? row.type ?? "Anonymous topic", row, row.id, rows === topics && row.id === api.topic().id && row.messageIds.length < 100));
      }
    }
  }
  search.oninput = filter;
  output.replaceChildren(search,records);
  filter();
  output.scrollTop = before;
}
async function showSource() {
  const select = node("select");
  select.setAttribute("aria-label","Source file");
  for (const name of ["tests/workbench.mjs","tests/workbench.html","build.mjs",
    ...["index","content","discussions","events","review","model","topics","storage","message_html","panel","styles"].map(key => "src/"+key+".mjs"),
    "dist/embedded-discussions.mjs"]) select.append(node("option",name));
  select.value = source;
  select.onchange = () => { source = select.value; showSource(); };
  tools.replaceChildren(select);
  const selected = source;
  const pre = node("pre","Loading…");
  output.replaceChildren(pre);
  try {
    if (!cache.has(selected)) {
      const result = await fetch("../" + selected);
      if (!result.ok) throw new Error(result.statusText);
      cache.set(selected,await result.text());
    }
    pre.textContent = cache.get(selected);
  } catch (error) { pre.textContent = String(error); }
  output.scrollTop = 0;
}
function show() {
  for (const b of tabs) b.setAttribute("aria-pressed", String(b.textContent === tab));
  if (tab === "Storage") return showStorage();
  if (tab === "Source") return showSource();
  const clear = node("button","Clear");
  clear.onclick = () => { log.length = 0; output.replaceChildren(); };
  tools.replaceChildren(node("span","Live events","live"),clear);
  output.replaceChildren();
  for (const item of log.slice().reverse()) appendEvent(item);
  if (output.firstChild) output.firstChild.open = true;
}
for (const b of tabs) b.onclick = () => { tab = b.textContent; show(); };
byId("stress").onclick = () => load(9990);
byId("reset").onclick = () => load();
load();
