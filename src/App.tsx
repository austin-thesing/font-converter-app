import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import type { ConversionStage } from "./lib/convert";
import {
  formatBytes,
  formatSizeDelta,
  resolveOutputStems,
} from "./lib/filenames";
import { buildFontsZip, createZipFilename } from "./lib/zip";
import type {
  ConvertBatchRequest,
  WorkerOutboundMessage,
} from "./worker/protocol";

interface QueuedFile {
  id: string;
  file: File;
}

interface ConvertedAsset {
  bytes: Uint8Array;
  url: string;
  size: number;
}

interface ConversionItem {
  id: string;
  originalName: string;
  outputStem: string;
  originalSize: number;
  status: "queued" | "converting" | "done" | "error";
  stage: ConversionStage | null;
  woff: ConvertedAsset | null;
  woff2: ConvertedAsset | null;
  woffError: string | null;
  woff2Error: string | null;
  error: string | null;
}

const STAGE_LABEL: Record<ConversionStage, string> = {
  validating: "Validating font",
  woff: "Encoding WOFF",
  woff2: "Encoding WOFF2",
};

let nextId = 1;
function makeId(): string {
  return `f-${nextId++}`;
}

function getRawBaseName(fileName: string): string {
  const leaf = fileName.split(/[\\/]/).pop() ?? fileName;
  const dot = leaf.lastIndexOf(".");
  return dot > 0 ? leaf.slice(0, dot) : leaf;
}

