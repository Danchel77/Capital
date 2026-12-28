/* ==========================================
   Семейный Бюджет — Service Worker (Offline-First)
   ========================================== */

const CACHE_NAME = 'budget-pwa-v101';

const STATIC_SHELL = [
  './',
  './index.html',
  './style.css',
  './core.js',
  './auth-profile.js',
  './backup-manager.js',
  './ui-tools.js',
  './tx-categories.js',
  './tx-analytics.js',
  './tx-modal.js',
  './transactions.js',
  './deposit-income.js',
  './marketRates.js',
  './data/market-rates.json',
  './deposits.js',
  './broker.js',
  './moex-service.js',
  './goals.js',
  './calendar-bills.js',
  './budget.js',
  './statement-parser.js',
  './banks/sber.js',
  './banks/tbank.js',
  './banks/alfa.js',
  './banks/vtb.js',
  './banks/ozon.js',
  './banks/gpb.js',
  './banks/yandex.js',
  './gemini-service.js',
  './default-rules.js',
  './iconsSVG.js',
  './apk-features.js',
  './app-updater.js',
  './app.js',
  './manifest.json',
  './favicon.svg',
  './icon.svg',
  './icon-pwa.svg',
  './icon-pwa-maskable.svg',
];

// Установка: Предзагрузка критического App Shell в Cache Storage
self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      return cache.addAll(STATIC_SHELL);
    })
  );
});

// Активация: Очистка старых версий кэша и немедленный перехват управления клиентами
self.addEventListener('activate', event => {
  event.waitUntil(
    caches
      .keys()
      .then(keys => {
        return Promise.all(
          keys.map(key => {
            if (key !== CACHE_NAME) {
              return caches.delete(key);
            }
          })
        );
      })
      .then(() => {
        return self.clients.claim();
      })
  );
});

// Прием сообщений от клиентских вкладок (мгновенная активация по требованию)
self.addEventListener('message', event => {
  if (event.data && (event.data === 'skipWaiting' || event.data.type === 'SKIP_WAITING')) {
    self.skipWaiting();
  }
});

// Обработка клика по уведомлению: переход в приложение и открытие нужной вкладки
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const targetTab = event.notification.data?.tab || '';
  const urlToOpen = event.notification.data?.url || './';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(windowClients => {
      for (const client of windowClients) {
        if (client.url.includes(self.location.origin) && 'focus' in client) {
          if (targetTab) {
            client.postMessage({ type: 'SWITCH_TAB', tab: targetTab });
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(urlToOpen);
      }
    })
  );
});

// Обработка сетевых запросов
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);

  // Исключаем вызовы Firebase Firestore, Auth и Cloud Storage (у них собственный IndexedDB кэш)
  if (
    url.hostname.includes('firestore.googleapis.com') ||
    url.hostname.includes('identitytoolkit.googleapis.com') ||
    url.hostname.includes('securetoken.googleapis.com') ||
    url.hostname.includes('firebaseinstallations.googleapis.com') ||
    url.hostname === 'firebaseappcheck.googleapis.com' ||
    url.pathname.startsWith('/recaptcha/') ||
    url.hostname === 'iss.moex.com' ||
    url.hostname === 'api.github.com' ||
    url.hostname === 'raw.githubusercontent.com' ||
    request.method !== 'GET'
  ) {
    return;
  }

  // 1. Для внешних CDN скриптов и шрифтов (Lucide, Chart.js, PDF.js, Google Fonts, Tailwind)
  if (url.origin !== self.location.origin) {
    event.respondWith(
      caches.match(request).then(cachedResponse => {
        if (cachedResponse) return cachedResponse;

        return fetch(request)
          .then(networkResponse => {
            if (networkResponse && networkResponse.status === 200) {
              const responseClone = networkResponse.clone();
              caches.open(CACHE_NAME).then(cache => {
                cache.put(request, responseClone);
              });
            }
            return networkResponse;
          })
          .catch(() => {
            return cachedResponse || new Response('', { status: 408, statusText: 'Offline' });
          });
      })
    );
    return;
  }

  // 2. Для навигации (HTML страницы): Network-First с немедленным обновлением кэша
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(networkResponse => {
          if (networkResponse && networkResponse.status === 200) {
            const responseClone = networkResponse.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(request, responseClone));
          }
          return networkResponse;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          return cached || (await caches.match('./index.html')) || (await caches.match('./'));
        })
    );
    return;
  }

  // 3. Для локальных статических файлов (JS, CSS, SVG, JSON): Network-First с мгновенным переключением на Cache в офлайне
  event.respondWith(
    fetch(request)
      .then(networkResponse => {
        if (networkResponse && networkResponse.status === 200) {
          const responseClone = networkResponse.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, responseClone));
        }
        return networkResponse;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        return (
          (await caches.match(request, { ignoreSearch: true })) ||
          (await caches.match('./index.html'))
        );
      })
  );
});
