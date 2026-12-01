import type { StreamEvent } from '../../shared/types.ts';

type Listener = (ev: StreamEvent) => void;
type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;
export type EventBody = DistributiveOmit<StreamEvent, 'seq'>;

/**
 * Bus de eventos del WebSocket. `seq` es creciente incluso entre reinicios
 * (arranca en Date.now()*1000), así un cliente con `since` viejo recibe el buffer entero.
 */
class Bus {
  private seq = Date.now() * 1000;
  private buf: StreamEvent[] = [];
  private max = 5000;
  private listeners = new Set<Listener>();

  publish(body: EventBody): StreamEvent {
    const ev = { ...body, seq: ++this.seq } as StreamEvent;
    this.buf.push(ev);
    if (this.buf.length > this.max) this.buf.splice(0, this.buf.length - this.max);
    for (const l of this.listeners) { try { l(ev); } catch (e) { console.error('[bus]', e); } }
    return ev;
  }

  since(seq: number): StreamEvent[] {
    if (!seq) return [];
    // búsqueda lineal desde el final: el buffer es pequeño
    let i = this.buf.length;
    while (i > 0 && this.buf[i - 1].seq > seq) i--;
    return this.buf.slice(i);
  }

  current() { return this.seq; }

  on(l: Listener) { this.listeners.add(l); return () => this.listeners.delete(l); }
}

export const bus = new Bus();
