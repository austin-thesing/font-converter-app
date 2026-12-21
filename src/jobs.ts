export const formats = ["woff", "woff2"] as const;
export type Format = (typeof formats)[number];
export type Job = { file: File } | { archive: File[] };
export type Result =
  | { format: Format; blob: Blob }
  | { format: Format; error: string }
  | { zip: Blob }
  | { error: string };

export function outputNames(files: File[]) {
  const used = new Set<string>();
  return files.map((file) => {
    const base =
      file.name
        .replace(/\.(otf|ttf)$/i, "")
        .replace(/[\\/:*?"<>|\p{Cc}]/gu, "-")
        .replace(/^[. ]+|[. ]+$/g, "") || "font";
    let name = base;
    let suffix = 2;
    while (used.has(name.normalize().toLowerCase())) name = `${base}-${suffix++}`;
    used.add(name.normalize().toLowerCase());
    return name;
  });
}
