/**
 * The slice of `signalsmith-stretch` this extension uses.
 *
 * The package ships a browser module and a WASM worklet but no TypeScript
 * declarations. This is deliberately narrower than its API: the player only
 * needs to start the node, ask how far behind it is, and change the key.
 */
declare module 'signalsmith-stretch' {
  export interface StretchSchedule {
    /** Audio-context time the change should be heard at. */
    output?: number;
    active?: boolean;
    /** Where in the loaded buffers to read from, in seconds. */
    input?: number;
    /** Playback rate; 1 is the recording's own speed. */
    rate?: number;
    semitones?: number;
    tonalityHz?: number;
    formantSemitones?: number;
    formantCompensation?: boolean;
    formantBaseHz?: number;
  }

  export interface StretchConfiguration {
    blockMs?: number;
    intervalMs?: number;
    splitComputation?: boolean;
    preset?: 'default' | 'cheaper';
  }

  export interface StretchNode extends AudioWorkletNode {
    /** Where playback has reached in the input buffers, in seconds. */
    readonly inputTime: number;
    schedule(change: StretchSchedule): Promise<void>;
    /** Load sample buffers for the node to read, one per channel. */
    addBuffers(buffers: readonly Float32Array[]): Promise<number>;
    /** Forget every loaded buffer. */
    dropBuffers(): Promise<void>;
    start(when?: number): Promise<void>;
    stop(when?: number): Promise<void>;
    /** The node's own delay, in seconds. */
    latency(): Promise<number>;
    configure(options: StretchConfiguration): Promise<void>;
  }

  export interface StretchFactory {
    (context: AudioContext, options?: AudioWorkletNodeOptions): Promise<StretchNode>;
    /**
     * A packed worklet module to load instead of building one from a Blob.
     * Extension pages cannot load Blob scripts under the default CSP.
     */
    moduleUrl?: string;
  }

  const stretch: StretchFactory;
  export default stretch;
}
