/* Só do checklist da máquina (/m/<código>): guarda a página e a lista para
   abrirem sem sinal. Nada do CRM passa por aqui — o alcance é "/m/". */
const C = "maquinas-1";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || !/^\/m\/(?!a\/)/.test(new URL(e.request.url).pathname)) return;   // a autorização nunca vem de cópia guardada
  e.respondWith((async () => {
    const cache = await caches.open(C);
    const rede = fetch(e.request).then(r => { if (r.ok) cache.put(e.request, r.clone()); return r; });
    // Sinal fraco é pior que sem sinal: passados 5 segundos, abre o que está guardado.
    const demora = new Promise(ok => setTimeout(async () => { const g = await cache.match(e.request); if (g) ok(g); }, 5000));
    try { const r = await Promise.race([rede, demora]); if (r.status < 500) return r; return (await cache.match(e.request)) || r; }
    catch (erro) { const g = await cache.match(e.request); if (g) return g; throw erro; }
  })());
});
