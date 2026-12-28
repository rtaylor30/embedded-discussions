/** Serialized attachment records survive export and restore without live File objects. */
export class Attachment {
  constructor({name, url, type = "application/octet-stream", size = null}) {
    if (typeof name !== "string" || !name.trim()) throw new TypeError("Attachment needs a filename");
    if (typeof type !== "string" || (size !== null && (!Number.isSafeInteger(size) || size < 0))) {
      throw new TypeError("Invalid attachment metadata");
    }
    if (typeof url !== "string" || !/^(?:https?:\/\/|\/(?![\/\\])|blob:|data:[\w.+/-]+;base64,)/i.test(url)) {
      throw new TypeError("Invalid attachment URL");
    }
    this.name = name.trim();
    this.url = url;
    this.type = type.toLowerCase();
    this.size = size;
    Object.freeze(this);
  }
}

/** Local default for pasted files and generated screenshots. Hosts may supply hosted URLs instead. */
export function attachmentFromFile(file, name = file.name || "attachment") {
  const type = file.type?.split(";")[0] || "application/octet-stream";
  if (typeof FileReader !== "undefined") {
    return new Promise((resolve,reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        try { resolve(new Attachment({name,type,size:file.size,url:reader.result})); }
        catch (error) { reject(error); }
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file.slice(0,file.size,type));
    });
  }
  return file.arrayBuffer().then(buffer => {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let i=0;i<bytes.length;i+=32768) binary += String.fromCharCode(...bytes.subarray(i,i+32768));
    return new Attachment({name,type,size:file.size,url:"data:"+type+";base64,"+btoa(binary)});
  });
}

function isPhoto(file) {
  return /^image\/(png|jpe?g|webp|gif|avif|bmp)$/i.test(file.type);
}

export function renderAttachment(doc, file) {
  const card = doc.createElement("div");
  card.className = "ed-file";
  const link = doc.createElement("a");
  link.href = file.url;
  link.download = file.name;
  link.rel = "noopener noreferrer";
  link.textContent = "↓ " + file.name + (file.size == null ? "" : " · " + (file.size < 1024 ? file.size + " B" : Math.ceil(file.size/1024) + " KB"));
  if (isPhoto(file)) {
    const preview = doc.createElement("button");
    preview.type = "button";
    preview.setAttribute("aria-label","Preview " + file.name);
    const image = doc.createElement("img");
    image.src = file.url;
    image.alt = file.name;
    image.loading = "lazy";
    preview.append(image);
    preview.onclick = () => {
      const dialog = doc.createElement("dialog");
      dialog.className = "ed-photo-dialog";
      dialog.setAttribute("aria-label",file.name);
      const close = doc.createElement("button");
      close.type = "button";
      close.textContent = "Close";
      close.onclick = () => dialog.close();
      dialog.onclick = e => { if (e.target === dialog) dialog.close(); };
      dialog.onclose = () => dialog.remove();
      dialog.append(close,image.cloneNode(),link.cloneNode(true));
      card.append(dialog);
      dialog.showModal();
    };
    card.append(preview);
  }
  card.append(link);
  return card;
}

/** A draft remains associated with its topic while reads finish, even if the panel is unmounted. */
export function stageFiles(files, draft, topicId, api, onError) {
  for (const file of files) {
    const item = { name:file.name || "attachment" };
    draft.items.push(item);
    attachmentFromFile(file).then(attachment => {
      if (!draft.items.includes(item)) return;
      item.attachment = attachment;
      draft.redraw?.();
      api.emit("onAttachmentAdd",{topicId,attachment});
    }).catch(error => {
      if (!draft.items.includes(item)) return;
      draft.items.splice(draft.items.indexOf(item),1);
      draft.error = "Could not read " + item.name;
      draft.redraw?.();
      onError(error);
    });
  }
  draft.redraw?.();
}
