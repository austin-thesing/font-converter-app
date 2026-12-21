import { formats, type Job, outputNames, type Result } from "./jobs";

function element<T extends HTMLElement>(selector: string) {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Missing element ${selector}`);
  return node;
}

const input = element<HTMLInputElement>("input");
const picker = element("label");
const status = element('[role="status"]');
const alert = element('[role="alert"]');
const progress = element<HTMLProgressElement>("progress");
const list = element("ul");
const zip = element<HTMLAnchorElement>("#zip");

// A fresh worker per font releases the WASM heap and isolates failures.
// A stalled codec cannot block later files or erase an earlier good result.
function run(job: Job, receive: (result: Result) => void) {
  return new Promise<void>((resolve) => {
    let worker: Worker | undefined;
    let remaining = "file" in job ? formats.length : 1;
    const timeout = setTimeout(() => finish({ error: "Processing timed out." }), 30000);
    function finish(result: Result) {
      if (!remaining) return;
      receive(result);
      if ("format" in result && --remaining > 0) return;
      remaining = 0;
      clearTimeout(timeout);
      worker?.terminate();
      resolve();
    }
    try {
      worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }: MessageEvent<Result>) => finish(data);
      worker.onerror = worker.onmessageerror = () =>
        finish({ error: "Processing stopped unexpectedly. Try again." });
      worker.postMessage(job);
    } catch {
      finish({ error: "Couldn’t start local processing. Try another browser." });
    }
  });
}

function size(bytes: number) {
  return bytes < 1024 * 1024
    ? `${Math.ceil(bytes / 1024)} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function errorMessage(row: Element, message: string) {
  const error = document.createElement("p");
  error.className = "error";
  error.textContent = message;
  row.append(error);
}

async function convert(files: File[]) {
  if (!files.length || input.disabled) return;
  input.disabled = true;
  for (const link of document.querySelectorAll<HTMLAnchorElement>("a[download][href]")) {
    URL.revokeObjectURL(link.href);
  }
  zip.hidden = true;
  zip.removeAttribute("href");
  alert.textContent = "";
  list.replaceChildren();
  progress.max = files.length * formats.length;
  progress.value = 0;
  progress.hidden = false;

  const names = outputNames(files);
  const downloads: File[] = [];
  let failures = 0;
  const rows = files.map((file) => {
    const row = document.createElement("li");
    const title = document.createElement("strong");
    title.textContent = file.name;
    row.append(title, " · ", size(file.size), document.createElement("br"));
    list.append(row);
    return row;
  });

  for (const [i, file] of files.entries()) {
    const row = rows[i];
    let failed = false;
    status.textContent = `Converting ${i + 1} of ${files.length} · ${file.name}`;
    if (file.size > 32 * 1024 * 1024 || !/\.(otf|ttf)$/i.test(file.name)) {
      errorMessage(row, "Choose an OTF or TTF file up to 32 MB.");
      failed = true;
    } else {
      await run({ file }, (result) => {
        if ("error" in result) {
          failed = true;
          errorMessage(row, result.error);
        } else if ("blob" in result) {
          const name = `${names[i]}.${result.format}`;
          const link = document.createElement("a");
          link.download = name;
          link.href = URL.createObjectURL(result.blob);
          link.textContent = `${result.format.toUpperCase()} · ${size(result.blob.size)}`;
          link.setAttribute("aria-label", `Download ${name}, ${size(result.blob.size)}`);
          row.append(link);
          downloads.push(new File([result.blob], name));
        }
        if ("format" in result) progress.value++;
      });
    }
    progress.value = (i + 1) * formats.length;
    if (failed) {
      failures++;
      alert.textContent = `${failures} ${failures === 1 ? "font has" : "fonts have"} errors. See details below.`;
    }
  }

  progress.hidden = true;
  // A stored ZIP needs space for both its input and output in worker memory.
  const total = downloads.reduce((bytes, file) => bytes + file.size, 0);
  if (total > 128 * 1024 * 1024 || downloads.length > 65535) {
    errorMessage(
      alert,
      "Too much data for one ZIP. Download individually or convert smaller batches.",
    );
  } else if (downloads.length) {
    status.textContent = "Preparing ZIP…";
    await run({ archive: downloads }, (result) => {
      if ("zip" in result) {
        zip.href = URL.createObjectURL(result.zip);
        zip.hidden = false;
      } else if ("error" in result) {
        errorMessage(alert, result.error);
      }
    });
  }
  status.textContent = downloads.length
    ? `${downloads.length} ${downloads.length === 1 ? "webfont" : "webfonts"} ready`
    : "No webfonts created";
  input.disabled = false;
}

input.onchange = () => {
  const files = Array.from(input.files ?? []);
  input.value = "";
  void convert(files);
};

picker.ondragover = (event) => {
  event.preventDefault();
  if (!input.disabled) picker.classList.add("over");
};
picker.ondragleave = () => picker.classList.remove("over");
picker.ondrop = (event) => {
  event.preventDefault();
  picker.classList.remove("over");
  void convert(Array.from(event.dataTransfer?.files ?? []));
};
