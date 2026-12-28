import { componentContent, componentState, withComponentState, contentText } from "./content.mjs";
import { required } from "./model.mjs";

/**
 * Optional review tools. The host owns recording permissions, transcription and file URLs.
 * The adapter returns JSON data so a saved topic never depends on a live MediaStream.
 */
export function reviewTools({ audio, attachment } = {}) {
  return api => {
    let recording = null;
    const cleanup = [];
    function command(name, fn) { cleanup.push(api.registerCommand(name, fn, {menu:false})); }
    command("selectAnchor", (app, anchor, messageId) => app.emit("onAnchorSelect", { anchor, messageId }));
    command("selectSegment", (app, messageId, segmentId) => {
      const segment = componentState(app.message(messageId).content).segments.find(s => s.id === segmentId);
      if (!segment) throw new RangeError("Unknown segment");
      app.emit("onSegmentClick", { messageId, segment });
    });
    command("renameSpeaker", (app, messageId, speakerId, name) => {
      const data = componentState(app.message(messageId).content);
      const nextName = required(name, "speaker name");
      if (!data.segments.some(s => s.speakerId === speakerId)) throw new RangeError("Unknown speaker");
      const segments = data.segments.map(s => s.speakerId === speakerId ? { ...s, speakerName: nextName } : s);
      app.edit(messageId, { content:withComponentState(app.message(messageId).content, { ...data, segments }) });
      app.emit("onSpeakerRename", { messageId, speakerId, nextName });
    });
    if (attachment) command("attach", async (app, file) => {
      const topicId = app.topic().id;
      const result = await attachment(file);
      const message = app.send(result, topicId);
      app.emit("onAttachmentAdd", { topicId, message });
      return message;
    });
    if (audio) {
      for (const method of ["start","stop","cancel"]) {
        if (typeof audio[method] !== "function") throw new TypeError("Missing audio." + method);
      }
      command("startRecording", async app => {
        if (recording) throw new Error("Already recording");
        const session = { topicId: app.topic().id, ready: false };
        recording = session;
        try {
          await audio.start();
          if (recording !== session) return;
          session.ready = true;
          app.emit("onRecordingStart", { topicId: session.topicId });
        } catch (error) { recording = null; throw error; }
      });
      command("stopRecording", async app => {
        const session = recording;
        if (!session?.ready) throw new Error("No active recording");
        session.ready = false;
        const { topicId } = session;
        try {
          const data = await audio.stop();
          if (recording !== session) return;
          app.emit("onRecordingStop", { topicId, durationMs: data.durationMs });
          const message = app.send({ content:componentContent("ed-voice",data,"Voice note") }, topicId);
          if (data.segments) app.emit("onDiarizationComplete", { topicId, message, segments: componentState(message.content).segments });
          return message;
        } finally { recording = null; }
      });
    }
    if (!api.renderer("ed-voice")) cleanup.push(api.registerComponent("ed-voice", {
      label:"Voice note",
      NewView({ root, document, updateData }) {
        const file = document.createElement("input");
        file.type = "file";
        file.accept = "audio/*";
        file.setAttribute("aria-label","Choose audio");
        const reader = new document.defaultView.FileReader();
        file.onchange = () => {
          reader.abort();
          updateData(null);
          const clip = file.files[0];
          if (!clip?.type.startsWith("audio/")) return;
          reader.onload = () => updateData({url:reader.result},clip.name);
          reader.readAsDataURL(clip);
        };
        root.append(file);
        return () => reader.abort();
      },
      LiveView({ root, document, data, message }) {
        if (typeof data?.url === "string" && /^(https:\/\/|blob:|data:audio\/)/i.test(data.url)) {
          const player = document.createElement("audio");
          player.controls = true;
          player.preload = "none";
          player.style.maxWidth = "100%";
          player.src = data.url;
          root.append(player);
        }
        if (Array.isArray(data?.segments)) {
          for (const segment of data.segments) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.textContent = segment.speakerName + " · " + segment.text;
            btn.onclick = () => api.run("selectSegment",message.id,segment.id);
            root.append(btn);
          }
        }
        if (!root.childNodes.length) root.textContent = contentText(message.content);
      }
    }));
    return () => {
      if (recording) { recording = null; audio.cancel(); }
      for (const off of cleanup) off();
    };
  };
}
