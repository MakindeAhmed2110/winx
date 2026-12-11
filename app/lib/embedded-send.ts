type Listener = () => void;

const listeners = new Set<Listener>();

/** Opens the embedded-account send window on the header that is on screen. */
export function openEmbeddedSend() {
  for (const listener of listeners) listener();
}

export function onOpenEmbeddedSend(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
