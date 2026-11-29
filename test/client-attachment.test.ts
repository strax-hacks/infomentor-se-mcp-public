import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CookieJar } from "tough-cookie";
import { InfoMentorClient } from "../src/client.js";
import { captureSession, writeSession } from "../src/session.js";

for (const mode of [
  "ok",
  "missing",
  "malformed",
  "redirect",
  "wrong-child",
  "rotated-cookie",
] as const) {
  test(`production attachment adapter ${mode}: exact child, fresh feed, restoration`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "im-attachment-"));
    const sessionFile = join(dir, "session.json");
    const saved = captureSession(new CookieJar());
    saved.accountId = "parent";
    saved.selectedChildId = "b";
    await writeSession(saved, sessionFile);
    let selected = "b";
    let downloads = 0;
    const client = new InfoMentorClient({
      sessionFile,
      fetch: async (input, init) => {
        const url = new URL(String(input));
        if (mode === "rotated-cookie" && downloads > 0)
          expect(new Headers(init?.headers).get("cookie")).toContain("attachment-session=renewed");
        if (url.pathname.includes("SwitchPupil")) {
          selected = mode === "wrong-child" ? "b" : url.pathname.endsWith("/1") ? "a" : "b";
          return new Response(null, {
            status: 302,
            headers: { location: "https://hub.infomentor.se/" },
          });
        }
        if (url.pathname === "/")
          return new Response(
            `<script>IMHome.home.homeData = ${JSON.stringify({ account: { currentUser: { id: "parent" }, pupils: ["a", "b"].map((id, i) => ({ id, name: id, selected: id === selected, switchPupilUrl: `/Account/PupilSwitcher/SwitchPupil/${i + 1}` })) }, apps: [] })}; IMHome.home.init(IMHome.home.homeData);</script>`,
          );
        if (url.pathname === "/Communication/News/GetNewsList") {
          expect(selected).toBe("a");
          expect(JSON.parse(String(init?.body))).toEqual({
            pageSize: -1,
            sortBy: "lastPublishDate___SORT_DESC",
          });
          return Response.json({
            items:
              mode === "missing"
                ? []
                : [
                    {
                      id: 7,
                      title: "Synthetic",
                      content: "",
                      publishedDate: "2026-10-20",
                      publishedBy: "School",
                      attachments: [
                        {
                          name: "homework.txt",
                          url:
                            mode === "malformed"
                              ? "https://evil.test/file"
                              : "/Resources/Resource/Download/11?api=IM2&ModuleType=NewsItem&ConnectionId=7",
                        },
                      ],
                    },
                  ],
          });
        }
        if (url.pathname.startsWith("/Resources/")) {
          downloads++;
          expect(selected).toBe("a");
          expect(init?.redirect).toBe("manual");
          return mode === "redirect"
            ? new Response(null, { status: 302, headers: { location: "https://evil.test" } })
            : new Response("Synthetic homework", {
                headers:
                  mode === "rotated-cookie"
                    ? { "set-cookie": "attachment-session=renewed; Path=/; Secure; HttpOnly" }
                    : {},
              });
        }
        throw new Error("Unexpected request");
      },
    });
    try {
      if (["missing", "malformed", "wrong-child"].includes(mode)) {
        await expect(
          client.readNewsAttachment({ childId: "a", newsId: 7, attachmentId: "11" }),
        ).rejects.toThrow();
        expect(downloads).toBe(0);
      } else {
        const result = await client.readNewsAttachment({
          childId: "a",
          newsId: 7,
          attachmentId: "11",
        });
        expect(result.status).toBe(mode === "redirect" ? "fetch_failed" : "extracted");
      }
      expect(selected).toBe("b");
    } finally {
      await client.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
}