export function App() {
  const [queuedFiles, setQueuedFiles] = useState<QueuedFile[]>([]);
  const [items, setItems] = useState<ConversionItem[]>([]);
  const [isConverting, setIsConverting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [activeStatus, setActiveStatus] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [fatalError, setFatalError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const jobIdRef = useRef(0);
  const objectUrlsRef = useRef<string[]>([]);

  const revokeAllUrls = useCallback(() => {
    for (const url of objectUrlsRef.current) {
      URL.revokeObjectURL(url);
    }
    objectUrlsRef.current = [];
  }, []);

  const terminateWorker = useCallback(() => {
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      terminateWorker();
      revokeAllUrls();
    };
  }, [terminateWorker, revokeAllUrls]);

  const addFiles = useCallback((incoming: FileList | File[]) => {
    const list = Array.from(incoming);
    if (list.length === 0) {
      return;
    }
    setFatalError(null);
    setQueuedFiles((prev) => [
      ...prev,
      ...list.map((file) => ({ id: makeId(), file })),
    ]);
  }, []);

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (event.target.files) {
      addFiles(event.target.files);
      event.target.value = "";
    }
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (!isConverting) {
      setIsDragging(true);
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (
      event.currentTarget.contains(event.relatedTarget as Node | null)
    ) {
      return;
    }
    setIsDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    if (isConverting) {
      return;
    }
    if (event.dataTransfer.files && event.dataTransfer.files.length > 0) {
      addFiles(event.dataTransfer.files);
    }
  };

  const handleRemoveQueued = (id: string) => {
    setQueuedFiles((prev) => prev.filter((entry) => entry.id !== id));
  };

  const handleClearQueue = () => {
    setQueuedFiles([]);
    setFatalError(null);
  };

  const handleCancel = () => {
    jobIdRef.current += 1;
    terminateWorker();
    setIsConverting(false);
    setActiveStatus("Conversion cancelled.");
    setItems((prev) =>
      prev.map((item) =>
        item.status === "queued" || item.status === "converting"
          ? {
              ...item,
              status: "error",
              stage: null,
              error: "Cancelled before completion.",
            }
          : item
      )
    );
  };

  const handleConvert = async () => {
    if (queuedFiles.length === 0 || isConverting) {
      return;
    }

    terminateWorker();
    revokeAllUrls();

    const jobId = ++jobIdRef.current;
    const batch = queuedFiles;
    const outputStems = resolveOutputStems(batch.map((q) => q.file.name));

    setFatalError(null);
    setIsConverting(true);
    setProgress(0);
    setActiveStatus(`Starting conversion of ${batch.length} ${batch.length === 1 ? "file" : "files"}…`);

    setItems(
      batch.map((entry, idx) => ({
        id: entry.id,
        originalName: entry.file.name,
        outputStem: outputStems[idx],
        originalSize: entry.file.size,
        status: "queued",
        stage: null,
        woff: null,
        woff2: null,
        woffError: null,
        woff2Error: null,
        error: null,
      }))
    );

    let fileInputs: ConvertBatchRequest["files"];
    try {
      fileInputs = await Promise.all(
        batch.map(async (entry, idx) => ({
          id: entry.id,
          name: entry.file.name,
          outputStem: outputStems[idx],
          size: entry.file.size,
          buffer: await entry.file.arrayBuffer(),
        }))
      );
    } catch (err) {
      setIsConverting(false);
      setFatalError(
        err instanceof Error
          ? `Could not read selected files: ${err.message}`
          : "Could not read selected files."
      );
      return;
    }

    if (jobIdRef.current !== jobId) {
      return;
    }

    const worker = new Worker(
      new URL("./worker/converter.worker.ts", import.meta.url),
      { type: "module" }
    );
    workerRef.current = worker;

    const totalFiles = batch.length;
    let completedCount = 0;

    worker.onmessage = (event: MessageEvent<WorkerOutboundMessage>) => {
      const msg = event.data;
      if (msg.jobId !== jobIdRef.current) {
        return;
      }

      if (msg.type === "stage") {
        setProgress(msg.percent);
        setActiveStatus(
          `${STAGE_LABEL[msg.stage]}: ${msg.fileName} (${completedCount} of ${totalFiles} done)`
        );
        setItems((prev) =>
          prev.map((item) =>
            item.id === msg.fileId
              ? { ...item, status: "converting", stage: msg.stage }
              : item
          )
        );
        return;
      }

      if (msg.type === "file-done") {
        completedCount += 1;
        setProgress(msg.percent);

        let woffAsset: ConvertedAsset | null = null;
        if (msg.woff && msg.woff.byteLength > 0) {
          const bytes = new Uint8Array(msg.woff);
          const url = URL.createObjectURL(
            new Blob([bytes], { type: "font/woff" })
          );
          objectUrlsRef.current.push(url);
          woffAsset = { bytes, url, size: bytes.byteLength };
        }

        let woff2Asset: ConvertedAsset | null = null;
        if (msg.woff2 && msg.woff2.byteLength > 0) {
          const bytes = new Uint8Array(msg.woff2);
          const url = URL.createObjectURL(
            new Blob([bytes], { type: "font/woff2" })
          );
          objectUrlsRef.current.push(url);
          woff2Asset = { bytes, url, size: bytes.byteLength };
        }

        setItems((prev) =>
          prev.map((item) =>
            item.id === msg.fileId
              ? {
                  ...item,
                  status: msg.ok ? "done" : "error",
                  stage: null,
                  woff: woffAsset,
                  woff2: woff2Asset,
                  woffError: msg.woffError,
                  woff2Error: msg.woff2Error,
                  error: msg.error,
                }
              : item
          )
        );
        return;
      }

      if (msg.type === "batch-done") {
        setProgress(100);
        setIsConverting(false);
        setActiveStatus(
          `Finished processing ${totalFiles} ${totalFiles === 1 ? "file" : "files"}.`
        );
        terminateWorker();
      }
    };

    worker.onerror = (event) => {
      if (jobIdRef.current !== jobId) {
        return;
      }
      setIsConverting(false);
      setFatalError(
        event.message || "Font conversion worker encountered an unexpected error."
      );
      terminateWorker();
    };

    const request: ConvertBatchRequest = {
      type: "convert",
      jobId,
      files: fileInputs,
    };
    const transfers = fileInputs.map((f) => f.buffer);
    worker.postMessage(request, transfers);
  };

  const convertibleItems = useMemo(
    () =>
      items.filter(
        (item) =>
          (item.woff && item.woff.size > 0) ||
          (item.woff2 && item.woff2.size > 0)
      ),
    [items]
  );

  const failedItems = useMemo(
    () => items.filter((item) => item.status === "error"),
    [items]
  );

  const partialWarningItems = useMemo(
    () =>
      items.filter(
        (item) =>
          item.status === "done" &&
          (item.woffError !== null || item.woff2Error !== null)
      ),
    [items]
  );

  const totalQueuedBytes = useMemo(
    () => queuedFiles.reduce((sum, entry) => sum + entry.file.size, 0),
    [queuedFiles]
  );

  const handleDownloadZip = () => {
    if (convertibleItems.length === 0) {
      return;
    }

    const zipBytes = buildFontsZip(
      convertibleItems.map((item) => ({
        outputStem: item.outputStem,
        woff: item.woff?.bytes ?? null,
        woff2: item.woff2?.bytes ?? null,
      }))
    );

    const blob = new Blob([zipBytes as BlobPart], { type: "application/zip" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = createZipFilename();
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const alertSummary = useMemo(() => {
    if (fatalError) {
      return { title: "Conversion error", body: fatalError };
    }
    if (isConverting || items.length === 0) {
      return null;
    }
    if (failedItems.length > 0 && convertibleItems.length > 0) {
      return {
        title: `${failedItems.length} of ${items.length} ${items.length === 1 ? "file" : "files"} could not be converted`,
        body: `The remaining ${convertibleItems.length} ${convertibleItems.length === 1 ? "font is" : "fonts are"} ready to download below.`,
      };
    }
    if (failedItems.length > 0 && convertibleItems.length === 0) {
      return {
        title: "No fonts could be converted",
        body: "Review the errors below and check that your files are valid OTF or TTF fonts.",
      };
    }
    if (partialWarningItems.length > 0) {
      return {
        title: `${partialWarningItems.length} ${partialWarningItems.length === 1 ? "font" : "fonts"} converted with a partial error`,
        body: "Only the formats that succeeded are shown and included in the ZIP download.",
      };
    }
    return null;
  }, [
    fatalError,
    isConverting,
    items.length,
    failedItems.length,
    convertibleItems.length,
    partialWarningItems.length,
  ]);

  return (
    <div className="page">
      <header className="header">
        <h1 className="title">Webfont Converter</h1>
        <p className="subtitle">
          Convert OTF and TTF fonts to WOFF and WOFF2. Conversion runs locally in
          your browser — your files never leave your device.
        </p>
      </header>

      <main className="section">
        <section className="section" aria-label="Select fonts">
          <div
            className={`dropzone${isDragging ? " dropzone-active" : ""}`}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            <div>
              <p className="dropzone-copy">
                Drop OTF or TTF files here, or choose from your computer.
              </p>
              <p className="dropzone-hint">
                Supports static and variable TTF/OTF fonts. Multiple files are
                converted in one batch.
              </p>
            </div>

            <input
              ref={fileInputRef}
              id="font-file-input"
              type="file"
              accept=".otf,.ttf"
              multiple
              tabIndex={-1}
              className="sr-only"
              onChange={handleFileInputChange}
            />

            <div className="actions-row">
              <button
                type="button"
                className="button button-secondary"
                disabled={isConverting}
                onClick={() => fileInputRef.current?.click()}
              >
                Select font files
              </button>

              <button
                type="button"
                className="button button-primary"
                disabled={queuedFiles.length === 0 || isConverting}
                onClick={handleConvert}
              >
                {isConverting
                  ? "Converting…"
                  : queuedFiles.length > 0
                    ? `Convert ${queuedFiles.length} ${queuedFiles.length === 1 ? "file" : "files"}`
                    : "Convert"}
              </button>

              {isConverting && (
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={handleCancel}
                >
                  Cancel
                </button>
              )}
            </div>
          </div>

          {queuedFiles.length > 0 && (
            <div className="section">
              <div className="section-header">
                <h2 className="section-title">
                  Selected files ({queuedFiles.length})
                </h2>
                <button
                  type="button"
                  className="text-button"
                  disabled={isConverting}
                  onClick={handleClearQueue}
                >
                  Clear all
                </button>
              </div>

              <ul className="file-list">
                {queuedFiles.map((entry) => (
                  <li key={entry.id} className="file-row">
                    <div className="file-row-meta">
                      <span className="file-name">{entry.file.name}</span>
                      <span className="file-sub">
                        {formatBytes(entry.file.size)}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="text-button"
                      disabled={isConverting}
                      aria-label={`Remove ${entry.file.name}`}
                      onClick={() => handleRemoveQueued(entry.id)}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>

              <p className="summary-meta">
                Total: {formatBytes(totalQueuedBytes)}
              </p>
            </div>
          )}
        </section>

        {isConverting && (
          <section className="progress-block" aria-label="Conversion progress">
            <div className="progress-header">
              <span className="progress-status" aria-live="polite">
                {activeStatus}
              </span>
              <span className="progress-pct">{progress}%</span>
            </div>
            <div
              className="progress-track"
              role="progressbar"
              aria-label="Font conversion progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress}
            >
              <div
                className="progress-fill"
                style={{ width: `${progress}%` }}
              />
            </div>
          </section>
        )}

        {alertSummary && (
          <div className="alert" role="alert">
            <p className="alert-title">{alertSummary.title}</p>
            <p className="alert-body">{alertSummary.body}</p>
          </div>
        )}

        {items.length > 0 && (
          <section className="section" aria-label="Converted fonts">
            <div className="section-header">
              <h2 className="section-title">
                Converted fonts ({convertibleItems.length} of {items.length})
              </h2>
              {convertibleItems.length > 0 && !isConverting && (
                <button
                  type="button"
                  className="button button-primary"
                  onClick={handleDownloadZip}
                >
                  Download all as ZIP
                </button>
              )}
            </div>

            <ul className="result-list">
              {items.map((item) => {
                const isRenamed =
                  item.outputStem.toLowerCase() !==
                  getRawBaseName(item.originalName).toLowerCase();

                return (
                  <li key={item.id} className="result-row">
                    <div className="result-top">
                      <span className="file-name">{item.originalName}</span>
                      <span className="file-sub">
                        {formatBytes(item.originalSize)}
                        {isRenamed ? ` · Output: ${item.outputStem}.*` : ""}
                      </span>
                    </div>

                    {item.status === "queued" && (
                      <p className="inline-status">Queued…</p>
                    )}

                    {item.status === "converting" && (
                      <p className="inline-status">
                        {item.stage ? `${STAGE_LABEL[item.stage]}…` : "Converting…"}
                      </p>
                    )}

                    {item.status === "done" && (
                      <>
                        <div className="result-downloads">
                          {item.woff && item.woff.size > 0 && (
                            <a
                              href={item.woff.url}
                              download={`${item.outputStem}.woff`}
                              className="download-link"
                            >
                              <span>WOFF</span>
                              <span className="download-meta">
                                {formatBytes(item.woff.size)} (
                                {formatSizeDelta(
                                  item.originalSize,
                                  item.woff.size
                                )}
                                )
                              </span>
                            </a>
                          )}

                          {item.woff2 && item.woff2.size > 0 && (
                            <a
                              href={item.woff2.url}
                              download={`${item.outputStem}.woff2`}
                              className="download-link"
                            >
                              <span>WOFF2</span>
                              <span className="download-meta">
                                {formatBytes(item.woff2.size)} (
                                {formatSizeDelta(
                                  item.originalSize,
                                  item.woff2.size
                                )}
                                )
                              </span>
                            </a>
                          )}
                        </div>

                        {item.woffError && (
                          <p className="inline-error">
                            WOFF unavailable: {item.woffError}
                          </p>
                        )}
                        {item.woff2Error && (
                          <p className="inline-error">
                            WOFF2 unavailable: {item.woff2Error}
                          </p>
                        )}
                      </>
                    )}

                    {item.status === "error" && (
                      <p className="inline-error">
                        {item.error ?? "Could not convert this font."}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <p className="disclaimer">
          Disclaimer: This tool is for personal use only. Please ensure you have
          the rights or licenses to convert and use the fonts. Do not use this
          tool to violate font licensing agreements or copyright laws. By using
          this converter, you acknowledge you are responsible for following all
          font usage restrictions.
        </p>
      </main>

      <footer className="footer">
        <p>
          Created by{" "}
          <a
            className="link"
            href="https://www.linkedin.com/in/austinthesing"
            target="_blank"
            rel="noopener noreferrer"
          >
            Austin Thesing
          </a>{" "}
          /{" "}
          <a
            className="link"
            href="https://twitter.com/austinthesing"
            target="_blank"
            rel="noopener noreferrer"
          >
            @austinthesing
          </a>
        </p>
        <p>
          All rights to converted fonts belong to their respective owners and or
          the font licensees.
        </p>
      </footer>
    </div>
  );
}
