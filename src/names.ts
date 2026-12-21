/** Output name without extension. Foo.otf and Foo.ttf must not overwrite each other, even on case-insensitive disks. */
export function outputName(fileName: string, taken: Set<string>) {
  const [, base = fileName, ext = 'font'] = /^(.+)\.([^.]+)$/.exec(fileName) ?? []
  let name = base
  for (let n = 1; taken.has(name.toLowerCase()); n++) name = n === 1 ? `${base}-${ext}` : `${base}-${ext}-${n}`
  taken.add(name.toLowerCase())
  return name
}
