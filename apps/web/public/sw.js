/* Aidict service worker: shows push notifications and opens the right page when one is tapped.
   No fetch handler on purpose — pages are never cached, so members always see current predictions. */

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = { body: event.data ? event.data.text() : '' }
  }
  const title = data.title || 'Aidict'
  const options = {
    body: data.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: data.tag || undefined,
    renotify: Boolean(data.tag),
    timestamp: data.timestamp || Date.now(),
    data: { url: data.url || '/notifications' },
  }
  // iOS requires every push to show a notification; doing it inside waitUntil keeps the subscription valid.
  event.waitUntil(self.registration.showNotification(title, options))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const target = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin)
  if (target.origin !== self.location.origin) return // only ever open Aidict pages
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const client of windows) {
        if (new URL(client.url).origin === target.origin && 'focus' in client) {
          await client.focus()
          if ('navigate' in client) await client.navigate(target.href).catch(() => {})
          return
        }
      }
      await self.clients.openWindow(target.href)
    })(),
  )
})

// The browser can rotate a subscription; tell the app so the new one is saved for this account.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      windows.forEach((c) => c.postMessage({ type: 'aidict:push-resubscribe' }))
    })(),
  )
})
