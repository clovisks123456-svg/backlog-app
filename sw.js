// Service worker do app: SÓ notificação (aviso do bom dia das 5h). Não guarda cache nenhum,
// então não atrapalha o ?v= das versões novas. O PC manda {title, body, url} pelo Web Push.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(d.title || "☀️ Bom dia", {
    body: d.body || "Resumo do seu dia pronto. Toque pra ver.",
    icon: "icon-192.png",
    badge: "icon-192.png",
    tag: "bomdia",           // um aviso novo substitui o anterior
    data: { url: d.url || "./#bomdia" },
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const alvo = new URL(e.notification.data && e.notification.data.url || "./#bomdia", self.registration.scope).href;
  e.waitUntil((async () => {
    const abertas = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of abertas) {
      if (c.url.startsWith(self.registration.scope)) {
        c.postMessage({ abrir: "bomdia" });
        return c.focus();
      }
    }
    return self.clients.openWindow(alvo);
  })());
});
