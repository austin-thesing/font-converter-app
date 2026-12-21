/** Output name without an extension: safe on every OS, flat inside a ZIP, and not already taken. */
export function outputName(fileName: string, taken: Set<string>) {
  const [, stem = fileName, extension = "font"] = /^(.*)\.([^.]*)$/.exec(fileName) ?? [];
  const suffix = /^(otf|ttf|woff2?|svg)$/i.test(extension) ? extension.toLowerCase() : "font";
  const clean = stem
    .replace(/[\\/:*?"<>|\p{Cc}]/gu, "-")
    .replace(/^[. ]+|[. ]+$/g, "")
    // Windows reserves these names whatever follows the first dot.
    .replace(/^(con|prn|aux|nul|com\d|lpt\d)(?=\.|$)/i, "$1-font");
  const base = [...clean].slice(0, 100).join("") || "font";
  // Some disks treat é and e + accent, or Foo and foo, as the same file.
  const key = (name: string) => name.normalize().toLowerCase();
  let name = base;
  // Earlier names never change, because those files may already be downloaded.
  for (let n = 1; taken.has(key(name)); n++)
    name = `${base}-${suffix}${n > 1 ? `-${n}` : ""}`;
  taken.add(key(name));
  return name;
}
