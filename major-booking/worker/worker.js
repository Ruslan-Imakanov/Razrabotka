// Serves the static booking demo (page + floor plan) from one Worker.
import html from "../dist/index.html";
import plan from "../dist/plan.jpg";

const SEC = {
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin"
};

export default {
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/plan.jpg") {
      return new Response(plan, { headers: { ...SEC, "content-type": "image/jpeg", "cache-control": "public, max-age=86400" } });
    }
    if (pathname === "/robots.txt") {
      return new Response("User-agent: *\nDisallow: /\n", { headers: { ...SEC, "content-type": "text/plain; charset=utf-8" } });
    }
    if (pathname === "/" || pathname === "/index.html") {
      return new Response(html, { headers: { ...SEC, "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" } });
    }
    return Response.redirect(new URL("/", request.url).toString(), 302);
  }
};
