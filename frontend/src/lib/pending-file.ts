// Archivo a abrir en el FilesPanel de una bubble cuyo panel todavía no montó
// (focus_bubble del MCP o deep-link de la pantalla Archivos). Un
// `eco:files:open_path` emitido antes del montaje se perdía.

const pending = new Map<string, string>();

export function queueFileOpen(bubbleId: string, path: string): void {
  pending.set(bubbleId, path);
}

export function takeFileOpen(bubbleId: string): string | undefined {
  const p = pending.get(bubbleId);
  pending.delete(bubbleId);
  return p;
}
