function sanitizeSegment(raw: string): string {
  const leaf = raw.split(/[\\/]/).pop() ?? raw;
  const cleaned = leaf
    .replace(/[\x00-\x1f\x7f<>:"|?*]/g, "_")
    .trim();
  return cleaned || "font";
}

function splitBaseAndExt(fileName: string): { base: string; ext: string } {
  const safe = sanitizeSegment(fileName);
  const dot = safe.lastIndexOf(".");
  if (dot <= 0 || dot === safe.length - 1) {
    return { base: safe, ext: "" };
  }
  return {
    base: safe.slice(0, dot),
    ext: safe.slice(dot + 1).toLowerCase(),
  };
}

/**
 * Produces unique, filesystem-safe output stems for a batch of input filenames.
 * When two files share a base name (e.g. Foo.otf and Foo.ttf), they are
 * disambiguated as Foo-otf and Foo-ttf so ZIP entries never overwrite each other.
 */
export function resolveOutputStems(fileNames: readonly string[]): string[] {
  const parsed = fileNames.map(splitBaseAndExt);
  const baseCounts = new Map<string, number>();

  for (const { base } of parsed) {
    const key = base.toLowerCase();
    baseCounts.set(key, (baseCounts.get(key) ?? 0) + 1);
  }

  const used = new Set<string>();
  return parsed.map(({ base, ext }) => {
    const hasCollision = (baseCounts.get(base.toLowerCase()) ?? 0) > 1;
    const preferred = hasCollision && ext ? `${base}-${ext}` : base;

    let candidate = preferred;
    let suffix = 2;
    while (used.has(candidate.toLowerCase())) {
      candidate = `${preferred}-${suffix}`;
      suffix++;
    }

    used.add(candidate.toLowerCase());
    return candidate;
  });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatSizeDelta(original: number, converted: number): string {
  if (original <= 0) {
    return "";
  }
  const pct = Math.round(((converted - original) / original) * 100);
  if (pct < 0) {
    return `\u2212${Math.abs(pct)}%`;
  }
  if (pct > 0) {
    return `+${pct}%`;
  }
  return "0%";
}
