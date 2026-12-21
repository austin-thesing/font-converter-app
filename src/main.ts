import { zipSync } from 'fflate'
import './style.css'
import { outputName } from './names'
import type { Format, Result } from './worker'

type Job = { file: File; name: string; row: HTMLElement; pending: Set<Format>; errors: Map<string, string[]> }

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const input = $<HTMLInputElement>('files')
const drop = $('drop')
const list = $('fonts')
const summary = $('summary')
const status = $('status')
const bar = $<HTMLProgressElement>('progress')
const zipButton = $<HTMLButtonElement>('zip')
const clearButton = $<HTMLButtonElement>('clear')
const template = $<HTMLTemplateElement>('row')

const MAX_WORKERS = Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1))
const queue: Job[] = []
const running = new Map<Worker, Job>()
const idle: Worker[] = []
const names = new Set<string>()
const outputs = new Map<string, Uint8Array<ArrayBuffer>>()
let urls: string[] = []
let faces: FontFace[] = []
let total = 0
let done = 0
let failed = 0
let session = 0
let faceId = 0

const size = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`

function update() {
  const busy = done < total
  summary.hidden = total === 0
  bar.hidden = !busy
  bar.max = total
  bar.value = done
  zipButton.disabled = busy || outputs.size === 0
  clearButton.textContent = busy ? 'Cancel' : 'Clear'
  const failures = failed ? ` ${failed} could not be made.` : ''
  status.textContent = busy ? `Converted ${done} of ${total} files.` : `${outputs.size} files ready.${failures}`
}

function next() {
  while (queue.length && running.size < MAX_WORKERS) {
    const job = queue.shift()!
    const worker = idle.pop() ?? new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    running.set(worker, job)
    worker.onmessage = async ({ data }: MessageEvent<Result>) => {
      const current = session
      if (job.pending.size === 1) {
        // Last result for this font: free the worker before checking the output.
        running.delete(worker)
        idle.push(worker)
        next()
      }
      job.pending.delete(data.format)
      await finish(job, data, current)
    }
    // A crashed worker (out of memory, failed load) must not stall the rest of the queue.
    worker.onerror = () => {
      worker.terminate()
      running.delete(worker)
      for (const format of job.pending) void finish(job, { format, error: 'The converter ran out of memory or crashed.' }, session)
      job.pending.clear()
      next()
    }
    worker.postMessage(job.file)
  }
}

async function finish(job: Job, { format, bytes, error }: Result, current: number) {
  let face: FontFace | undefined
  if (bytes) {
    // The browser is the judge: never offer a file it refuses to load.
    face = new FontFace(`converted-${++faceId}`, bytes)
    await face.load().catch(() => (error = 'Browsers reject this font, so the source file is probably damaged.'))
  }
  if (current !== session) return

  const slot = job.row.querySelector(`[data-format=${format}]`)!
  if (bytes && !error) {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([bytes], { type: `font/${format}` }))
    link.download = `${job.name}.${format}`
    link.textContent = `${format.toUpperCase()} ${size(bytes.length)}`
    link.setAttribute('aria-label', `Download ${link.download}, ${size(bytes.length)}`)
    urls.push(link.href)
    outputs.set(link.download, bytes)
    slot.replaceChildren(link)
    if (format === 'woff') {
      document.fonts.add(face!)
      faces.push(face!)
      job.row.querySelector<HTMLElement>('h2')!.style.fontFamily = `${face!.family}, sans-serif`
    }
  } else {
    failed++
    slot.remove()
    const message = job.row.querySelector<HTMLElement>('.error')!
    message.hidden = false
    job.errors.set(error!, [...(job.errors.get(error!) ?? []), format.toUpperCase()])
    message.textContent = [...job.errors].map(([reason, formats]) => `No ${formats.join(' or ')}: ${reason}`).join(' ')
  }
  done++
  update()
}

function add(files: Iterable<File>) {
  for (const file of files) {
    const row = (template.content.cloneNode(true) as DocumentFragment).querySelector('li')!
    const name = outputName(file.name, names)
    row.querySelector('h2')!.textContent = name
    row.querySelector('.source')!.textContent = `${file.name}, ${size(file.size)}`
    list.append(row)
    queue.push({ file, name, row, pending: new Set(['woff', 'woff2']), errors: new Map() })
    total += 2
  }
  update()
  next()
}

function clear() {
  session++
  for (const worker of running.keys()) worker.terminate()
  running.clear()
  queue.length = 0
  urls.forEach((url) => URL.revokeObjectURL(url))
  faces.forEach((face) => document.fonts.delete(face))
  urls = []
  faces = []
  names.clear()
  outputs.clear()
  total = done = failed = 0
  list.replaceChildren()
  update()
  input.focus()
}

input.addEventListener('change', () => {
  add(input.files ?? [])
  input.value = '' // so the same file can be picked again
})
clearButton.addEventListener('click', clear)
zipButton.addEventListener('click', () => {
  // Fonts are already compressed, so only store them.
  const zip = zipSync(Object.fromEntries(outputs), { level: 0 })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }))
  link.download = 'converted-fonts.zip'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
})

// Accept drops anywhere, so a near miss does not navigate away from the page.
document.addEventListener('dragover', (event) => {
  event.preventDefault()
  drop.classList.add('over')
})
document.addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) drop.classList.remove('over')
})
document.addEventListener('drop', (event) => {
  event.preventDefault()
  drop.classList.remove('over')
  add(event.dataTransfer?.files ?? [])
})
