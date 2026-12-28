/** Serialize only the envelope. Widget data and descendants stay out of attributes.
 * @param {any} message
 * @returns {string}
 */
export function messageMetadata(message) {
  const { id, author, createdAt, updateHistory, widget, type } = message;
  return JSON.stringify({ id, author, date: createdAt, createdAt, updateHistory, widget, type,
    topicId: message.topicId ?? message.topic?.id });
}

/** Rebuild a small HTML vocabulary from an inert template. Never attach parsed nodes.
 * @param {Document} doc
 * @param {string} html
 * @returns {DocumentFragment}
 */
export function richContent(doc, html) {
  const template = doc.createElement("template");
  template.innerHTML = html;
  const result = doc.createDocumentFragment();
  const allowed = /^(p|br|b|strong|i|em|u|s|mark|code|pre|blockquote|ul|ol|li|sub|sup|a|span)$/;
  function copy(from, to, depth) {
    for (const node of from.childNodes) {
      if (node.nodeType === 3) to.append(node.data);
      if (node.nodeType !== 1 || depth > 40) continue;
      const tag = node.localName;
      if (/^(script|style|iframe|object|svg|math|template)$/.test(tag)) continue;
      if (!allowed.test(tag)) {
        copy(node, to, depth + 1);
        continue;
      }
      const el = doc.createElement(tag);
      const href = node.getAttribute("href") || "";
      if (tag === "a" && /^(https?:\/\/|mailto:)/i.test(href)) {
        el.href = href;
        el.rel = "noopener noreferrer";
      }
      copy(node, el, depth + 1);
      to.append(el);
    }
  }
  copy(template.content, result, 0);
  return result;
}

/** Mount a trusted extension with a safe HTML/text fallback and explicit teardown.
 * @param {HTMLElement} root
 * @param {any} message
 * @param {any} renderer
 * @param {Record<string, any>} context
 * @returns {() => void}
 */
export function mountMessage(root, message, renderer, context) {
  if (renderer) {
    const view = renderer({ ...context, document: root.ownerDocument, root, message, data: message.data });
    if (view?.el || view?.nodeType) root.append(view.el ?? view);
    return typeof view === "function" ? view : () => view?.destroy?.();
  }
  if (message.html) root.append(richContent(root.ownerDocument, message.html));
  else root.textContent = message.text || message.widget;
  return () => {};
}
