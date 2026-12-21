import "./theme";
import { track } from "./analytics";
import { count, createQueue, type Format, type Font, makeZip, output } from "./queue";

const $ = <T extends HTMLElement>(selector: string) => document.querySelector(selector) as T;
const pick = $<HTMLButtonElement>("#pick");
const picker = $<HTMLInputElement>("#picker");
const reset = $<HTMLButtonElement>("#reset");
const zip = $<HTMLButtonElement>("#zip");
const list = $("#list");
const specimen = $<HTMLInputElement>("#specimen");

const rows = new Map<Font, HTMLLIElement>();
const queue = createQueue((font) => {
  if (font.face) document.fonts.add(font.face);
  renderRow(font);
  renderSummary();
});

function element(tag: string, className = "", ...children: (string | Node)[]) {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
}

const size = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const fonts = (n: number) => `${n} ${n === 1 ? "font" : "fonts"}`;

function save(file: File) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  // Safari may still be asking where to save it.
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

/** What to show in the font itself, using only characters that it has. */
function preview({ characters }: Font): { text: string; note?: string } {
  if (!characters?.size) return { text: "" };
  const has = (text: string) =>
    [...text].every((char) => !char.trim() || characters.has(char.codePointAt(0) as number));
  const typed = specimen.value.trim();
  if (typed) return { text: typed, note: has(typed) ? undefined : "This font doesn’t have all of these characters." };
  const usual = [specimen.placeholder, "Hamburgefontsiv", "HAMBURGEFONTSIV", "0123456789"].find(has);
  if (usual) return { text: usual };
  const own = [...characters].map((code) => String.fromCodePoint(code));
  const letters = own.filter((char) => /\p{L}/u.test(char));
  if (letters.length > 3) return { text: letters.slice(0, 14).join("") };
  // Icon fonts keep their icons in the private use area, and often leave ordinary characters blank.
  const icons = own.filter((char) => /\p{Co}/u.test(char));
  const marks = own.filter((char) => /[\p{L}\p{N}\p{S}\p{P}]/u.test(char));
  return { text: (icons.length ? icons : marks).slice(0, 14).join(" ") };
}

function renderSpecimen(font: Font, name: Element) {
  for (const old of name.querySelectorAll(".specimen, .specimen-note")) old.remove();
  if (font.error) return;
  const { text, note } = font.face ? preview(font) : { text: "" };
  const line = element("p", "specimen", text);
  line.setAttribute("aria-hidden", "true");
  line.dir = "auto";
  if (font.face) line.style.fontFamily = `"${font.face.family}"`;
  name.append(line);
  if (note) name.append(element("p", "specimen-note", note));
}

function cell(font: Font, format: Format) {
  // Only the file itself says whether a webfont holds an OTF or a TTF.
  const known = font.characters || format.startsWith("woff") || /\.svg$/i.test(font.file.name);
  const label = element("span", "studio-label", known ? format.toUpperCase() : "OTF/TTF");
  const file = output(font, format);
  if (file) {
    const button = element("button", "file", label, element("span", "file__size", size(file.size)));
    button.append($("#zip svg").cloneNode(true));
    button.title = file.name;
    button.setAttribute("aria-label", `Download ${file.name}, ${size(file.size)}`);
    button.onclick = () => {
      save(file);
      track("webfont_downloaded", { format });
    };
    return button;
  }
  if (font.state === "waiting") return element("div", "file", label, "Waiting…");
  if (font.state === "converting" && !font.outputs[format])
    return element("div", "file", label, "Converting…");
  if (font.canceled) return element("div", "file", label, "Canceled");
  return element("div", "file failed", label, "Failed");
}

