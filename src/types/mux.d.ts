declare module 'mux.js' {
  interface TransmuxerSegment {
    type?: string;
    initSegment?: Uint8Array;
    data?: Uint8Array;
  }

  class Transmuxer {
    constructor(options?: {
      keepOriginalTimestamps?: boolean;
      remux?: boolean;
      baseMediaDecodeTime?: number;
    });
    setBaseMediaDecodeTime(time: number): void;
    on(event: 'data' | 'done', listener: (segment: TransmuxerSegment) => void): void;
    off(event: 'data' | 'done', listener: (segment: TransmuxerSegment) => void): void;
    push(bytes: Uint8Array): void;
    flush(): void;
    dispose(): void;
  }

  const muxjs: {
    mp4: {
      Transmuxer: typeof Transmuxer;
    };
  };

  export default muxjs;
}
