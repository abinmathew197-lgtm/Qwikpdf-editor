if('serviceWorker' in navigator){
  // Register after the page has loaded so the worker's first-install
  // downloads don't compete with the page itself.
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/sw.js')
      .then(reg => console.log('service worker registered'))
      .catch(err => console.log('service worker not registered', err));
  });
}
