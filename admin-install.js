(() => {
  const help = document.getElementById('owner-install-help');
  const button = document.getElementById('owner-install-button');
  if (window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true) {
    help.hidden = true;
    return;
  }

  let prompt = null;
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    prompt = event;
    button.hidden = false;
  });
  window.addEventListener('appinstalled', () => {
    prompt = null;
    help.hidden = true;
  });
  button.addEventListener('click', async () => {
    if (!prompt) return;
    const current = prompt;
    prompt = null;
    button.disabled = true;
    try {
      const { outcome } = await current.prompt();
      if (outcome === 'accepted') help.hidden = true;
    } catch {
      // The manual browser instructions remain available.
    } finally {
      button.disabled = false;
      button.hidden = !prompt;
    }
  });
})();
