import { Worker } from "node:worker_threads";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { z } from "zod";

export const attachmentRequestSchema = z
  .object({
    childId: z.string().min(1).max(1024),
    newsId: z.number().int().positive().safe(),
    attachmentId: z.string().regex(/^[0-9]{1,128}$/),
  })
  .strict();
export type AttachmentRequest = z.infer<typeof attachmentRequestSchema>;
export const ATTACHMENT_LIMITS = Object.freeze({
  bytes: 10 * 1024 * 1024,
  count: 10,
  expandedBytes: 40 * 1024 * 1024,
  zipEntries: 500,
  text: 20_000,
  totalText: 60_000,
  pages: 50,
});
export const attachmentResultSchema = attachmentRequestSchema.extend({
  name: z.string(),
  status: z.enum([
    "extracted",
    "ocr_required",
    "no_text",
    "too_large",
    "extraction_failed",
    "invalid_format",
    "unsupported_type",
    "fetch_failed",
    "limit_reached",
  ]),
  text: z.string().nullable(),
  truncated: z.boolean(),
  contentSha256: z.string().nullable(),
  bytes: z.number().int().nonnegative(),
  sourcePath: z.string(),
  retrievedAt: z.iso.datetime(),
});
export type AttachmentResult = z.infer<typeof attachmentResultSchema>;
/** Called inside the client's existing authenticated lock and child visitation scope.
 * rediscover MUST select/verify the registered child and read its fresh unfiltered news feed.
 * download MUST use authenticated same-origin HTTP, reject redirects and honor maxBytes/signal.
 * Neither hook may use an attachment-provided URL.
 */
export interface AttachmentSource {
  rediscover(
    childId: string,
    signal?: AbortSignal,
  ): Promise<{ childId: string; items: Array<{ id: number; attachments: unknown[] }> }>;
  download(path: string, maxBytes: number, signal?: AbortSignal): Promise<Response>;
}

export function attachmentIdFromReference(value: unknown, newsId: number): string | undefined {
  if (typeof value !== "string" || /[\\\r\n\t]/.test(value)) return undefined;
  try {
    const url = new URL(value, "https://hub.infomentor.se/");
    const id = /^\/Resources\/Resource\/Download\/([0-9]+)$/.exec(url.pathname)?.[1];
    if (
      url.origin !== "https://hub.infomentor.se" ||
      url.username ||
      url.password ||
      url.hash ||
      !id
    )
      return undefined;
    const entries = [...url.searchParams];
    if (
      entries.length !== 3 ||
      url.searchParams.getAll("api").length !== 1 ||
      url.searchParams.get("api") !== "IM2" ||
      url.searchParams.getAll("ModuleType").length !== 1 ||
      url.searchParams.get("ModuleType") !== "NewsItem" ||
      url.searchParams.getAll("ConnectionId").length !== 1 ||
      url.searchParams.get("ConnectionId") !== String(newsId)
    )
      return undefined;
    return id;
  } catch {
    return undefined;
  }
}

export async function readNewsAttachment(
  input: AttachmentRequest,
  source: AttachmentSource,
  signal?: AbortSignal,
): Promise<AttachmentResult> {
  const request = attachmentRequestSchema.parse(input);
  const feed = await source.rediscover(request.childId, signal);
  if (feed.childId !== request.childId) throw new Error("Attachment child context mismatch.");
  const rows = feed.items.filter((row) => row.id === request.newsId);
  if (rows.length !== 1) throw new Error("Attachment not found in requested child's news.");
  const matches = rows[0]!.attachments.filter(
    (value): value is Record<string, unknown> =>
      !!value &&
      typeof value === "object" &&
      attachmentIdFromReference((value as Record<string, unknown>).url, request.newsId) ===
        request.attachmentId,
  );
  if (matches.length !== 1) throw new Error("Attachment not found in requested child's news.");
  const metadata = matches[0]!;
  const name =
    [metadata.name, metadata.fileName, metadata.title].find(
      (value): value is string => typeof value === "string",
    ) ?? "";
  const sourcePath = `Resources/Resource/Download/${request.attachmentId}?api=IM2&ModuleType=NewsItem&ConnectionId=${request.newsId}`;
  const result: AttachmentResult = {
    ...request,
    name,
    sourcePath,
    status: "fetch_failed",
    text: null,
    truncated: false,
    contentSha256: null,
    bytes: 0,
    retrievedAt: new Date().toISOString(),
  };
  let response: Response;
  try {
    response = await source.download(sourcePath, ATTACHMENT_LIMITS.bytes, signal);
  } catch {
    signal?.throwIfAborted();
    return result;
  }
  // Redirects may be login pages; never parse them or follow a new origin.
  if (
    !response.ok ||
    response.redirected ||
    (response.url && !response.url.startsWith("https://"))
  ) {
    await response.body?.cancel();
    return result;
  }
  if (Number(response.headers.get("content-length")) > ATTACHMENT_LIMITS.bytes) {
    await response.body?.cancel();
    return { ...result, status: "too_large" };
  }
  const reader = response.body?.getReader();
  if (!reader) return result;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      result.bytes += value.byteLength;
      if (result.bytes > ATTACHMENT_LIMITS.bytes) {
        await reader.cancel();
        return { ...result, status: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => {});
    signal?.throwIfAborted();
    return result;
  }
  const bytes = Buffer.concat(chunks);
  result.contentSha256 = createHash("sha256").update(bytes).digest("hex");
  return extractAttachment(result, bytes);
}