function renderRow(font: Font) {
  const row = element("li", font.error ? "font refused" : "font") as HTMLLIElement;
  const old = rows.get(font);
  const index = old ? (old.dataset.index as string) : String(rows.size + 1).padStart(2, "0");
  row.dataset.index = index;
  const heading = element("div", "", element("h3", "", font.file.name));
  heading.append(element("small", "", size(font.file.size)));
  if (font.name !== font.file.name.replace(/\.[^.]*$/, ""))
    heading.append(element("small", "", `Saves as ${font.name}`));
  const name = element("div", "font__name", heading);
  renderSpecimen(font, name);
  const number = element("span", "font__index", index);
  number.setAttribute("aria-hidden", "true");
  row.append(number, name);

  if (font.error) row.append(element("p", "error", font.error));
  else {
    row.append(element("div", "font__files", ...font.formats.map((format) => cell(font, format))));
    if (font.note) row.append(element("p", "note", font.note));
    if (!font.canceled) {
      const errors = font.formats.flatMap((format) => {
        const result = font.outputs[format];
        return result && "error" in result ? [result.error] : [];
      });
      const spare = font.formats.filter((format) => output(font, format));
      if (errors.length && spare.length)
        errors.push(`You can still use the ${spare.join(" and ").toUpperCase().replace(" AND ", " and ")}.`);
      if (errors.length) row.append(element("p", "error", [...new Set(errors)].join(" ")));
    }
  }

  const focused = old?.contains(document.activeElement) && document.activeElement?.getAttribute("title");
  if (old) old.replaceWith(row);
  else list.append(row);
  rows.set(font, row);
  if (focused) row.querySelector<HTMLElement>(`[title="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

function setText(node: HTMLElement, text: string) {
  if (node.textContent !== text) node.textContent = text;
}

const reported = new WeakSet<Font>();
/** Sent once for each group of fonts that finishes. */
function report() {
  const batch = queue.fonts.filter((font) => !reported.has(font));
  if (!batch.length) return;
  for (const font of batch) reported.add(font);
  const { total, complete, partial, failed, canceled } = count(batch);
  const source = ({ file }: Font) => /\.(otf|ttf|woff2?|svg)$/i.exec(file.name)?.[1].toLowerCase() ?? "other";
  const sources = [...new Set(batch.map(source))];
  track("webfonts_converted", { total, complete, partial, failed, canceled, sources });
}

function renderSummary() {
  const all = [...queue.fonts];
  const { total, settled, complete, partial, failed, canceled } = count(all);
  const running = settled < total;
  const ready = complete + partial;
  const summary = running
    ? `${settled} of ${fonts(total)} done`
    : complete === total
      ? `${fonts(total)} ready`
      : ready
        ? `${complete} of ${fonts(total)} ${partial ? "fully " : ""}converted`
        : "No fonts converted";
  const refused = all.filter((font) => font.error).length;
  const details = [
    partial && `${fonts(partial)} ${partial === 1 ? "is" : "are"} missing a format.`,
    refused && `${fonts(refused)} couldn’t be read.`,
    failed - refused && `${fonts(failed - refused)} failed.`,
    canceled && `${fonts(canceled)} canceled.`,
  ].filter(Boolean);

  setText($("#summary"), summary);
  setText($("#detail"), details.join(" "));
  setText($("#status"), total ? [summary, ...details].join(running ? ". " : " ") : "");
  const problems = all.some(
    (font) =>
      font.state === "settled" && !font.canceled && font.formats.some((format) => !output(font, format)),
  );
  setText($("#alert"), problems ? "Check the errors beside the affected fonts." : "");
  $("main").classList.toggle("has-fonts", total > 0);
  pick.hidden = total > 0;
  $(".results").hidden = !total;
  zip.hidden = running || !ready;
  setText(reset, running ? "Cancel" : "Clear");
  if (!running) report();
  $(".batch__meter").style.width = `${total ? (100 * settled) / total : 0}%`;
}

function add(files: File[]) {
  if (!files.length) return;
  const first = !queue.fonts.length;
  queue.add(files);
  if (first) $("#add").focus();
}

pick.onclick = $("#add").onclick = () => picker.click();
picker.onchange = () => {
  add([...(picker.files ?? [])]);
  picker.value = "";
};

reset.onclick = () => {
  if (count([...queue.fonts]).settled < queue.fonts.length) return queue.cancel();
  for (const { face } of queue.fonts) if (face) document.fonts.delete(face);
  queue.clear();
  rows.clear();
  list.replaceChildren();
  renderSummary();
  setText($("#status"), "Cleared.");
  pick.focus();
};

zip.onclick = async () => {
  zip.disabled = true;
  try {
    const files = queue.fonts.flatMap((font) => font.formats.flatMap((format) => output(font, format) ?? []));
    save(new File([await makeZip(files)], "webfonts.zip", { type: "application/zip" }));
    track("webfont_zip_downloaded", { files: files.length });
  } catch {
    const message = "The ZIP could not be made. Download the files one at a time.";
    setText($("#detail"), message);
    setText($("#alert"), message);
  }
  zip.disabled = false;
};

specimen.oninput = () => {
  for (const [font, row] of rows) renderSpecimen(font, row.querySelector(".font__name") as Element);
};
const sizes = document.querySelectorAll<HTMLButtonElement>("[data-size-choice]");
for (const button of sizes)
  button.onclick = () => {
    list.dataset.size = button.dataset.sizeChoice;
    for (const other of sizes) other.setAttribute("aria-pressed", String(other === button));
  };

const overlay = $(".drag");
overlay.prepend($(".proof__art").cloneNode(true));
let depth = 0;
function drag(active: boolean) {
  overlay.hidden = !active;
  if (!active) depth = 0;
}
const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files");
document.addEventListener("dragenter", (event) => {
  if (hasFiles(event) && ++depth === 1) drag(true);
});
document.addEventListener("dragover", (event) => {
  if (hasFiles(event)) event.preventDefault();
});
document.addEventListener("dragleave", (event) => {
  if (hasFiles(event) && --depth <= 0) drag(false);
});
document.addEventListener("drop", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  drag(false);
  add([...(event.dataTransfer?.files ?? [])]);
});
