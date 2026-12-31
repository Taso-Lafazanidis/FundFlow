import { Engine } from './engine';

// The database runs here so the page never freezes. Requests are answered in order.
const engine = Engine.start();
engine.then(() => postMessage({ ready: true }), error => postMessage({ failed: String(error?.message ?? error) }));

let queue: Promise<unknown> = engine.catch(() => {});
onmessage = ({ data: { id, method, args } }: MessageEvent<{ id: number; method: 'compare' | 'read' | 'rows' | 'review'; args: unknown[] }>) => {
  queue = queue.then(async () => {
    try {
      const run = (await engine)[method] as (...a: unknown[]) => Promise<unknown>;
      postMessage({ id, value: await run.apply(await engine, args) });
    } catch (error) {
      postMessage({ id, error: error instanceof Error ? error.message : String(error) });
    }
  });
};
