/// <reference lib="webworker" />

import { convertFontBytes } from "../lib/convert";
import type { ConvertBatchRequest, WorkerOutboundMessage } from "./protocol";

const WOFF_WEIGHT_SHARE = 0.15;
const MIN_FILE_WEIGHT = 1024;

function post(
  message: WorkerOutboundMessage,
  transfer?: Transferable[]
): void {
  if (transfer && transfer.length > 0) {
    self.postMessage(message, transfer);
  } else {
    self.postMessage(message);
  }
}

function toPercent(completed: number, total: number): number {
  if (total <= 0) {
    return 100;
  }
  return Math.max(0, Math.min(100, Math.round((completed / total) * 100)));
}

self.addEventListener("message", async (event: MessageEvent<ConvertBatchRequest>) => {
  const msg = event.data;
  if (!msg || msg.type !== "convert") {
    return;
  }

  const { jobId, files } = msg;
  const weights = files.map((file) => Math.max(file.size, MIN_FILE_WEIGHT));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  let completedWeight = 0;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const weight = weights[i];
    const bytes = new Uint8Array(file.buffer);
    let woffCompleted = false;

    const result = await convertFontBytes(bytes, {
      onStage(stage) {
        const stageWeight =
          stage === "woff2" && woffCompleted
            ? completedWeight + weight * WOFF_WEIGHT_SHARE
            : completedWeight;
        post({
          type: "stage",
          jobId,
          fileId: file.id,
          fileIndex: i,
          fileName: file.name,
          stage,
          percent: toPercent(stageWeight, totalWeight),
        });
      },
      onWoffDone() {
        woffCompleted = true;
      },
    });

    completedWeight += weight;

    const woffBuffer = result.woff
      ? result.woff.buffer.slice(
          result.woff.byteOffset,
          result.woff.byteOffset + result.woff.byteLength
        )
      : null;
    const woff2Buffer = result.woff2
      ? result.woff2.buffer.slice(
          result.woff2.byteOffset,
          result.woff2.byteOffset + result.woff2.byteLength
        )
      : null;

    const transfers: Transferable[] = [];
    if (woffBuffer) transfers.push(woffBuffer);
    if (woff2Buffer) transfers.push(woff2Buffer);

    post(
      {
        type: "file-done",
        jobId,
        fileId: file.id,
        fileIndex: i,
        ok: result.ok,
        woff: woffBuffer,
        woff2: woff2Buffer,
        woffError: result.woffError,
        woff2Error: result.woff2Error,
        error: result.error,
        percent: toPercent(completedWeight, totalWeight),
      },
      transfers
    );
  }

  post({ type: "batch-done", jobId });
});
