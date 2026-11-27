import type { WsEvent } from '@paddock/shared';

export type EventListener = (event: WsEvent) => void;

/** Fan-out of server events to WebSocket clients and tests. */
export class EventBus {
  private readonly listeners = new Set<EventListener>();

  on(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event: WsEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // A broken listener must not break the call that emitted the event.
      }
    }
  }
}
