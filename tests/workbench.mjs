import { createArtifactProvider, createEntityTargetProvider, paragraph, componentContent, createDiscussions, InMemoryStorageAdapter } from "../dist/embedded-discussions.mjs";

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

function chartEditor({ document, root, draft, data, updateData }) {
  const field = document.createElement("textarea");
  field.setAttribute("aria-label","Chart rows");
  field.placeholder = "One label and percentage per line";
  field.value = data?.map(pair => pair.join(", ")).join("\n") ?? (draft.trim() || "Baseline, 58\nPilot, 89");
  const hint = node("small","Enter one label and a number from 0 to 100 per line, separated by a comma.");
  field.oninput = () => {
    const rows = field.value.trim().split("\n").map(line => line.split(",").map(part => part.trim()));
    const valid = rows.every(([label, value, extra]) => label && value && extra === undefined && Number(value) >= 0 && Number(value) <= 100);
    field.setAttribute("aria-invalid",String(!valid));
    updateData(valid ? rows.map(([label,value]) => [label,Number(value)]) : null, "Onboarding by cohort");
  };
  root.append(field, hint);
  field.oninput();
}

function flowEditor({ document, root, draft, data, updateData }) {
  const field = document.createElement("textarea");
  field.setAttribute("aria-label","Diagram steps");
  field.placeholder = "One step per line";
  field.value = data?.join("\n") ?? (draft.trim() || "Start\nReview\nDone");
  field.oninput = () => {
    const steps = field.value.split("\n").map(s => s.trim()).filter(Boolean);
    updateData(steps.length ? steps : null, steps.join(" → "));
  };
  root.append(field);
  field.oninput();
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
  const launch = { id:"launch", title:"Launch room", messageIds:messages.map(m => m.id) };
  const design = [
    [2,paragraph("I sketched a simpler way to save a color palette. Can we walk through it before the design review?")],
    [1,componentContent("ed-flow",["Pick colors","Name palette","Save","Share"],"Palette workflow")],
    [0,paragraph("Could we make sharing optional? I often save a few variations before I show anyone.")],
    [3,"<p>Good idea. Let’s keep the confirmation small and put <strong>Share</strong> next to the palette name.</p>"],
    [1,componentContent("ed-checklist",{"Prototype the save action":true,"Check keyboard navigation":false,"Test the share link":false},"Design review tasks")],
    [2,paragraph("I’ll bring two versions to our next session.")]
  ].map(([person,content],index) => ({
    id:"design-" + index, author:people[person], content,
    createdAt:new Date(Date.UTC(2025,4,6,15,index*3)).toISOString()
  }));
  return {
    rootId:launch.id,
    topics:[launch,{id:"design",title:"Design studio",messageIds:design.map(m => m.id)}],
    messages:[...messages,...design]
  };
}

const rootLinks = [...document.querySelectorAll("#roots a")];
function updateLinks() {
  const {rootTopicId} = api.getState();
  for (const link of rootLinks) {
    const topic = api.topic(link.dataset.root);
    link.querySelector("span").textContent = topic.title ?? "Anonymous topic";
    link.setAttribute("aria-current",topic.id === rootTopicId ? "page" : "false");
    link.title = topic.parentId ? "Open as root from " + (api.topic(topic.parentId).title ?? "an anonymous topic")
      : "Open as root";
  }
}
function followLink() {
  const id = location.hash.slice("#topic/".length);
  const target = location.hash.startsWith("#topic/") && storage.getTopic(id) ? id : storage.rootId;
  if (location.hash !== "#topic/" + target) history.replaceState(null,"","#topic/" + target);
  api.setRootTopic(target);
}
window.addEventListener("hashchange",followLink);
for (const link of rootLinks) {
  link.onclick = event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    api.setRootTopic(link.dataset.root);
  };
}

function load(size = 0) {
  api?.destroy();
  log.length = 0;
  output.replaceChildren();
  started = performance.now();
  const initial = seed(size);
  storage = new InMemoryStorageAdapter(initial);
  const key = i => "m" + (size+i);
  const entityTargetProvider = createEntityTargetProvider([
    ...people.map(person => ({type:"person",id:person.id,label:person.name})),
    {type:"team",id:"qa",label:"Quality assurance"},
    {type:"project",id:"launch",label:"Launch room"},
    {type:"task",id:"42",label:"Invite accessibility"},
    {type:"milestone",id:"42",label:"Pilot launch"}
  ]);
  const artifactProvider = createArtifactProvider([
    {type:"source",title:"Composer source",url:"/src/composer.mjs"},
    {type:"source",title:"Topic model",url:"/src/model.mjs"},
    {type:"bundle",title:"Discussion bundle",url:"/dist/embedded-discussions.mjs"}
  ]);
  function resources(app) {
    const source = app.registerArtifactType("source",{label:"Source file",icon:"⌘",color:"#2151af",background:"#edf3ff"});
    const bundle = app.registerArtifactType("bundle",{label:"Build",icon:"◆",color:"#03674b",background:"#e5f8ee"});
    return () => { source(); bundle(); };
  }
  // Stable IDs make the sample links work in a fresh tab and after Reset.
  const sampleTopics = ["accessibility-review","keyboard-path"];
  const ids = kind => kind === "topic" && sampleTopics.length ? sampleTopics.shift() : kind + "-" + crypto.randomUUID();
  api = createDiscussions({ storage, ids, entityTargetProvider, artifactProvider, extensions:[resources], currentUser: people[0], components: {
      "ed-chart":{label:"Bar chart", NewView:chartEditor, LiveView:chart},
      "ed-flow":{label:"Flow diagram", NewView:flowEditor, LiveView:FlowDiagram}
    }, pageSize:40 });
  api.registerCommand("welcome", app => app.send("Welcome to " + (app.topic().title ?? "the discussion") + "!"));
  api.on("*", event => {
    log.unshift({ ...event, time:new Date().toLocaleTimeString() });
    if (log.length > 150) log.pop();
    if (tab === "Events") appendEvent(log[0]);
    else if (tab === "Storage") showStorage();
  });
  api.createTopic("Accessibility review",[7,5,3,6,4].map(key));
  api.createTopic([key(4),key(5)]);
  api.back();
  api.send({ content:componentContent("ed-checklist",{"Check focus order":true,"Test screen reader":false},"Release checks") });
  api.back();
  api.on("onRootTopicChange",({state}) => {
    const fragment = "#topic/" + state.rootTopicId;
    if (location.hash !== fragment) history.pushState(null,"",fragment);
    updateLinks();
  });
  api.on("onTopicRename",updateLinks);
  api.on("onTopicCreate",updateLinks);
  followLink();
  updateLinks();
  api.mount(host);
  const elapsed = Math.round(performance.now() - started);
  byId("stats").textContent = initial.messages.length.toLocaleString() + " seed messages · " + elapsed + " ms to mount";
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
    ...["index","content","attachments","artifacts","targets","composer","discussions","events","review","model","topics","storage","message_html","panel","styles"].map(key => "src/"+key+".mjs"),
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
byId("stress").onclick = () => {
  history.replaceState(null,"","#topic/launch");
  load(9984);
};
byId("reset").onclick = () => load();
load();
