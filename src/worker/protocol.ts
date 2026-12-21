import type { ConversionStage } from "../lib/convert";

export interface WorkerFileInput {
  id: string;
  name: string;
  outputStem: string;
  size: number;
  buffer: ArrayBuffer;
}

export interface ConvertBatchRequest {
  type: "convert";
  jobId: number;
  files: WorkerFileInput[];
}

export type WorkerOutboundMessage =
  | {
      type: "stage";
      jobId: number;
      fileId: string;
      fileIndex: number;
      fileName: string;
      stage: ConversionStage;
      percent: number;
    }
  | {
      type: "file-done";
      jobId: number;
      fileId: string;
      fileIndex: number;
      ok: boolean;
      woff: ArrayBuffer | null;
      woff2: ArrayBuffer | null;
      woffError: string | null;
      woff2Error: string | null;
      error: string | null;
      percent: number;
    }
  | {
      type: "batch-done";
      jobId: number;
    };
