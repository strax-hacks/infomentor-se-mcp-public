import { fromBuffer } from "yauzl";
import { parseDocument } from "htmlparser2";
import { ATTACHMENT_LIMITS } from "./attachments.js";

export class AttachmentTooLarge extends Error {}
export async function docxText(bytes: Uint8Array): Promise<string> {
  const xml = await new Promise<Buffer>((resolve, reject) => {
    fromBuffer(
      Buffer.from(bytes),
      { lazyEntries: true, validateEntrySizes: true },
      (error, zip) => {
        if (error || !zip) {
          reject(error ?? new Error("Invalid ZIP"));
          return;
        }
        let total = 0,
          count = 0,
          found = false,
          output: Buffer | undefined;
        const fail = (err: Error) => {
          zip.close();
          reject(err);
        };
        zip.on("error", fail);
        zip.on("end", () => {
          zip.close();
          if (output) resolve(output);
          else reject(new Error("Missing document"));
        });
        zip.on("entry", (entry) => {
          total += entry.uncompressedSize;
          count++;
          if (
            count > ATTACHMENT_LIMITS.zipEntries ||
            total > ATTACHMENT_LIMITS.expandedBytes ||
            entry.generalPurposeBitFlag & 1
          ) {
            fail(new AttachmentTooLarge());
            return;
          }
          if (entry.fileName !== "word/document.xml") {
            zip.readEntry();
            return;
          }
          if (found) {
            fail(new Error("Duplicate document"));
            return;
          }
          found = true;
          if (entry.uncompressedSize > ATTACHMENT_LIMITS.bytes) {
            fail(new AttachmentTooLarge());
            return;
          }
          zip.openReadStream(entry, (streamError, stream) => {
            if (streamError || !stream) {
              fail(streamError ?? new Error("Missing stream"));
              return;
            }
            let size = 0;
            const chunks: Buffer[] = [];
            stream.on("data", (chunk: Buffer) => {
              size += chunk.length;
              if (size > ATTACHMENT_LIMITS.bytes) {
                stream.destroy();
                fail(new AttachmentTooLarge());
              } else chunks.push(chunk);
            });
            stream.on("error", fail);
            stream.on("end", () => {
              output = Buffer.concat(chunks);
              zip.readEntry();
            });
          });
        });
        zip.readEntry();
      },
    );
  });
  const xmlText = new TextDecoder("utf-8", { fatal: true }).decode(xml);
  if (/<!DOCTYPE|<!ENTITY/i.test(xmlText)) throw new Error("DTD prohibited");
  const root = parseDocument(xmlText, { xmlMode: true, decodeEntities: true });
  const parts: string[] = [];
  let length = 0;
  type Node = { type?: string; name?: string; data?: string; children?: Node[] };
  function walk(node: Node) {
    if (length > ATTACHMENT_LIMITS.text) return;
    if (node.type === "text") {
      parts.push(node.data ?? "");
      length += node.data?.length ?? 0;
    } else {
      for (const child of node.children ?? []) walk(child);
      if (node.name === "w:p") {
        parts.push("\n");
        length++;
      }
    }
  }
  // Only text runs, tabs and paragraph boundaries; relationships/macros never loaded.
  function paragraphs(node: Node) {
    if (length > ATTACHMENT_LIMITS.text) return;
    if (node.name === "w:t") walk(node);
    else if (node.name === "w:tab") {
      parts.push("\t");
      length++;
    } else if (node.name === "w:br") {
      parts.push("\n");
      length++;
    } else {
      for (const child of node.children ?? []) paragraphs(child);
      if (node.name === "w:p") {
        parts.push("\n");
        length++;
      }
    }
  }
  paragraphs(root as unknown as Node);
  return parts.join("");
}

export async function pdfText(bytes: Uint8Array): Promise<{ text: string; truncated: boolean }> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
    useWorkerFetch: false,
    stopAtErrors: true,
    maxImageSize: 0,
    verbosity: 0,
  });
  try {
    const pdf = await task.promise;
    const parts: string[] = [];
    let length = 0,
      pages = 0;
    for (let n = 1; n <= Math.min(pdf.numPages, ATTACHMENT_LIMITS.pages); n++) {
      const page = await pdf.getPage(n);
      const stream = page.streamTextContent({ disableNormalization: false });
      const reader = stream.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const item of value.items) {
            if ("str" in item) {
              const part = item.str + (item.hasEOL ? "\n" : " ");
              parts.push(part.slice(0, ATTACHMENT_LIMITS.text + 1 - length));
              length += part.length;
            }
            if (length > ATTACHMENT_LIMITS.text) break;
          }
          if (length > ATTACHMENT_LIMITS.text) break;
        }
      } finally {
        await reader.cancel();
        page.cleanup();
      }
      pages++;
      if (length > ATTACHMENT_LIMITS.text) break;
      parts.push("\n");
    }
    return {
      text: parts.join(""),
      truncated: pages < pdf.numPages || length > ATTACHMENT_LIMITS.text,
    };
  } finally {
    await task.destroy();
  }
}
