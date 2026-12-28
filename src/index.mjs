import { reviewTools } from "./review.mjs";
import { InMemoryStorageAdapter } from "./storage.mjs";
import { createController } from "./discussions.mjs";
import { mountPanel } from "./panel.mjs";

export { InMemoryStorageAdapter, reviewTools };
export { Message, TopicMessage, Topic } from "./model.mjs";
export { paragraph, componentContent, componentState, contentText, parseContent } from "./content.mjs";
export { messageMetadata, richContent } from "./message_html.mjs";

/** Create a headless discussion. Mounting is optional and has no global side effects. */
export function createDiscussions(options = {}) {
  const api = createController({
    clock: () => new Date().toISOString(),
    ids: kind => kind + "-" + globalThis.crypto.randomUUID(),
    currentUser: { id: "me", name: "You" },
    ...options,
    storage: options.storage ?? new InMemoryStorageAdapter(options.seed)
  });
  let unmount;
  const destroy = api.destroy;
  api.mount = host => {
    api.topic();
    unmount?.();
    unmount = mountPanel(host, api, options);
    api.emit("onMount");
    return api;
  };
  api.destroy = () => { unmount?.(); unmount = null; destroy(); };
  for (const [name, renderer] of Object.entries(options.components ?? {})) api.registerComponent(name, renderer);
  for (const install of options.extensions ?? []) api.use(install);
  return Object.freeze(api);
}
