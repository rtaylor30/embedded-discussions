import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as bundle from "../dist/embedded-discussions.mjs";
import * as source from "../src/index.mjs";
const { paragraph, componentContent, componentState, createDiscussions, InMemoryStorageAdapter, Message, TopicMessage, messageMetadata, reviewTools } = bundle;
const currentUser = { id:"test", name:'Jo "Lee" & Co.' };
const date = "2025-01-01T00:00:00.000Z";
function setup(options = {}) {
  let next = 0;
  return createDiscussions({ currentUser, ids: kind => kind + ++next, clock: () => date, ...options });
}

test("build and source expose the same API without DOM globals or imports", async () => {
  const code = await readFile(new URL("../dist/embedded-discussions.mjs",import.meta.url),"utf8");
  assert.doesNotMatch(code,/^\s*import\b|\bimport\s*\(/m);
  assert.deepEqual(Object.keys(bundle).sort(),Object.keys(source).sort());
  assert.equal(source.createDiscussions().topic().title,null);
});

test("chronological order, nonadjacent selection, ties, atomic reparenting and round trip", () => {
  const app = setup();
  for (const id of "bcda") app.send({ id, content:paragraph(id), createdAt:id === "a" ? "2024-01-01" : date });
  assert.deepEqual(app.topic().messageIds,["a","b","c","d"]);
  const original = app.message("b");
  app.select("d");
  app.select("b");
  const events = [];
  app.on("*",event => events.push(event));
  const child = app.createTopic("Subtopic");
  const root = app.topic("root");
  const pointer = app.message(root.messageIds[1]);
  assert.ok(pointer instanceof TopicMessage);
  assert.equal(pointer.createdAt,original.createdAt);
  assert.equal(pointer.topicId,child.id);
  assert.deepEqual(root.messageIds,["a",pointer.id,"c"]);
  assert.deepEqual(child.messageIds,["b","d"]);
  assert.equal(app.message("b"),original);
  assert.deepEqual(events.map(e=>e.type),["onTopicCreate","onTopicOpen","onThreadOpen"]);
  assert.equal(new Set(events.map(e=>e.state.revision)).size,1);
  assert.equal(events[0].state.topicId,child.id);
  app.back();
  const wrapper = app.createTopic("Group",[pointer.id,"c"]);
  assert.equal(app.topic(child.id).parentId,wrapper.id);
  app.openTopic(child.id);
  assert.deepEqual(app.getState().path,["root",wrapper.id,child.id]);
  app.edit("b","New");
  const data = JSON.parse(JSON.stringify(app.storage.exportData()));
  const restored = setup({ storage:new InMemoryStorageAdapter(data) });
  restored.openTopic(child.id);
  assert.deepEqual(restored.getState().path,app.getState().path);
  assert.equal(restored.message("b").content,"<p>New</p>");
  assert.deepEqual(JSON.parse(messageMetadata(restored.message("b"))).updateHistory,[date]);
  assert.equal(restored.message("b").author.name,currentUser.name);
});

test("refused commands and failed commits leave data, selection and events alone", () => {
  const app = setup();
  app.send({id:"a",content:"<p>ok</p>"});
  app.select("a");
  let count = 0;
  app.on("*", () => count++);
  const before = app.getState();
  for (const ids of [[],["a","a"],["x"]]) assert.throws(()=>app.createTopic("Topic",ids));
  assert.throws(()=>app.createTopic(123));
  assert.throws(()=>app.send({id:"a", content:paragraph("no")}));
  assert.throws(()=>app.send({createdAt:"invalid",content:paragraph("no")}));
  assert.throws(()=>app.storage.commit({revision:-1}));
  app.storage.commit = () => { throw new Error("Write failed"); };
  assert.throws(()=>app.createTopic("ok"),/Write failed/);
  assert.deepEqual(app.getState(),before);
  assert.equal(count,0);
});

test("widget data is detached, editable and immutable, with chronological history", () => {
  const app = setup();
  const data = { series:[1,2] };
  const row = app.send({content:componentContent("ed-chart",data,"Chart")});
  assert.ok(row instanceof Message);
  data.series.push(3);
  assert.deepEqual(componentState(row.content).series,[1,2]);
  assert.throws(()=>{ row.content = "unsafe"; });
  app.edit(row.id,{content:componentContent("ed-chart",{series:[4]})});
  app.react(row.id);
  assert.equal(app.message(row.id).updateHistory.length,1);
  assert.equal(app.message(row.id).reactions[0].userIds[0],"test");
  app.react(row.id);
  assert.equal(app.message(row.id).reactions.length,0);
  app.remove(row.id);
  assert.throws(()=>app.message(row.id));
});

test("instance-local commands, nested events, error isolation, unsubscribe and disposal", () => {
  const errors=[], snapshots=[], seen=[];
  const app=setup({onError:e=>errors.push(e)});
  const stop=app.subscribe(s=>snapshots.push(s));
  app.on("onMessageCreate",()=>{ throw new Error("listener"); });
  app.on("onMessageCreate",e=>app.react(e.detail.message.id));
  const off=app.on("*",e=>seen.push(e.type));
  app.send("hello");
  assert.deepEqual(seen,["onMessageCreate","onReactionToggle"]);
  assert.equal(errors.length,1);
  assert.deepEqual(snapshots.map(s=>s.revision),[0,1,2]);
  off(); stop();
  let disposed=0;
  app.use(api=>{
    const remove=api.registerComponent("ed-plot",{LiveView(){},NewView(){}});
    api.registerCommand("post",a=>a.send("post"));
    return ()=>{remove();disposed++;};
  });
  app.run("post");
  assert.throws(()=>app.registerComponent("ed-plot",{LiveView(){},NewView(){}}));
  assert.throws(()=>setup().run("post"));
  app.destroy(); app.destroy();
  assert.equal(disposed,1);
  assert.throws(()=>app.send("late"));
  assert.equal(seen.length,2);
});

test("review event hooks and broadcasts work with injected adapters",async()=>{
  const events=[];
  const app=setup({hooks:{onChange:e=>events.push(e.type)},extensions:[reviewTools({
    audio:{start(){},cancel(){},stop:()=>({durationMs:5,segments:[{id:"s",speakerId:"u",text:"note"}]})},
    attachment:file=>({content:paragraph(file.name)})
  })]});
  const first=app.send("hello");
  app.createTopic("Review",[first.id]);
  app.send({content:paragraph("copy"),alsoSendToChannel:true});
  assert.equal(app.topic("root").messageIds.length,2);
  await app.run("attach",{name:"photo"});
  await app.run("startRecording");
  const row=await app.run("stopRecording");
  app.run("renameSpeaker",row.id,"u","Jo");
  app.run("selectSegment",row.id,"s");
  app.run("selectAnchor",{frame:3},row.id);
  app.toggleResolved();
  app.back();
  for(const name of ["onReplyCreate","onBroadcastCreate","onRecordingStart","onRecordingStop",
    "onDiarizationComplete","onSpeakerRename","onSegmentClick","onThreadResolve","onTopicResolve","onAnchorSelect",
    "onAttachmentAdd","onThreadOpen","onThreadClose"]) assert.ok(events.includes(name),name);
});

test("invalid snapshots cannot introduce cycles or orphan messages",()=>{
  const row={id:"x",type:"TopicMessage",topicId:"root",author:currentUser,createdAt:date};
  assert.throws(()=>new InMemoryStorageAdapter({messages:[row]}),/hierarchy/);
  assert.throws(()=>new InMemoryStorageAdapter({messages:[row],topics:[{id:"root",title:"Root"}]}),/Detached/);
});

test("10,000 messages, sparse pushdown and live preview record identity",()=>{
  const messages=Array.from({length:10000},(_,i)=>({id:String(i),author:currentUser,content:"<p>message</p>",createdAt:date}));
  const app=setup({seed:{messages}});
  const unchanged=app.message("99");
  const sub=app.createTopic("Sparse",["9999","12","501"]);
  assert.deepEqual(sub.messageIds,["12","501","9999"]);
  assert.equal(app.topic("root").messageIds.length,9998);
  assert.equal(app.message("99"),unchanged);
});

test("cyclic data and failed asynchronous commands are rejected before success events",async()=>{
  const app=setup();
  const data = {};
  data.self=data;
  assert.throws(()=>app.send({content:componentContent("ed-demo",data)}),/circular/i);
  app.registerCommand("fail",async()=>{throw new Error("failed");});
  let count=0;
  app.on("onChange",()=>count++);
  await assert.rejects(app.run("fail"),/failed/);
  assert.equal(count,0);
  app.send("ok");
  assert.equal(count,1);
});

test("anonymous by default, first-message preview, rename and clear without moving anything",()=>{
  const app=setup();
  const m=app.send("1 < 2 & 3");
  const child=app.createTopic([m.id]);
  assert.equal(child.title,null);
  assert.equal(child.anonymous,true);
  assert.deepEqual(child.messageIds,[m.id]);
  assert.equal(m.content,"<p>1 &lt; 2 &amp; 3</p>");
  const pointer=app.message(app.topic("root").messageIds[0]);
  assert.equal(pointer.content,'<button type="button"></button>');
  app.renameTopic("  Math  ");
  assert.equal(app.topic().title,"Math");
  assert.equal(app.topic().anonymous,false);
  app.renameTopic("");
  assert.equal(app.topic().title,null);
  assert.equal(app.message(m.id),m);
});

test("only one content root crosses commands, events and storage",()=>{
  const app=setup(), before=app.getState();
  for (const content of [null,[],{},42,"","bare","<p>unclosed","<b>x</b>extra","<p>a</p><p>b</p>",
    "<ed-test/>","<p><div>split</div></p>",'<ed-demo data-state="bad"></ed-demo>',"<script>bad()</script>","<i><b></i></b>"]) {
    assert.throws(()=>app.send({content}));
  }
  assert.throws(()=>app.send({text:"bad"}));
  assert.deepEqual(app.getState(),before);
  const payload={title:'a > b & "quote" <test>',s:"é"};
  const content=componentContent("ed-chart",payload,"Chart");
  const m=app.send({content});
  assert.deepEqual(componentState(m.content),payload);
  assert.throws(()=>app.edit(m.id,{content:"<p>1</p><div>2</div>"}));
  const old=new InMemoryStorageAdapter({messages:[{author:currentUser,createdAt:date,id:"x",text:"older"}]});
  for (const row of [m,old.getMessage("x"),...app.storage.exportData().messages]) {
    assert.equal(typeof row.content,"string");
    for (const key of ["text","html","widget","data"]) assert.ok(!(key in row));
  }
});

test("both views are mandatory and menu registrations are disposable", () => {
  const app = setup();
  for (const invalid of [()=>{}, {}, {LiveView(){}}, {NewView(){}}]) {
    assert.throws(() => app.registerComponent("ed-custom",invalid), /NewView and LiveView/);
  }
  const views = { label:"Custom", NewView(){}, LiveView(){} };
  const off = app.registerComponent("ed-custom",views);
  assert.equal(app.renderer("ed-custom"),views.LiveView);
  assert.equal(app.widgets().find(w => w.tag === "ed-custom").NewView,views.NewView);
  off();
  assert.equal(app.renderer("ed-custom"),undefined);
  const stop = app.registerCommand("hello",()=>{});
  app.registerCommand("internal",()=>{}, {menu:false});
  assert.deepEqual(app.commandNames(),["hello"]);
  stop();
  assert.deepEqual(app.commandNames(),[]);
});

test("the provider searches labels, IDs and types without merging different kinds", () => {
  const targets = [{type:"person",id:42,label:"Ada"}, {type:"team",id:42,label:"Alpha"}];
  const provider = bundle.createEntityTargetProvider([...targets,targets[0]]);
  assert.deepEqual(provider.search("42").map(t => t.type),["person","team"]);
  assert.equal(provider.search("TEAM")[0].label,"Alpha");
  assert.equal(provider.search("ad")[0].id,"42");
  assert.equal(provider.search("",{limit:1}).length,1);
  assert.throws(()=>setup({entityTargetProvider:{}}),/EntityTargetProviderPort/);
});

test("editing around mentions preserves the chosen target and editing inside removes identity",async()=>{
  const {referenceContent}=await import("../src/targets.mjs");
  const state={previous:"@A & B ",references:[{start:0,end:6,target:{label:"A & B",type:"project",id:'x"1'}}]};
  const content=referenceContent(state,"Hello @A & B ");
  assert.equal(content,'<p>Hello <span data-entity-type="project" data-entity-id="x&quot;1">@A &amp; B</span></p>');
  assert.equal(referenceContent(state,"Hello @A & D "),null);
});

test("artifact types belong to extensions and references serialize without display settings", async () => {
  const {supportedArtifacts}=await import("../src/artifacts.mjs");
  const {referenceContent}=await import("../src/targets.mjs");
  assert.throws(()=>setup({artifactProvider:{}}),/ArtifactProviderPort/);
  const app=setup(), style={icon:"◆",label:"Document",color:"blue"};
  const off=app.registerArtifactType("doc",style);
  const artifact={type:"doc",title:"Plan & review",url:"https://example.org/plan?a=1&b=2"};
  const rows=[artifact,artifact,{...artifact,type:"unknown"},{...artifact,url:"javascript:bad()"}];
  assert.deepEqual(supportedArtifacts(rows,app.artifactTypes()),[artifact]);
  assert.deepEqual(bundle.createArtifactProvider(rows).search("plan",{types:["doc"],limit:1}),[artifact]);
  const draft="[[Plan & review]]";
  const state={previous:draft,references:[{start:0,end:draft.length,artifact}]};
  const content=referenceContent(state,draft);
  assert.equal(content,'<p><a data-artifact-type="doc" href="https://example.org/plan?a=1&amp;b=2">Plan &amp; review</a></p>');
  const row=app.send({content});
  const child=app.createTopic([row.id]);
  assert.equal(app.message(child.messageIds[0]).content,content);
  off();
  assert.deepEqual(supportedArtifacts(rows,app.artifactTypes()),[]);
});

test("any topic can be a view root, including a hotlinked child in another tree", () => {
  const storage = new InMemoryStorageAdapter({rootId:"a", topics:[{id:"a"},{id:"b"}]});
  const app = setup({storage});
  assert.deepEqual(storage.rootIds,["a","b"]);
  const a = app.send("A");
  app.select(a.id);
  app.setRootTopic("b");
  assert.deepEqual(app.getState().selected,[]);
  const b = app.send("B");
  const child = app.createTopic([b.id]);
  const grandchild = app.createTopic([b.id]);
  const revision = storage.revision;
  app.setRootTopic(child.id);
  assert.deepEqual(app.getState().path,[child.id]);
  assert.equal(app.topic().parentId,"b");
  app.openTopic(grandchild.id);
  assert.deepEqual(app.getState().path,[child.id,grandchild.id]);
  app.back();
  assert.equal(app.getState().rootTopicId,child.id);
  const events = [];
  app.on("onRootTopicChange",e=>events.push(e.detail));
  app.back();
  assert.deepEqual(app.getState().path,["b"]);
  assert.equal(events[0].previousRootId,child.id);
  assert.equal(events[0].rootTopicId,"b");
  app.setRootTopic("a");
  assert.deepEqual(app.topic().messageIds,[a.id]);
  assert.throws(()=>app.setRootTopic("missing"),/Unknown topic/);
  assert.equal(app.topic().id,"a");
  assert.equal(storage.revision,revision);
  const snapshot = JSON.parse(JSON.stringify(storage.exportData()));
  const direct = setup({storage:new InMemoryStorageAdapter(snapshot),rootTopicId:grandchild.id});
  assert.deepEqual(direct.getState().path,[grandchild.id]);
  direct.back();
  assert.deepEqual(direct.getState().path,[child.id]);
  direct.back();
  assert.deepEqual(direct.getState().path,["b"]);
  assert.equal(direct.storage.rootId,"a");
});

test("each tree in a multi-root snapshot must have valid ownership", () => {
  const seed = {rootId:"first",topics:[{id:"first"},{id:"second",messageIds:["missing"]}]};
  assert.throws(()=>new InMemoryStorageAdapter(seed),/timeline/);
  assert.throws(()=>new InMemoryStorageAdapter({rootId:"missing",topics:[{id:"a"}]}),/root/);
});

test("file-only messages, edits, topic moves and snapshot restore retain frozen attachments",async()=>{
  const app=setup();
  const attachment=await bundle.attachmentFromFile(new Blob(["Hello"],{type:"text/plain"}),"notes.txt");
  assert.equal(attachment.url,"data:text/plain;base64,SGVsbG8=");
  const row=app.send({attachments:[attachment]});
  assert.equal(row.content,"<p></p>");
  assert.throws(()=>row.attachments.push(attachment));
  app.edit(row.id,"See notes");
  app.createTopic([row.id]);
  const restored = setup({storage:new InMemoryStorageAdapter(JSON.parse(JSON.stringify(app.storage.exportData())))});
  assert.deepEqual(restored.message(row.id).attachments,[attachment]);
  assert.throws(()=>app.send({attachments:[{name:"bad",url:"javascript:void(0)"}]}));
});
