"""Instagram Downloader API (Flask, untuk Termux). Jalankan: python app_termux.py"""

import os
import re
from urllib.parse import urlparse

import instaloader
import requests
from flask import Flask, Response, abort, jsonify, request, url_for
from werkzeug.middleware.proxy_fix import ProxyFix

app = Flask(__name__)
# agar link download memakai https di belakang proxy hosting
app.wsgi_app = ProxyFix(app.wsgi_app, x_proto=1, x_host=1)

loader = instaloader.Instaloader(max_connection_attempts=1, request_timeout=30)

if username := os.getenv("IG_USERNAME"):
    loader.load_session_from_file(username)

PATH_PATTERN = re.compile(r"^/(?:[\w.]+/)?(?:p|reel|reels|tv)/([\w-]+)/?$")


def get_shortcode(url: str) -> str:
    parsed = urlparse(url.strip())
    match = PATH_PATTERN.match(parsed.path)
    if parsed.hostname not in {"instagram.com", "www.instagram.com"} or not match:
        abort(400, "URL harus berupa link post/reel Instagram")
    return match.group(1)


def fetch_post(url: str) -> dict:
    shortcode = get_shortcode(url)
    try:
        post = instaloader.Post.from_shortcode(loader.context, shortcode)

        if post.typename == "GraphSidecar":  # carousel
            items = [(n.is_video, n.video_url, n.display_url)
                     for n in post.get_sidecar_nodes()]
        else:
            items = [(post.is_video,
                      post.video_url if post.is_video else None,
                      post.url)]

        media = [
            {
                "index": i,
                "type": "video" if is_video else "image",
                "url": video_url if is_video else image_url,
                "thumbnail": image_url,
            }
            for i, (is_video, video_url, image_url) in enumerate(items)
        ]

        return {
            "shortcode": shortcode,
            "owner": post.owner_username,
            "caption": post.caption,
            "likes": post.likes,
            "date": post.date_utc.isoformat() + "Z",
            "media": media,
        }
    except instaloader.exceptions.InstaloaderException as e:
        abort(502, f"Gagal mengambil data dari Instagram: {e}")


@app.errorhandler(400)
@app.errorhandler(404)
@app.errorhandler(502)
def handle_error(e):
    return jsonify(error=e.description), e.code


@app.get("/api/ig")
def instagram():
    url = request.args.get("url", "")
    data = fetch_post(url)

    # Tanpa index: tampilkan info beserta link download tiap media
    if "index" not in request.args:
        for m in data["media"]:
            m["download_url"] = url_for(
                "instagram", url=url, index=m["index"], _external=True
            )
        return jsonify(data)

    # Dengan index: unduh file
    index = request.args.get("index", -1, type=int)
    if not 0 <= index < len(data["media"]):
        abort(404, "Index media tidak ditemukan")

    item = data["media"][index]
    try:
        upstream = requests.get(item["url"], stream=True, timeout=30)
        upstream.raise_for_status()
    except requests.RequestException:
        abort(502, "Gagal mengunduh file media")

    ext, mime = (("mp4", "video/mp4") if item["type"] == "video"
                 else ("jpg", "image/jpeg"))
    response = Response(upstream.iter_content(64 * 1024), mimetype=mime)
    response.headers["Content-Disposition"] = (
        f'attachment; filename="{data["shortcode"]}_{index}.{ext}"'
    )
    response.call_on_close(upstream.close)
    return response


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=8000)
