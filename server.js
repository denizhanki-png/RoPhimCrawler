// server.js
import express from "express";
import axios from "axios";
import cheerio from "cheerio";
import NodeCache from "node-cache";
import pLimit from "p-limit";

const app = express();
const PORT = process.env.PORT || 10000;
const CACHE = new NodeCache({ stdTTL: 60 * 10 }); // cache 10 phút
const CONCURRENCY = 3;
const limit = pLimit(CONCURRENCY);

// Basic CORS
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  next();
});

// Utility: fetch HTML with safe headers
async function fetchHtml(url) {
  const headers = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/117 Safari/537.36",
    Accept: "text/html,application/xhtml+xml"
  };
  const r = await axios.get(url, { headers, timeout: 15000 });
  return r.data;
}

// Endpoint: root
app.get("/", (req, res) => res.send("Rophim Crawler OK"));

// Endpoint: /movies
// Query: ?page=1&category=phimhay (adjust selectors to the site)
app.get("/movies", async (req, res) => {
  try {
    const page = parseInt(req.query.page || "1", 10);
    // Example target list URL (change if site uses different path)
    const listUrl = `https://www.rophim.mx/phimhay?page=${page}`;

    const cacheKey = `movies:${listUrl}`;
    const cached = CACHE.get(cacheKey);
    if (cached) return res.json(cached);

    const html = await fetchHtml(listUrl);
    const $ = cheerio.load(html);

    const items = [];
    // WARNING: selectors depend on site structure. Update if needed.
    // Example selectors (inspect site and adapt)
    $(".TPostMv, .film-item, .movie-item").each((i, el) => {
      const el$ = $(el);

      // try various common selectors
      const title =
        el$.find(".Title").text().trim() ||
        el$.find(".title").text().trim() ||
        el$.find("h3").text().trim();

      let poster =
        el$.find("img").attr("data-src") ||
        el$.find("img").attr("src") ||
        el$.find("img").attr("data-lazy");

      // normalize relative poster
      if (poster && poster.startsWith("//")) poster = "https:" + poster;
      if (poster && poster.startsWith("/")) poster = "https://www.rophim.mx" + poster;

      let href =
        el$.find("a").attr("href") ||
        el$.find("a").attr("data-href") ||
        el$.find("a").prop("href");

      if (href && href.startsWith("/")) href = "https://www.rophim.mx" + href;

      if (title) {
        items.push({
          title,
          poster: poster || null,
          link: href || null
        });
      }
    });

    // simple de-dup
    const uniq = [];
    const seen = new Set();
    for (const it of items) {
      const key = (it.link || it.title).toString();
      if (!seen.has(key)) {
        seen.add(key);
        uniq.push(it);
      }
    }

    CACHE.set(cacheKey, uniq);
    res.json(uniq);
  } catch (err) {
    console.error("ERR /movies", err.message || err);
    res.status(500).json({ error: "Không thể lấy danh sách phim" });
  }
});

// Endpoint: /detail
// Accepts ?u=<pageUrl> and returns title, poster, description, optionally streams (NOT included)
app.get("/detail", async (req, res) => {
  const url = req.query.u;
  if (!url) return res.status(400).json({ error: "Thiếu tham số u" });

  const cacheKey = `detail:${url}`;
  const cached = CACHE.get(cacheKey);
  if (cached) return res.json(cached);

  try {
    const html = await fetchHtml(url);
    const $ = cheerio.load(html);

    // Example extraction - adapt selectors
    const title =
      $("meta[property='og:title']").attr("content") ||
      $("title").text().trim() ||
      $(".Title").text().trim();

    let poster =
      $("meta[property='og:image']").attr("content") ||
      $(".poster img").attr("src") ||
      $("img").first().attr("src");

    if (poster && poster.startsWith("//")) poster = "https:" + poster;
    if (poster && poster.startsWith("/")) poster = "https://www.rophim.mx" + poster;

    const desc =
      $("meta[property='og:description']").attr("content") ||
      $("meta[name='description']").attr("content") ||
      $(".description").text().trim() ||
      $(".Short").text().trim();

    const result = { title, poster, desc, url };

    // IMPORTANT: Do NOT extract or return direct video stream URLs here unless you are permitted.
    // If you want to locate a stream in the HTML you may inspect the page manually.

    CACHE.set(cacheKey, result);
    res.json(result);
  } catch (err) {
    console.error("ERR /detail", err.message || err);
    res.status(500).json({ error: "Không lấy được chi tiết phim" });
  }
});

// Rate-limited bulk detail fetch example (careful with requests)
app.get("/bulk-details", async (req, res) => {
  const urlsParam = req.query.urls;
  if (!urlsParam) return res.status(400).json({ error: "Thiếu urls (comma-separated)" });

  const urls = urlsParam.split(",").map(u => u.trim()).filter(Boolean);
  const tasks = urls.map(u =>
    limit(async () => {
      try {
        const cacheKey = `detail:${u}`;
        const cached = CACHE.get(cacheKey);
        if (cached) return cached;
        const html = await fetchHtml(u);
        const $ = cheerio.load(html);
        const title = $("meta[property='og:title']").attr("content") || $("title").text().trim();
        return { url: u, title };
      } catch (e) {
        return { url: u, error: (e.message || "err") };
      }
    })
  );

  const out = await Promise.all(tasks);
  res.json(out);
});

app.listen(PORT, () => console.log(`Rophim crawler listening on ${PORT}`));