function boundedDocumentText(
  extension: "pdf" | "docx",
  bytes: Uint8Array,
): Promise<{ text: string; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const compiled = new URL("./attachment-worker.js", import.meta.url);
    const worker = new Worker(
      existsSync(compiled) ? compiled : new URL("./attachment-worker.ts", import.meta.url),
      {
        workerData: { extension, bytes },
        execArgv: process.execArgv.filter((argument) => !argument.startsWith("--input-type")),
        resourceLimits: {
          maxOldGenerationSizeMb: 128,
          maxYoungGenerationSizeMb: 16,
          stackSizeMb: 4,
        },
        stdout: true,
        stderr: true,
      },
    );
    // Parser diagnostics may contain school text: discard, never forward to MCP stdio.
    worker.stdout?.resume();
    worker.stderr?.resume();
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(new Error("Extraction timed out"));
    }, 10_000);
    const cleanup = () => {
      clearTimeout(timer);
      void worker.terminate();
    };
    worker.once("message", (value) => {
      cleanup();
      if (value.status === "ok" && typeof value.text === "string")
        resolve({ text: value.text, truncated: value.truncated === true });
      else {
        const error = new Error("Document extraction failed");
        if (value.status === "too_large") error.name = "AttachmentTooLarge";
        reject(error);
      }
    });
    worker.once("error", () => {
      cleanup();
      reject(new Error("Document extraction failed"));
    });
    worker.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("Document extraction stopped"));
    });
  });
}

export async function extractAttachment(
  result: AttachmentResult,
  bytes: Uint8Array,
): Promise<AttachmentResult> {
  let text = "";
  const extension = result.name.toLowerCase().split(".").pop();
  try {
    if (extension === "txt" || extension === "csv") {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      let binary = false;
      for (const character of text) {
        const code = character.charCodeAt(0);
        if (code < 32 && code !== 9 && code !== 10 && code !== 13) {
          binary = true;
          break;
        }
      }
      if (binary || /^\s*</.test(text)) return { ...result, status: "invalid_format" };
    } else if (extension === "docx") {
      if (Buffer.from(bytes.subarray(0, 4)).toString("hex") !== "504b0304")
        return { ...result, status: "invalid_format" };
      text = await boundedDocumentText("docx", bytes).then((value) => value.text);
    } else if (extension === "pdf") {
      if (Buffer.from(bytes.subarray(0, 5)).toString() !== "%PDF-")
        return { ...result, status: "invalid_format" };
      const extracted = await boundedDocumentText("pdf", bytes);
      text = extracted.text;
      result = { ...result, truncated: extracted.truncated };
    } else return { ...result, status: "unsupported_type" };
    text = text.trim();
    return {
      ...result,
      status: text ? "extracted" : extension === "pdf" ? "ocr_required" : "no_text",
      text: text.slice(0, ATTACHMENT_LIMITS.text) || null,
      truncated: result.truncated || text.length > ATTACHMENT_LIMITS.text,
    };
  } catch (error) {
    return {
      ...result,
      status:
        error instanceof Error && error.name === "AttachmentTooLarge"
          ? "too_large"
          : "extraction_failed",
    };
  }
}

/** One bounded batch; no persistent cache or ledger. */
export async function readNewsAttachments(
  requests: AttachmentRequest[],
  source: AttachmentSource,
  signal?: AbortSignal,
): Promise<AttachmentResult[]> {
  const results: AttachmentResult[] = [];
  let remaining = ATTACHMENT_LIMITS.totalText;
  for (const [index, input] of requests.entries()) {
    const request = attachmentRequestSchema.parse(input);
    if (index >= ATTACHMENT_LIMITS.count || remaining <= 0) {
      results.push({
        ...request,
        name: "",
        sourcePath: "",
        status: "limit_reached",
        text: null,
        truncated: false,
        bytes: 0,
        contentSha256: null,
        retrievedAt: new Date().toISOString(),
      });
      continue;
    }
    const result = await readNewsAttachment(request, source, signal);
    if (result.text) {
      result.truncated ||= result.text.length > remaining;
      result.text = result.text.slice(0, remaining);
      remaining -= result.text.length;
    }
    results.push(result);
  }
  return results;
}
