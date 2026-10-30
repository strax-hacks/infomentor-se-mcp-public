import { expect, test } from "bun:test";
import { zipSync, strToU8 } from "fflate";
import {
  readNewsAttachment,
  readNewsAttachments,
  type AttachmentSource,
} from "../src/attachments.js";
const request = { childId: "child-a", newsId: 7, attachmentId: "11" };
const path = "Resources/Resource/Download/11?api=IM2&ModuleType=NewsItem&ConnectionId=7";
function source(name: string, body: Uint8Array | string, url = `/${path}`): AttachmentSource {
  return {
    rediscover: async (childId) => ({
      childId,
      items: [{ id: 7, attachments: [{ title: name, url }] }],
    }),
    download: async () => new Response(body as BodyInit),
  };
}
test("cross-child and non-discovered record fail before download", async () => {
  let downloads = 0;
  const s = source("a.txt", "hello");
  s.download = async () => {
    downloads++;
    return new Response("hello");
  };
  s.rediscover = async () => ({ childId: "child-b", items: [] });
  await expect(readNewsAttachment(request, s)).rejects.toThrow();
  s.rediscover = async () => ({ childId: "child-a", items: [{ id: 8, attachments: [] }] });
  await expect(readNewsAttachment(request, s)).rejects.toThrow();
  expect(downloads).toBe(0);
});
test("SSRF and reference confusion fail closed", async () => {
  for (const url of [
    `https://evil.invalid/${path}`,
    `http://127.0.0.1/${path}`,
    `/${path.replace("ConnectionId=7", "ConnectionId=8")}`,
    `/${path}&ConnectionId=7`,
    `/${path.replace("/11?", "/%31%31?")}`,
  ])
    await expect(readNewsAttachment(request, source("a.txt", "hello", url))).rejects.toThrow();
  await expect(
    readNewsAttachment({ ...request, attachmentId: "../x" }, source("a", "")),
  ).rejects.toThrow();
});
test("declared and streamed byte caps", async () => {
  const s = source("a.txt", "");
  s.download = async () => new Response("small", { headers: { "Content-Length": "999999999" } });
  expect((await readNewsAttachment(request, s)).status).toBe("too_large");
  s.download = async () => new Response(new Uint8Array(10 * 1024 * 1024 + 1));
  expect((await readNewsAttachment(request, s)).status).toBe("too_large");
});
test("signature mismatch, HTML and no text are explicit", async () => {
  expect((await readNewsAttachment(request, source("a.pdf", "not PDF"))).status).toBe(
    "invalid_format",
  );
  expect((await readNewsAttachment(request, source("a.txt", "<html>login</html>"))).status).toBe(
    "invalid_format",
  );
  expect((await readNewsAttachment(request, source("a.txt", "  "))).status).toBe("no_text");
});
const docx = (xml: string, extra?: Uint8Array) =>
  zipSync({ "word/document.xml": strToU8(xml), ...(extra ? { extra } : {}) });
test("DOCX useful paragraphs and entity decoding", async () => {
  const result = await readNewsAttachment(
    request,
    source(
      "a.docx",
      docx(
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Hej &amp; tack</w:t></w:r></w:p><w:p><w:r><w:t>Nästa</w:t></w:r></w:p></w:document>',
      ),
    ),
  );
  expect(result.text).toBe("Hej & tack\nNästa");
  expect(result.status).toBe("extracted");
});
test("DOCX bombs and DTDs fail closed", async () => {
  expect(
    (
      await readNewsAttachment(
        request,
        source("a.docx", docx("<x/>", new Uint8Array(41 * 1024 * 1024))),
      )
    ).status,
  ).toBe("too_large");
  expect(
    (
      await readNewsAttachment(
        request,
        source("a.docx", docx('<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>')),
      )
    ).status,
  ).toBe("extraction_failed");
});
function pdf(content: string): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [i, obj] of objects.entries()) {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return strToU8(out);
}
test("PDF useful text and image-only OCR status", async () => {
  expect(
    (
      await readNewsAttachment(
        request,
        source("a.pdf", pdf("BT /F1 12 Tf 72 720 Td (Hello school) Tj ET")),
      )
    ).text,
  ).toContain("Hello school");
  expect((await readNewsAttachment(request, source("a.pdf", pdf("")))).status).toBe("ocr_required");
  expect((await readNewsAttachment(request, source("a.pdf", "%PDF-broken"))).status).toBe(
    "extraction_failed",
  );
});
test("batch limits count and cumulative text", async () => {
  const results = await readNewsAttachments(
    Array.from({ length: 11 }, () => request),
    source("a.txt", "x".repeat(25000)),
  );
  expect(results.reduce((n, r) => n + (r.text?.length ?? 0), 0)).toBeLessThanOrEqual(60000);
  expect(results[10]!.status).toBe("limit_reached");
});
