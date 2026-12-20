const express = require("express");
const { Readable } = require("stream");
const app = express();

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

function parseShortcode(input) {
  try {
    const u = new URL(input);
    const okHost = ["instagram.com", "instagr.am"].some(
      (h) => u.hostname === h || u.hostname.endsWith("." + h)
    );
    if (!okHost || !["http:", "https:"].includes(u.protocol)) return null;
    const m = u.pathname.match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

const unescapeJson = (s) => {
  try { return JSON.parse('"' + s + '"'); } catch { return s; }
};
const unescapeHtml = (s) => s.replace(/&amp;/g, "&");

// Ambil media dari halaman embed (hanya untuk post PUBLIK).
async function getMedia(shortcode) {
  const res = await fetch(`https://www.instagram.com/p/${shortcode}/embed/captioned/`, {
    headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9" },
  });
  if (!res.ok) throw new Error("Instagram merespons " + res.status);
  const html = await res.text();

  const videoMatch = html.match(/"video_url":"([^"]+)"/);
  const video = videoMatch ? unescapeJson(videoMatch[1]) : null;

  const images = new Set();
  for (const m of html.matchAll(/"display_url":"([^"]+)"/g)) images.add(unescapeJson(m[1]));
  const imgTag = html.match(/class="EmbeddedMediaImage"[^>]*src="([^"]+)"/);
  if (imgTag) images.add(unescapeHtml(imgTag[1]));

  const user = html.match(/"username":"([^"]+)"/);
  if (!video && images.size === 0)
    throw new Error("Media tidak ditemukan. Post mungkin private, dihapus, atau Instagram memblokir request.");

  return {
    shortcode,
    username: user ? user[1] : null,
    video,
    images: [...images],
    type: video ? "video" : "image",
  };
}

function getCode(req, res) {
  const code = parseShortcode(req.query.url || "");
  if (!code) {
    res.status(400).json({ error: "Parameter 'url' harus link post/reel Instagram yang valid" });
    return null;
  }
  return code;
}

app.get("/", (req, res) => {
  res.json({
    endpoints: {
      info: "/api/instagram?url=<link>",
      download: "/api/download?url=<link>&type=video|image&index=0",
    },
  });
});

// Diagnosa: /api/debug?url=<link>
app.get("/api/debug", async (req, res) => {
  const code = getCode(req, res);
  if (!code) return;
  try {
    const r = await fetch(`https://www.instagram.com/p/${code}/embed/captioned/`, {
      headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9" },
      redirect: "manual",
    });
    const html = await r.text();
    res.json({
      status: r.status,
      location: r.headers.get("location"),
      length: html.length,
      hasVideoUrl: html.includes("video_url"),
      hasDisplayUrl: html.includes("display_url"),
      hasEmbeddedImage: html.includes("EmbeddedMediaImage"),
      looksLikeLogin: /login|challenge|checkpoint/i.test(html.slice(0, 5000)),
      snippet: html.slice(0, 600),
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get("/api/instagram", async (req, res) => {
  const code = getCode(req, res);
  if (!code) return;
  try {
    res.json({ success: true, data: await getMedia(code) });
  } catch (e) {
    res.status(502).json({ success: false, error: e.message });
  }
});

app.get("/api/download", async (req, res) => {
  const code = getCode(req, res);
  if (!code) return;
  const type = req.query.type || "video";
  const index = Number(req.query.index || 0);
  try {
    const m = await getMedia(code);
    let target, ext, mime;
    if (type === "video") [target, ext, mime] = [m.video, "mp4", "video/mp4"];
    else if (type === "image") [target, ext, mime] = [m.images[index], "jpg", "image/jpeg"];
    else return res.status(400).json({ error: "type harus video atau image" });
    if (!target) return res.status(404).json({ error: `Media '${type}' tidak tersedia` });

    const file = await fetch(target, { headers: { "User-Agent": UA } });
    if (!file.ok || !file.body) throw new Error("Gagal mengunduh file");
    res.setHeader("Content-Type", mime);
    res.setHeader("Content-Disposition", `attachment; filename="instagram_${code}${type === "image" ? "_" + index : ""}.${ext}"`);
    Readable.fromWeb(file.body).pipe(res);
  } catch (e) {
    res.status(502).json({ success: false, error: e.message });
  }
});

if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log(`Server di http://localhost:${port}`));
}

module.exports = app;
