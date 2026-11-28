
type Tr = (key: string, vars?: Record<string, string | number>) => string;

// Modo exploración: la vista que se está mirando (la general o la del proyecto) pasa a 3D y
// el doble clic solo navega; los agentes se abren desde su tarjeta.
export function GraphViewToggle({ tr, is3d, can3d, onSet3d, compact = false }: {
  tr: Tr; is3d: boolean; can3d: boolean; onSet3d: (v: boolean) => void;
  /** Solo el cohete (teléfono): el nombre queda en el aria-label. */
  compact?: boolean;
}) {
  return (
    <div className="eco-gpill" onPointerDown={(e) => e.stopPropagation()}>
      <button type="button" aria-pressed={is3d} title={tr('graph.view.explore_hint')}
        aria-label={compact ? tr('graph.view.explore') : undefined}
        className={'eco-gseg__btn' + (is3d ? ' is-on' : '')}
        disabled={!is3d && !can3d}
        onClick={() => onSet3d(!is3d)}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <ExploreRocket on={is3d}/>
        {!compact && tr('graph.view.explore')}
      </button>
    </div>
  );
}

// Cohete del modo exploración: encendido, la llama de la tobera titila y el cohete vibra.
function ExploreRocket({ on }: { on: boolean }) {
  return (
    <svg className={'eco-grocket' + (on ? ' is-on' : '')} viewBox="0 0 24 24" aria-hidden="true">
      <g className="eco-grocket__flame">
        <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/>
        <path className="eco-grocket__core" d="M5.2 17.6c-.7.6-1 2.6-1 2.6s2-.3 2.6-1c.35-.42.35-1.06-.05-1.45a1.1 1.1 0 0 0-1.55-.15z"/>
      </g>
      <g className="eco-grocket__body">
        <path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/>
        <path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/>
        <path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>
      </g>
    </svg>
  );
}
