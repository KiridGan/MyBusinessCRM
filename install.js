(async () => {
  const script = document.currentScript;
  if (!script || !window.isSecureContext || !('serviceWorker' in navigator)) return;
  let settings;
  try {
    settings = await CRMEnvironment.resolve(globalThis.CRM_CONFIG);
  } catch {
    return;
  }
  const worker = new URL('./service-worker.js', script.src);
  const scope = new URL('./', worker).pathname;
  try {
    await navigator.serviceWorker.register(worker, settings.test ? {scope, updateViaCache: 'none'} : {scope});
  } catch (error) {
    console.warn('Не удалось включить установку CRM:', error.message);
  }
})();
