# Major Cyber Lounge — демо онлайн-брони

- `index.html` — страница (формат Claude Artifact), `plan.jpg` — план клуба.
- `build.py` — собирает обычный сайт в `dist/` (полный HTML, плашка «демо», noindex).
- `worker/` — Cloudflare Worker, который отдаёт `dist/` (страница и план вшиты в воркер).

Деплой:

```bash
python3 build.py
cd worker && npx wrangler@3.99.0 deploy
```

Сейчас развёрнуто: https://major-booking-demo.imakanovr.workers.dev
