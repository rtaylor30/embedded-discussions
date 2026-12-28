import { artifactURL, decorateArtifact } from "./artifacts.mjs";
import { parseContent } from "./content.mjs";

/** @param {any} message */
export function messageMetadata(message) {
  const { id, author, createdAt, updateHistory, type } = message;
  return JSON.stringify({ id, author, date:createdAt, createdAt, updateHistory, type,
    topicId:message.topicId ?? message.topic?.id });
}

/** Rebuild native HTML in an inert document. Unknown components only display their fallback.
 * @param {Document} doc @param {string} content @param {any} [extension]
 * @returns {HTMLElement}
 */
export function richContent(doc, content, extension) {
  const { tag } = parseContent(content);
  const template = doc.createElement("template");
  template.innerHTML = content.trim();
  const source = template.content.firstElementChild;
  if (template.content.childNodes.length !== 1 || source?.localName !== tag) {
    throw new TypeError("Browser parsing changed the content root");
  }
  const custom = tag.includes("-");
  const registry = doc.defaultView?.customElements;
  if (custom && extension?.prototype instanceof doc.defaultView.HTMLElement) {
    if (!registry.get(tag)) registry.define(tag,extension);
    if (registry.get(tag) !== extension) throw new TypeError("Component already defined for " + tag);
  } else if (custom && extension && registry?.get(tag)) {
    throw new TypeError("Use the registered constructor for " + tag);
  }
  function copy(node) {
    const name = node.localName;
    const isComponent = name === tag && custom && extension;
    const element = doc.createElement(name.includes("-") && !isComponent ? "span" : name);
    for (const { name:key, value } of node.attributes) {
      if (/^(on|style$|is$|srcdoc$|form|autofocus$|id$|name$|slot$|data-message$)/i.test(key)) continue;
      if (key === "href" || key === "src") {
        if (!(key === "href" && artifactURL(value)) && !/^(https?:\/\/|mailto:)/i.test(value)) continue;
      } else if (!isComponent && !/^(data-|aria-|title$|lang$|dir$|alt$|datetime$|value$|min$|max$|open$|colspan$|rowspan$)/.test(key)) continue;
      element.setAttribute(key,value);
    }
    if (name === "button") element.type = "button";
    for (const child of node.childNodes) {
      if (child.nodeType === 3) element.append(child.data);
      if (child.nodeType === 1) element.append(copy(child));
    }
    return element;
  }
  return copy(source);
}

/** @param {HTMLElement} host @param {any} message @param {any} extension @param {Record<string,any>} context */
export function mountMessage(host, message, extension, context) {
  const doc = host.ownerDocument;
  const root = richContent(doc,message.content,extension);
  root.setAttribute("data-message",messageMetadata(message));
  function styleLink(link) {
    if (!artifactURL(link.getAttribute("href"))) return;
    const style = context.artifactTypes?.get(link.getAttribute("data-artifact-type"));
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    decorateArtifact(link,style);
  }
  if (message.content.includes("data-artifact-type")) {
    if (root.matches("a[data-artifact-type]")) styleLink(root);
    root.querySelectorAll("a[data-artifact-type]").forEach(styleLink);
  }
  const state = extension && root.getAttribute("data-state");
  const options = { ...context, document:doc, root, message, data:state ? JSON.parse(state) : null };
  let view;
  if (extension) {
    if (extension.prototype instanceof doc.defaultView.HTMLElement) {
      root["discussion"] = options;
    } else {
      root.replaceChildren();
      view = extension(options);
      if (view?.el || view?.nodeType) root.append(view.el ?? view);
    }
  }
  host.append(root);
  return typeof view === "function" ? view : () => view?.destroy?.();
}
