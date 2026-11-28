"""Build a standalone site (dist/) from the artifact page for static hosting (Cloudflare Pages).

The artifact page is written without <html>/<head>/<body>; this wraps it in a full document,
adds a visible demo banner and noindex so the public demo is not mistaken for the club's real booking.
"""
import pathlib
import re
import shutil

root = pathlib.Path(__file__).parent
src = (root / "index.html").read_text(encoding="utf8")
dist = root / "dist"
shutil.rmtree(dist, ignore_errors=True)
dist.mkdir()

style_end = src.index("</style>") + len("</style>")
head_part, body_part = src[:style_end], src[style_end:]
head_part = head_part.replace('<meta name="claude:viewport-fit-sides" content="cover">\n', "")

banner_css = """
<style>
body { margin: 0; }
.demo-bar { position: relative; z-index: 2; background: #ffd23f; color: #121004; text-align: center; font: 700 12.5px "Manrope", system-ui, sans-serif; padding: 7px 16px; letter-spacing: .02em; }
</style>"""
banner = '<div class="demo-bar">Демо-прототип онлайн-брони компьютерного клуба. Клуб, брони и оплата вымышленные.</div>\n'

html = (
    "<!doctype html>\n<html lang=\"ru\">\n<head>\n<meta charset=\"utf-8\">\n"
    '<meta name="robots" content="noindex, nofollow">\n'
    + head_part
    + banner_css
    + "\n</head>\n<body>\n"
    + banner
    + body_part.lstrip("\n")
    + "</body>\n</html>\n"
)
(dist / "index.html").write_text(html, encoding="utf8")
shutil.copy(root / "plan.jpg", dist / "plan.jpg")
(dist / "robots.txt").write_text("User-agent: *\nDisallow: /\n", encoding="utf8")
print("built", dist, len(html))
