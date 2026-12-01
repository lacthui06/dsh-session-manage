import { open } from "node:fs/promises";

const ASAR = "C:\\Users\\Win 11\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\app.asar";
const at = Number(process.argv[2]);
const len = Number(process.argv[3] ?? 4000);
const fh = await open(ASAR, "r");
const buf = Buffer.alloc(len);
await fh.read(buf, 0, len, at);
console.log(buf.toString("utf8").replace(/\u0000/g, "."));
await fh.close();
