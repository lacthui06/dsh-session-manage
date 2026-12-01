import { open, stat } from "node:fs/promises";

const ASAR = "C:\\Users\\Win 11\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\app.asar";
const NEEDLES = process.argv.slice(2);
const size = (await stat(ASAR)).size;
const fh = await open(ASAR, "r");
const CHUNK = 8 * 1024 * 1024;
const OVERLAP = 4096;
let carry = Buffer.alloc(0);
let base = 0;
const hits = new Map(NEEDLES.map((n) => [n, 0]));

while (base < size) {
  const len = Math.min(CHUNK, size - base);
  const buf = Buffer.alloc(len);
  await fh.read(buf, 0, len, base);
  const hay = Buffer.concat([carry, buf]);
  const hayBase = base - carry.length;
  for (const needle of NEEDLES) {
    const n = Buffer.from(needle, "utf8");
    let from = 0;
    for (;;) {
      const at = hay.indexOf(n, from);
      if (at === -1) break;
      const count = hits.get(needle);
      if (count < 3) {
        const slice = hay.subarray(Math.max(0, at - 400), Math.min(hay.length, at + 600));
        console.log(`\n===== ${needle} @ abs ${hayBase + at} =====`);
        console.log(slice.toString("utf8").replace(/\u0000/g, "."));
      }
      hits.set(needle, count + 1);
      from = at + 1;
    }
  }
  carry = hay.subarray(Math.max(0, hay.length - OVERLAP));
  base += len;
}
console.log("\n\nTOTALS:", JSON.stringify(Object.fromEntries(hits)));
await fh.close();
