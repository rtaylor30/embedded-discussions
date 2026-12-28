/** Instance-local synchronous delivery. Nested events wait for the current listeners. */
export function createEvents(hooks, onEvent, onError) {
  const listeners = new Map(), queue = [];
  let serial = 0, dispatching = false;
  const invoke = (fn, ...args) => {
    try { fn(...args); } catch (error) { onError(error); }
  };
  function on(name, fn) {
    if (typeof fn !== "function") throw new TypeError("Expected listener");
    if (!listeners.has(name)) listeners.set(name, new Set());
    const set = listeners.get(name);
    set.add(fn);
    return () => set.delete(fn);
  }
  function emit(type, detail, state) {
    queue.push(Object.freeze({ type, detail, state, sequence: ++serial }));
    if (dispatching) return;
    dispatching = true;
    try {
      while (queue.length) {
        const event = queue.shift();
        for (const name of new Set([event.type, "onChange", "*"])) {
          for (const fn of [...(listeners.get(name) ?? [])]) invoke(fn, event);
        }
        if (Object.hasOwn(hooks, event.type)) invoke(hooks[event.type], event.detail);
        if (hooks.onChange && event.type !== "onChange") invoke(hooks.onChange, event);
        if (onEvent) invoke(onEvent, event.type, event.detail);
      }
    } finally { dispatching = false; }
  }
  return { on, emit, clear() { listeners.clear(); queue.length = 0; } };
}
