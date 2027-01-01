// What a shared link and a browser tab read: the tags in the HTML of the server, the images, and the texts they use.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { text } from "../app/texts";
import TEXTS from "../app/texts.json";

const APP = path.resolve(__dirname, "../app");
const SITE = "https://rally.lucas-attali.me";
const TITLE = text("meta.home.title"), DESCRIPTION = text("meta.home.description"), IMAGE_ALT = text("meta.imageAlt");

/** The site serves `file`, unchanged, at `address`. */
async function expectServed(request: APIRequestContext, address: string, file: string, type: string, size: readonly number[] | null) {
  const response = await request.get(address);
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toBe(type);
  const body = await response.body();
  expect(body.equals(readFileSync(path.join(APP, file)))).toBe(true);
  // The header of a PNG gives its width, then its height.
  if (size) expect([body.readUInt32BE(16), body.readUInt32BE(20)]).toEqual(size);
}

test.describe("the HTML of the server", () => {
  test.use({ javaScriptEnabled: false });
  test.beforeEach(async ({ page }) => { await page.goto("/"); });

  /** The value of a tag that must be there once in the whole page, and in its head. */
  async function contentOf(page: Page, name: string): Promise<string | null> {
    const tag = page.locator(`meta[name="${name}"], meta[property="${name}"]`);
    await expect(tag).toHaveCount(1);
    await expect(page.locator("head").locator(tag)).toHaveCount(1);
    return tag.getAttribute("content");
  }

  test("the language and the title", async ({ page }) => {
    await expect(page.locator("html")).toHaveAttribute("lang", "en-AU");
    await expect(page.locator("title")).toHaveCount(1);
    expect(await page.locator("head > title").textContent()).toBe(TITLE);
  });

  for (const [name, value] of Object.entries({
    "description": DESCRIPTION,
    "og:title": TITLE,
    "og:description": DESCRIPTION,
    "og:site_name": text("meta.siteName"),
    "og:url": SITE,
    "og:type": "website",
    "og:locale": "en_AU",
    "og:image:alt": IMAGE_ALT,
    "og:image:type": "image/png",
    "og:image:width": "1200",
    "og:image:height": "630",
    "twitter:card": "summary_large_image",
    "twitter:title": TITLE,
    "twitter:description": DESCRIPTION,
    "twitter:image:alt": IMAGE_ALT,
    "twitter:image:type": "image/png",
    "twitter:image:width": "1200",
    "twitter:image:height": "630",
  })) {
    test(`${name}, once`, async ({ page }) => {
      expect(await contentOf(page, name)).toBe(value);
    });
  }

  test("one share image, the same for both, that the site serves as it is in the repository", async ({ page, request }) => {
    const address = await contentOf(page, "og:image");
    expect(await contentOf(page, "twitter:image")).toBe(address);
    const { origin, pathname, search } = new URL(address!); // not a relative address: that would throw
    expect(origin).toBe(SITE);
    await expectServed(request, pathname + search, "share-image.png", "image/png", [1200, 630]);
  });

  test("the alternative text comes after its image", async ({ page }) => {
    const names = await page.locator("meta").evaluateAll((tags) =>
      tags.map((tag) => tag.getAttribute("property") ?? tag.getAttribute("name")));
    for (const image of ["og:image", "twitter:image"]) {
      expect(names).toContain(image);
      expect(names.indexOf(`${image}:alt`)).toBeGreaterThan(names.indexOf(image));
    }
  });

  test("three icons, one tag each, that the site serves", async ({ page, request }) => {
    const icons = await page.locator('link[rel~="icon"], link[rel^="apple-touch-icon"]').evaluateAll((links) =>
      links.map((link) => ({ rel: link.getAttribute("rel"), href: link.getAttribute("href")! })));
    const found = icons.map(({ rel, href }) => `${rel} ${new URL(href, SITE).pathname}`).sort();
    expect(found).toEqual(["apple-touch-icon /apple-icon.png", "icon /favicon.ico", "icon /icon.svg"]);
    for (const { href } of icons) expect((await request.get(href)).status()).toBe(200);
  });
});

for (const [file, type, size] of [
  ["apple-icon.png", "image/png", [180, 180]],
  ["icon.svg", "image/svg+xml", null],
  ["favicon.ico", "image/x-icon", null],
] as const) {
  test(`${file} is served as it is in the repository, with its type`, async ({ request }) => {
    await expectServed(request, `/${file}`, file, type, size);
  });
}

const TITLES = {
  "/": ["Rally: a shared match companion", "Follow live Australian football or a basketball replay with everyone else. Make predictions and climb the leaderboard.", SITE],
  "/basketball/replay": ["Rally: basketball replay", "Everyone sees the same second of a replay: France v Australia, 2019 FIBA World Cup bronze medal game. Make three predictions and climb the leaderboard.", `${SITE}/basketball/replay`],
  "/campaign": ["Rally: campaign results", "Real numbers from a made-up sponsor: views, pick rate and correct picks for one Rally prediction.", `${SITE}/campaign`],
};
for (const [address, [title, description, url]] of Object.entries(TITLES)) {
  test.describe(`the HTML of the server: ${address}`, () => {
    test.use({ javaScriptEnabled: false });
    test("its title, its description and its address, and the share image", async ({ page }) => {
      await page.goto(address);
      const tagsOf = (name: string) => page.locator(`meta[name="${name}"], meta[property="${name}"]`).evaluateAll((tags) => tags.map((tag) => (tag as HTMLMetaElement).content));
      expect(await page.locator("title").allTextContents()).toEqual([title]);
      for (const name of ["og:title", "twitter:title"]) expect(await tagsOf(name)).toEqual([title]);
      for (const name of ["description", "og:description", "twitter:description"]) expect(await tagsOf(name)).toEqual([description]);
      expect(await tagsOf("og:url")).toEqual([url]);
      for (const name of ["og:image", "twitter:image"]) expect(await tagsOf(name)).toEqual([expect.stringMatching(/share-image.*\.png/)]);
    });
  });
}

test.describe("the HTML of the server: /australian-football", () => {
  test.use({ javaScriptEnabled: false });
  test("its title, its description and its address, without a share image", async ({ page }) => {
    await page.goto("/australian-football");
    const tags = await page.locator("meta").evaluateAll((all) => all.map((tag) => [tag.getAttribute("property") ?? tag.getAttribute("name"), (tag as HTMLMetaElement).content])
      .filter(([name]) => /^(description|og:|twitter:)/.test(name ?? "")));
    const title = "Rally: Australian football", description = "Live Australian football scores with predictions on every quarter and a shared leaderboard.";
    expect(await page.locator("title").allTextContents()).toEqual([title]);
    expect(Object.fromEntries(tags)).toEqual({
      description, "og:title": title, "og:description": description, "og:url": `${SITE}/australian-football`, "og:site_name": "Rally", "og:type": "website",
      "og:locale": "en_AU", "twitter:card": "summary", "twitter:title": title, "twitter:description": description,
    });
  });
});

test("every text is used by the interface", () => {
  const files = readdirSync(APP, { recursive: true, encoding: "utf8" });
  const code = files.filter((file) => /\.tsx?$/.test(file)).map((file) => readFileSync(path.join(APP, file), "utf8")).join("\n");
  expect(Object.keys(TEXTS).filter((id) => !code.includes(`"${id}"`))).toEqual([]);
});
