import { expect, test } from "bun:test";
import { readNewsAttachment } from "../src/attachments.js";

test("rediscover exact child/news attachment and extract UTF-8 text with hash", async () => {
  const result = await readNewsAttachment(
    { childId: "child-a", newsId: 7, attachmentId: "11" },
    {
      rediscover: async (childId) => ({
        childId,
        items: [
          {
            id: 7,
            attachments: [
              {
                title: "note.txt",
                url: "/Resources/Resource/Download/11?api=IM2&ModuleType=NewsItem&ConnectionId=7",
              },
            ],
          },
        ],
      }),
      download: async (path) => {
        expect(path).toBe(
          "Resources/Resource/Download/11?api=IM2&ModuleType=NewsItem&ConnectionId=7",
        );
        return new Response("Hej skolan!");
      },
    },
  );
  expect(result.status).toBe("extracted");
  expect(result.text).toBe("Hej skolan!");
  expect(result.contentSha256).toMatch(/^[a-f0-9]{64}$/);
  expect(result.childId).toBe("child-a");
});
