'use strict';
// Registers the service worker that makes the pages installable as a home-screen app.
// Browsers only allow it on HTTPS (or localhost); over plain http this does nothing.
if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });
}
