(() => {
  const script = document.currentScript;
  if (!script || !window.isSecureContext || !('serviceWorker' in navigator)) return;
  const worker = new URL('./service-worker.js', script.src);
  navigator.serviceWorker.register(worker).catch(error => {
    console.warn('Не удалось включить установку CRM:', error.message);
  });
})();
