import type { JSX } from 'react';
import type { SatKind } from './palette';

// Íconos de trazo del grafo (viewBox 24, fill none, currentColor, extremos redondeados).

export const ICON_LAYERS = (
  <>
    <path d="M12 2.5l9 4.8-9 4.8-9-4.8z"/>
    <path d="M3 11.8l9 4.8 9-4.8"/>
    <path d="M3 16.3l9 4.8 9-4.8"/>
  </>
);


export const ICON_CHEVRON_LEFT = <path d="M15 18l-6-6 6-6"/>;


export function GraphIcon({ children, size, stroke = 2 }: { children: JSX.Element; size: number; stroke?: number }) {
  return (
    <svg className="eco-gicon" viewBox="0 0 24 24" aria-hidden="true"
      style={{ width: size, height: size, strokeWidth: stroke }}>
      {children}
    </svg>
  );
}

/** Ícono de cada herramienta: se ve en las lunas cuando la cámara se acerca a un agente en 3D. */
export const SAT_ICON: Record<SatKind, JSX.Element> = {
  working: (
    <>
      <path d="M5 7l5 5-5 5"/>
      <path d="M12 18h7"/>
    </>
  ),
  waiting: (
    <>
      <circle cx="12" cy="12" r="9"/>
      <path d="M12 7v5l3 2"/>
    </>
  ),
  changes: (
    <>
      <circle cx="12" cy="12" r="3.5"/>
      <path d="M3 12h5.5"/>
      <path d="M15.5 12H21"/>
    </>
  ),
  live: <path d="M5 12.5l4.5 4.5L19 7.5"/>,
  browser: (
    <>
      <circle cx="12" cy="12" r="9"/>
      <path d="M3 12h18"/>
      <path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18z"/>
    </>
  ),
  remote: (
    <>
      <circle cx="11" cy="11" r="6"/>
      <path d="M20 20l-4.5-4.5"/>
    </>
  ),
};
