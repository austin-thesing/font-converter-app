import {
  createCompressModule,
  type Woff2EmscriptenModule,
} from "virtual:wawoff2-compress";
import { parseSfnt, type ParsedSfnt } from "./sfnt";

export const WOFF2_SIGNATURE = 0x774f4632; // 'wOF2'
const WOFF2_MIN_HEADER_SIZE = 48;

let modulePromise: Promise<Woff2EmscriptenModule> | null = null;
let operationQueue: Promise<unknown> = Promise.resolve();

function getWoff2Module(): Promise<Woff2EmscriptenModule> {
  if (!modulePromise) {
    modulePromise = new Promise<Woff2EmscriptenModule>((resolve, reject) => {
      const mod: Woff2EmscriptenModule = {
        print: () => {},
        printErr: () => {},
        onRuntimeInitialized: () => resolve(mod),
        onAbort: (reason: unknown) => {
          modulePromise = null;
          reject(
            new Error(
              `WOFF2 WebAssembly runtime aborted: ${String(reason)}`
            )
          );
        },
      };

      try {
        createCompressModule(mod);
      } catch (error) {
        modulePromise = null;
        reject(error);
      }
    });
  }
  return modulePromise;
}

/**
 * Encodes a validated SFNT (TTF/OTF) font into WOFF2 using Google's reference
 * woff2 encoder compiled to WebAssembly (wawoff2).
 * Calls are serialized to avoid concurrent Emscripten heap re-entrancy.
 */
export async function encodeWoff2(
  input: Uint8Array,
  parsedInput?: ParsedSfnt
): Promise<Uint8Array> {
  // Always validate the SFNT structure before handing bytes to C++/WASM.
  if (!parsedInput) {
    parseSfnt(input);
  }

  const run = operationQueue.then(async () => {
    const mod = await getWoff2Module();
    if (typeof mod.compress !== "function") {
      throw new Error("WOFF2 encoder failed to initialize.");
    }

    const result = mod.compress(input);
    if (!result || result.byteLength < WOFF2_MIN_HEADER_SIZE) {
      throw new Error("WOFF2 encoder could not compress this font.");
    }

    const view = new DataView(
      result.buffer,
      result.byteOffset,
      result.byteLength
    );
    if (view.getUint32(0, false) !== WOFF2_SIGNATURE) {
      throw new Error("WOFF2 encoder produced an invalid header.");
    }

    // Copy out of the WASM heap so subsequent compress calls cannot overwrite it.
    return new Uint8Array(result);
  });

  // Keep the queue alive even if one font fails.
  operationQueue = run.catch(() => undefined);

  return run;
}
