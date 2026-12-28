import { Attachment, attachmentFromFile } from "./attachments.mjs";
export { Attachment, attachmentFromFile };
export { createArtifactProvider } from "./artifacts.mjs";
export const ArtifactProviderPort = Object.freeze({
  name:"ArtifactProviderPort", methods:Object.freeze(["search"])
});
import { createEntityTargetProvider } from "./targets.mjs";
export { createEntityTargetProvider };
export const EntityTargetProviderPort = Object.freeze({
  name:"EntityTargetProviderPort", methods:Object.freeze(["search"])
});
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
  if (options.artifactProvider != null && typeof options.artifactProvider.search !== "function") {
    throw new TypeError("ArtifactProviderPort requires search(query, options)");
  }
  if (options.entityTargetProvider != null && typeof options.entityTargetProvider.search !== "function") {
    throw new TypeError("EntityTargetProviderPort requires search(query, options)");
  }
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
  for (const [type,style] of Object.entries(options.artifactTypes ?? {})) api.registerArtifactType(type,style);
  for (const install of options.extensions ?? []) api.use(install);
  return Object.freeze(api);
}
