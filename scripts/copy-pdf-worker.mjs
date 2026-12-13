// pdf.js does its work in a separate browser thread, loaded from a file the
// site must serve. This copies that file out of the installed package so the
// two always match. Runs after every `npm install`, locally and on the host.
import { copyFileSync, mkdirSync } from "node:fs";

mkdirSync("public", { recursive: true });
copyFileSync("node_modules/pdfjs-dist/build/pdf.worker.min.mjs", "public/pdf.worker.min.mjs");
