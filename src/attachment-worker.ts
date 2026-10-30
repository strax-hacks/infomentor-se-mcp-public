import { parentPort, workerData } from "node:worker_threads";
import { docxText, pdfText, AttachmentTooLarge } from "./attachment-parser.js";
// No document scripts, relationships, embedded files or remote fonts are executed/fetched.
try {
  const result =
    workerData.extension === "pdf"
      ? await pdfText(workerData.bytes)
      : { text: await docxText(workerData.bytes), truncated: false };
  parentPort?.postMessage({ ...result, status: "ok" });
} catch (error) {
  parentPort?.postMessage({
    status: error instanceof AttachmentTooLarge ? "too_large" : "extraction_failed",
  });
}
