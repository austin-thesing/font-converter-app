import { expect, test } from "bun:test";
import { count, createQueue, type Font, output, type Reply } from "../src/queue";

const tick = () => new Promise((resolve) => setTimeout(resolve));
const file = (name: string, size = 8) => new File([new Uint8Array(size)], name);

function setup() {
  const workers: (Worker & { dead?: boolean })[] = [];
  const start = () => {
    const worker = { postMessage() {} } as unknown as (typeof workers)[number];
    worker.terminate = () => { worker.dead = true; };
    workers.push(worker);
    return worker;
  };
  const queue = createQueue(() => {}, start, async () => ({}) as FontFace);
  const send = async (i: number, data: Reply) => {
    workers[i].onmessage?.({ data } as MessageEvent<Reply>);
    await tick();
  };
  const ok = (i: number, format: "woff" | "woff2") => send(i, { format, bytes: new Uint8Array(4) });
  return { queue, workers, send, ok };
}
const made = (font: Font) => [!!output(font, "woff"), !!output(font, "woff2")];

test("cancel keeps finished formats, and clear drops everything", async () => {
  const { queue, workers, ok } = setup();
  queue.add([file("a.ttf"), file("b.ttf"), ...Array.from({ length: 6 }, (_, i) => file(`${i}.ttf`))]);
  const started = workers.length;
  await ok(0, "woff");
  await ok(0, "woff2");
  await ok(1, "woff");
  queue.cancel();
  expect(made(queue.fonts[0])).toEqual([true, true]);
  expect(made(queue.fonts[1])).toEqual([true, false]);
  expect(workers.every((worker) => worker.dead)).toBe(true);
  expect(workers.length).toBe(started + 1); // cancelling starts nothing new
  expect(count([...queue.fonts])).toEqual({ total: 8, settled: 8, complete: 1, partial: 1, failed: 0, canceled: 6 });
  await ok(1, "woff2"); // a late reply changes nothing
  expect(made(queue.fonts[1])).toEqual([true, false]);
  queue.clear();
  expect(queue.fonts).toHaveLength(0);
});

test("fonts can be added while others convert", async () => {
  const { queue, workers, ok } = setup();
  queue.add([file("Foo.otf")]);
  await ok(0, "woff");
  queue.add([file("Foo.ttf")]);
  expect(queue.fonts.map((font) => font.name)).toEqual(["Foo", "Foo-ttf"]);
  await ok(0, "woff2");
  await ok(1, "woff");
  await ok(1, "woff2");
  expect(workers).toHaveLength(2);
  expect(count([...queue.fonts])).toMatchObject({ total: 2, complete: 2 });
});

test("one bad font, or a crashed worker, does not stop the rest", async () => {
  const { queue, workers, send, ok } = setup();
  queue.add([file("bad.ttf"), file("crash.ttf"), file("good.ttf")]);
  await send(0, { error: "This is not an OTF or TTF font." });
  // The crash comes while the finished WOFF is still loading.
  workers[1].onmessage?.({ data: { format: "woff", bytes: new Uint8Array(4) } } as MessageEvent<Reply>);
  workers[1].onerror?.({} as ErrorEvent);
  await tick();
  const last = workers.length - 1;
  await ok(last, "woff");
  await ok(last, "woff2");
  expect(count([...queue.fonts])).toMatchObject({ settled: 3, complete: 1, partial: 1, failed: 1 });
});

test("a worker that cannot start settles every font", () => {
  const queue = createQueue(() => {}, () => { throw new Error("blocked"); });
  queue.add([file("a.ttf"), file("b.ttf")]);
  expect(count([...queue.fonts])).toMatchObject({ settled: 2, failed: 2 });
});

test("large fonts wait for each other, and oversized ones are refused", async () => {
  const { queue, workers } = setup();
  const sized = (name: string, size: number) => Object.defineProperty(file(name), "size", { value: size });
  queue.add([sized("big.ttf", 20e6), sized("big2.ttf", 20e6), sized("huge.ttf", 40e6)]);
  expect(workers).toHaveLength(1);
  expect(queue.fonts.map((font) => font.state)).toEqual(["converting", "waiting", "settled"]);
});
