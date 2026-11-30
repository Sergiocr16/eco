// Pantalla de arranque de index.html (#eco-splash). Se reutiliza: además del
// arranque tapa la carga inicial de datos al entrar al shell.
let hideTimer: number | undefined;

export function showSplash(): void {
  const el = document.getElementById('eco-splash');
  if (!el) return;
  window.clearTimeout(hideTimer);
  el.style.display = '';
  el.classList.remove('is-out');
}

// Idempotente. Hace entrar la app mientras el logo se desvanece.
export function hideSplash(): void {
  const el = document.getElementById('eco-splash');
  if (!el || el.classList.contains('is-out') || el.style.display === 'none') return;
  el.classList.add('is-out');
  // La clase se quita al terminar: un `transform` permanente en #root volvería
  // a #root el bloque contenedor de todo lo `position: fixed`.
  const root = document.getElementById('root');
  if (root) {
    const done = (e: AnimationEvent) => {
      if (e.target !== root) return;
      root.classList.remove('eco-app-enter');
      root.removeEventListener('animationend', done);
    };
    root.classList.add('eco-app-enter');
    root.addEventListener('animationend', done);
  }
  hideTimer = window.setTimeout(() => {
    // display none: al volver a mostrarse el trazo del logo arranca de nuevo.
    el.style.display = 'none';
    document.documentElement.removeAttribute('data-splash');
  }, 320);
}
