// What a shared link and a browser tab read: the tags in the HTML of the server, the images, and the texts they use.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { text } from "../app/texts";
import TEXTS from "../app/texts.json";

const APP = path.resolve(__dirname, "../app");
const SITE = "https://rally.lucas-attali.me";
const TITLE = text("meta.title"), DESCRIPTION = text("meta.description"), IMAGE_ALT = text("meta.imageAlt");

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

  test("one share image, the same for both, at an absolute address that the site serves", async ({ page, request }) => {
    const address = await contentOf(page, "og:image");
    const { origin, pathname } = new URL(address!); // the query, which Next.js adds, changes with the image
    expect(origin + pathname).toBe(`${SITE}/opengraph-image.png`);
    expect(await contentOf(page, "twitter:image")).toBe(address);
    expect((await request.get(pathname)).status()).toBe(200);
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
  ["opengraph-image.png", "image/png", [1200, 630]],
  ["apple-icon.png", "image/png", [180, 180]],
  ["icon.svg", "image/svg+xml", null],
  ["favicon.ico", "image/x-icon", null],
] as const) {
  test(`${file} is served as it is in the repository, with its type`, async ({ request }) => {
    const response = await request.get(`/${file}`);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toBe(type);
    const body = await response.body();
    expect(body.equals(readFileSync(path.join(APP, file)))).toBe(true);
    // The header of a PNG gives its width, then its height.
    if (size) expect([body.readUInt32BE(16), body.readUInt32BE(20)]).toEqual(size);
  });
}

test("every text is used by the interface", () => {
  const code = readdirSync(APP).filter((file) => /\.tsx?$/.test(file)).map((file) => readFileSync(path.join(APP, file), "utf8")).join("\n");
  expect(Object.keys(TEXTS).filter((id) => !code.includes(`"${id}"`))).toEqual([]);
});
