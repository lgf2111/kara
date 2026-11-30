import { afterEach, describe, expect, it, vi } from 'vitest';

describe('separator worker close', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
    vi.doUnmock('../src/separation/engine.ts');
  });

  it('waits for initialization and releases a runner created during close once', async () => {
    let resolveRunner!: (runner: { release: () => Promise<void> }) => void;
    const release = vi.fn(async () => undefined);
    const close = vi.fn();
    let listener: ((event: MessageEvent) => void) | undefined;
    const scope = {
      addEventListener: (_type: string, callback: (event: MessageEvent) => void) => { listener = callback; },
      postMessage: vi.fn(),
      close,
    };
    vi.stubGlobal('self', scope);
    vi.doMock('../src/separation/engine.ts', () => ({
      probeGpu: async () => null,
      decideBackend: () => ({ backend: 'wasm', reason: 'test' }),
      createSegmentRunner: () => new Promise((resolve) => { resolveRunner = resolve; }),
      createStreamingSeparator: () => ({ plan: { segment: 1, stride: 1 }, push: async () => undefined, flush: async () => undefined, latency: () => ({ computeMs: 0 }) }),
    }));
    await import('../src/separation/separator.worker.ts');
    listener?.({ data: { type: 'init', weightsBase: '', runtimePath: '', sampleRate: 44_100 } } as MessageEvent);
    listener?.({ data: { type: 'close' } } as MessageEvent);
    while (resolveRunner === undefined) await new Promise((resolve) => setTimeout(resolve, 0));
    resolveRunner({ release });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(release).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });
});
