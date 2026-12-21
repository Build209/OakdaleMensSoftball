// Phone and browser alerts. Loaded into the app's service worker (see vite.config.ts).
const ANSWERS = { in: "You're in. See you there.", out: 'Got it, you are out this week.' };

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (err) {
    data = {};
  }
  const title = typeof data.title === 'string' && data.title ? data.title.slice(0, 80) : 'League message';
  const body = typeof data.body === 'string' ? data.body.slice(0, 200) : '';
  const url = typeof data.url === 'string' && data.url.startsWith('/') && !data.url.startsWith('//') ? data.url : '/';
  const options = {
    body,
    tag: typeof data.tag === 'string' ? data.tag.slice(0, 80) : undefined,
    icon: '/pwa-192x192.png',
    badge: '/pwa-64x64.png',
    data: { url },
  };
  // Answer buttons only for "are you coming" alerts, and only to our own check-in address.
  const checkin = data.checkin;
  if (
    checkin &&
    Number.isInteger(checkin.week) &&
    typeof checkin.endpoint === 'string' &&
    /^\/api\/(l\/[a-z0-9-]+\/)?checkin$/.test(checkin.endpoint)
  ) {
    options.actions = [
      { action: 'in', title: "I'm in" },
      { action: 'out', title: "Can't make it" },
    ];
    options.data.checkin = { week: checkin.week, endpoint: checkin.endpoint };
  }
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  const note = event.notification;
  note.close();
  const target = (note.data && note.data.url) || '/';
  const checkin = note.data && note.data.checkin;

  if ((event.action === 'in' || event.action === 'out') && checkin) {
    event.waitUntil(
      fetch(checkin.endpoint, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ week: checkin.week, status: event.action }),
      })
        .then((res) => {
          if (!res.ok) throw new Error('not saved');
          return self.registration.showNotification('Thanks', {
            body: ANSWERS[event.action],
            tag: note.tag,
            icon: '/pwa-192x192.png',
            badge: '/pwa-64x64.png',
            data: { url: target },
          });
        })
        // Signed out or offline: open the app so they can answer there.
        .catch(() => openApp(target)),
    );
    return;
  }

  event.waitUntil(openApp(target));
});

function openApp(target) {
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
    for (const win of windows) {
      if (new URL(win.url).origin === self.location.origin && 'focus' in win) {
        if ('navigate' in win) win.navigate(target);
        return win.focus();
      }
    }
    return self.clients.openWindow(target);
  });
}
