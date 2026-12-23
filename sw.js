/* Service worker de la app de campo NLC — versión 2026-12-23-z62.
- Abre sin internet: responde con lo guardado y, si hay internet, actualiza la copia en segundo plano.
- Toda apertura de la app (…/, …/index.html, …/index.html?x=1) usa la MISMA copia "index.html", así que también
se actualiza cuando se entra por la dirección de la carpeta.
- Las peticiones con cache:"no-store" (la comprobación de versión nueva que hace la página) van directo a la red.
- Al cambiar CACHE (cada versión) se borran las copias viejas. */
const VERSION = "2026-12-23-z62";
const CACHE = "nlc-form-" + VERSION;
const BASE = ["./index.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./icon-maskable-512.png"];
self.addEventListener("install", e => {
e.waitUntil(caches.open(CACHE).then(c => c.addAll(BASE.map(u => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
const req = e.request; if (req.method !== "GET") return;
const url = new URL(req.url); if (url.origin !== location.origin) return;
if (req.cache === "no-store") return;
const nav = req.mode === "navigate";
const key = nav ? new URL("./index.html", self.registration.scope).href : req;
e.respondWith((async () => {
const c = await caches.open(CACHE);
const hit = await c.match(key, { ignoreSearch: true });
/* una petición "navigate" no se puede copiar con otras opciones: se pide index.html directamente, sin la caché HTTP del navegador */
const pedido = nav ? new Request(key, { cache: "no-cache", credentials: "same-origin" }) : new Request(req, { cache: "no-cache" });
const red = fetch(pedido).then(r => { if (r && r.ok) return c.put(key, r.clone()).then(() => r, () => r); return r; }).catch(() => null);
if (hit) { e.waitUntil(red); return hit; }
return (await red) || new Response("Sin internet y esta página aún no está guardada en el teléfono.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
})());
});

/* ===== z62 · envío con la app cerrada (Background Sync) =====
   Solo actúa si la app no está a la vista. La dirección y la clave se leen de la copia guardada de index.html (no se escriben aquí).
   Usa la misma cola (nlc_cola), el mismo candado (nlc-envio) y el mismo formato que la app; si un caso ya llegó, el sistema contesta YA_RECIBIDO. */
self.addEventListener("sync", e => { if (e.tag === "nlc-envio") e.waitUntil(fondoEnviar()); });
const FATAL = /^(cuerpo_invalido|zip_demasiado_grande|nombre_invalido|sha256_invalido|zip_invalido|no_es_zip|json_invalido|version_no_soportada)$/;
async function fondoVisible() { return (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).some(c => c.visibilityState === "visible"); }
async function fondoConfig() {
  const r = await caches.match(new URL("./index.html", self.registration.scope).href, { ignoreSearch: true }); if (!r) return null;
  const t = await r.text(), g = x => (x.exec(t) || [])[1] || "";
  const c = { url: g(/let ENDPOINT="([^"]+)"/), k: g(/const ENVIO_CLAVE="([^"]+)"/), max: Number(g(/const ENVIO_MAX=(\d+)/)) || 30000000, ver: g(/const APP_VER="([^"]+)"/) };
  return /^https:\/\/script\.google\.com\//.test(c.url) && c.k.length >= 24 ? c : null;
}
function fondoBD() { return new Promise(res => { let nueva = false; const q = indexedDB.open("nlc_cola"); q.onupgradeneeded = () => { nueva = true; q.transaction.abort(); };
  q.onsuccess = () => { const db = q.result; db.onversionchange = () => db.close(); res(db); }; q.onerror = () => res(null); q.onblocked = () => res(null); }); }
const fondoTx = (db, st, modo, fn) => new Promise((ok, no) => { const t = db.transaction(st, modo); let o = null; fn(t.objectStore(st), v => { o = v; }); t.oncomplete = () => ok(o); t.onerror = t.onabort = () => no(t.error || new Error("bd")); });
const fondoAnota = (db, id, p) => fondoTx(db, "m", "readwrite", s => { const q = s.get(id); q.onsuccess = () => { if (q.result) s.put(Object.assign(q.result, p)); }; });
async function fondoCuerpo(blob, nombre, k) {
  const u = new Uint8Array(await blob.arrayBuffer()), h = new Uint8Array(await crypto.subtle.digest("SHA-256", u)), sha = Array.from(h).map(b => b.toString(16).padStart(2, "0")).join("");
  const p = ['{"v":1,"k":' + JSON.stringify(k) + ',"nombre":' + JSON.stringify(nombre) + ',"sha256":"' + sha + '","zip_b64":"'];
  for (let i = 0; i < u.length; i += 49152) { const f = Math.min(i + 49152, u.length); let s = ""; for (let j = i; j < f; j += 16384) s += String.fromCharCode.apply(null, u.subarray(j, Math.min(j + 16384, f))); p.push(btoa(s)); }
  p.push('"}'); return { cuerpo: new Blob(p, { type: "text/plain;charset=utf-8" }), sha };
}
async function fondoEnviar() {
  if (await fondoVisible()) return;                      /* la app está abierta: envía ella; al ocultarse lo vuelve a pedir */
  const cfg = await fondoConfig(); if (!cfg) return;
  const tarea = async () => {
    const db = await fondoBD(); if (!db) return;
    let repetir = false, enviados = 0;
    try {
      const L = (await fondoTx(db, "m", "readonly", (s, o) => { const q = s.getAll(); q.onsuccess = () => o(q.result); }) || []).filter(m => m.estado === "pendiente" && m.fatal !== cfg.ver).sort((a, b) => a.id - b.id);
      for (const m of L) {
        if (await fondoVisible()) break;
        const p = await fondoTx(db, "p", "readonly", (s, o) => { const q = s.get(m.id); q.onsuccess = () => o(q.result); });
        if (!p || !p.blob || p.blob.size > cfg.max) continue;   /* la app lo explica al abrirse */
        let j = null, sha = "";
        try {
          const b = await fondoCuerpo(p.blob, p.nombre, cfg.k); sha = b.sha;
          const r = await fetch(cfg.url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: b.cuerpo, redirect: "follow" });
          j = JSON.parse(await r.text());
        } catch (e) { repetir = true; break; }
        const t = Date.now(), n = (m.intentos || 0) + 1;
        if (j && j.ok && (j.estado === "RECIBIDO" || j.estado === "YA_RECIBIDO")) { await fondoAnota(db, m.id, { estado: "enviado", enviadoEn: t, archivo: j.archivo || "", ya: j.estado === "YA_RECIBIDO", sha, err: "", prox: 0, fatal: "", intentos: n, ult: t, fondo: 1 }); enviados++; continue; }
        const err = String((j && j.error) || "respuesta"), fin = FATAL.test(err);
        await fondoAnota(db, m.id, { err, ult: t, intentos: n, prox: fin ? 0 : t + 60000, fatal: fin ? cfg.ver : "" });
        if (!fin) { repetir = true; break; }
      }
    } finally { db.close(); }
    if (enviados) (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).forEach(c => c.postMessage("nlc-envio-fondo"));
    if (repetir) throw new Error("reintentar");           /* el navegador lo repite más tarde */
  };
  if (navigator.locks) { const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 90000); return navigator.locks.request("nlc-envio", { signal: ctl.signal }, () => { clearTimeout(to); return tarea(); }); }
  return tarea();
}
