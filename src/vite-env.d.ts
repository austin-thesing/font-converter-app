/// <reference types="vite/client" />

declare module "virtual:wawoff2-compress" {
  export interface Woff2EmscriptenModule {
    compress?: (input: Uint8Array) => Uint8Array | false;
    onRuntimeInitialized?: () => void;
    onAbort?: (reason: unknown) => void;
    print?: (text: string) => void;
    printErr?: (text: string) => void;
  }

  export function createCompressModule(
    module: Woff2EmscriptenModule
  ): Woff2EmscriptenModule;
}
