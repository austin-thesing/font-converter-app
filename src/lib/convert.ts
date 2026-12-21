import { FontValidationError, parseSfnt, type ParsedSfnt } from "./sfnt";
import { encodeWoff } from "./woff";
import { encodeWoff2 } from "./woff2";

export type ConversionStage = "validating" | "woff" | "woff2";

export interface FontConversionResult {
  ok: boolean;
  woff: Uint8Array | null;
  woff2: Uint8Array | null;
  woffError: string | null;
  woff2Error: string | null;
  error: string | null;
}

export interface ConvertFontCallbacks {
  onStage?: (stage: ConversionStage) => void;
  onWoffDone?: (woff: Uint8Array | null, error: string | null) => void;
}

export async function convertFontBytes(
  input: Uint8Array,
  callbacks?: ConvertFontCallbacks
): Promise<FontConversionResult> {
  callbacks?.onStage?.("validating");

  let parsed: ParsedSfnt;
  try {
    parsed = parseSfnt(input);
  } catch (err) {
    const message =
      err instanceof FontValidationError || err instanceof Error
        ? err.message
        : "Not a valid TTF or OTF font file.";
    return {
      ok: false,
      woff: null,
      woff2: null,
      woffError: message,
      woff2Error: message,
      error: message,
    };
  }

  callbacks?.onStage?.("woff");
  let woff: Uint8Array | null = null;
  let woffError: string | null = null;
  try {
    const encoded = encodeWoff(input, parsed);
    if (encoded.byteLength > 0) {
      woff = encoded;
    } else {
      woffError = "WOFF conversion produced an empty file.";
    }
  } catch (err) {
    woffError =
      err instanceof Error ? err.message : "WOFF conversion failed.";
  }
  callbacks?.onWoffDone?.(woff, woffError);

  callbacks?.onStage?.("woff2");
  let woff2: Uint8Array | null = null;
  let woff2Error: string | null = null;
  try {
    const encoded = await encodeWoff2(input, parsed);
    if (encoded.byteLength > 0) {
      woff2 = encoded;
    } else {
      woff2Error = "WOFF2 conversion produced an empty file.";
    }
  } catch (err) {
    woff2Error =
      err instanceof Error ? err.message : "WOFF2 conversion failed.";
  }

  const ok = woff !== null || woff2 !== null;
  let error: string | null = null;
  if (!ok) {
    error = woffError ?? woff2Error ?? "Font conversion failed.";
  } else if (woffError) {
    error = `WOFF failed: ${woffError}`;
  } else if (woff2Error) {
    error = `WOFF2 failed: ${woff2Error}`;
  }

  return {
    ok,
    woff,
    woff2,
    woffError,
    woff2Error,
    error,
  };
}
