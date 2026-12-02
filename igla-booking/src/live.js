'use strict';
/** Живые обновления (Server-Sent Events): когда стол заняли или освободили, все открытые страницы обновляют схему. */
// perIp с запасом: у мобильных операторов много абонентов выходят в интернет с одного адреса
function createLive({ maxClients = 3000, perIp = 60, heartbeatMs = 25000 } = {}) {
  const clients = new Set();
  const byIp = new Map();

  const timer = setInterval(() => {
    for (const c of clients) { try { c.res.write(': ping\n\n'); } catch { /* закроется само */ } }
  }, heartbeatMs);
  timer.unref();

  function subscribe(req, res, ip, headers = {}) {
    if (clients.size >= maxClients || (byIp.get(ip) || 0) >= perIp) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '30', ...headers });
      res.end('busy');
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...headers,
    });
    res.write('retry: 5000\n\n');
    const c = { res, ip };
    clients.add(c);
    byIp.set(ip, (byIp.get(ip) || 0) + 1);
    const done = () => {
      if (!clients.delete(c)) return;
      const n = (byIp.get(ip) || 1) - 1;
      if (n > 0) byIp.set(ip, n); else byIp.delete(ip);
    };
    req.on('close', done);
    res.on('error', done);
  }

  function broadcast(event, data) {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) { try { c.res.write(msg); } catch { /* клиент отвалился */ } }
  }

  return {
    subscribe,
    broadcast,
    changed(session) { if (session) broadcast('change', { film: session.film_id, session: session.id }); },
    count: () => clients.size,
    close() { clearInterval(timer); for (const c of clients) { try { c.res.end(); } catch { /* */ } } clients.clear(); },
  };
}

module.exports = { createLive };
