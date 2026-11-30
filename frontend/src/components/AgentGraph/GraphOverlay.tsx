import { useEffect, useRef, useState, type CSSProperties, type JSX } from 'react';
import { GROUP_ICON_PATHS, IconLeaf, IconRocket } from '@/design/icons';
import { SAFE_BOTTOM, SAFE_TOP } from '@/lib/platform';
import { GraphIcon, ICON_CHEVRON_LEFT, ICON_LAYERS } from './icons';
import type { Satellite } from './model';
import type { SatKind } from './palette';

type Tr = (key: string, vars?: Record<string, string | number>) => string;

const topOf = (full: boolean) => (full ? `calc(16px + ${SAFE_TOP})` : 16);
const bottomOf = (full: boolean, extra = 0) => (full ? `calc(${12 + extra}px + ${SAFE_BOTTOM})` : 12 + extra);

export function GraphHeader({ tr, full, focus, hierarchical, actions, globe = false, globeAvailable = false, agentZoom = false, phone = false }: {
  tr: Tr; full: boolean; hierarchical: boolean; globe?: boolean; globeAvailable?: boolean;
  /** En el teléfono el encabezado es solo título: las pistas (doble clic, arrastrar) son de escritorio y tapan el grafo. */
  phone?: boolean;
  /** La cámara mira de cerca a un agente (3D). */
  agentZoom?: boolean;
  focus: { name: string; color: string; onBack: () => void } | null;
  actions: JSX.Element | null;
}) {
  return (
    <div className={phone ? 'eco-gheader is-phone' : 'eco-gheader'} style={{
      position: 'absolute', left: phone ? 16 : 20, top: topOf(full), display: 'flex', flexDirection: 'column',
      gap: phone ? 4 : 8, maxWidth: phone ? 'calc(100% - 32px)' : 'calc(100% - 40px)',
    }}>
      {focus ? (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <button type="button" className="eco-gbtn eco-gbtn--crumb" onClick={focus.onBack}>
              <GraphIcon size={16}>{ICON_CHEVRON_LEFT}</GraphIcon>eco
            </button>
            <span style={{ fontSize: 14, color: 'var(--g-muted)' }}>/</span>
            <span style={{ fontSize: phone ? 18 : 22, fontWeight: 500, color: focus.color, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {focus.name}
            </span>
          </div>
          {phone ? null : agentZoom ? <div className="eco-ghint">{tr('graph.hint.agent_zoom')}</div> : (
            <div className="eco-ghint">
              <span>{tr('graph.hint.exit_a')}</span>
              <IconRocket size={14}/>
              <span>{tr('graph.hint.exit_b')}</span>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="eco-gkicker">{tr('graph.title.kicker')}</div>
          <h2 style={{ margin: 0, fontSize: phone ? 20 : 24, fontWeight: 500, letterSpacing: '-0.01em', color: 'var(--g-text)' }}>
            {tr('graph.title')}
          </h2>
          {phone ? null : agentZoom ? (
            <div className="eco-ghint">{tr('graph.hint.agent_zoom')}</div>
          ) : globe ? (
            <div className="eco-ghint">{tr('graph.hint.globe_exit')}</div>
          ) : (
            // Las pistas en un solo párrafo corto: tres renglones sueltos tapaban media esquina del grafo.
            <div className="eco-ghint" style={{ display: 'block', maxWidth: 360 }}>
              {[hierarchical && tr('graph.hint.enter'), tr('graph.hint.open'), globeAvailable && tr('graph.hint.globe')]
                .filter(Boolean).join(' · ')}
            </div>
          )}
        </>
      )}
      {actions && <div className="eco-gheader__actions" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>{actions}</div>}
    </div>
  );
}

/** Esquina superior derecha (escritorio): acciones de la vista arriba y la leyenda debajo. */
export function GraphTopRight({ full, actions, children }: { full: boolean; actions: JSX.Element | null; children?: JSX.Element | null }) {
  if (!actions && !children) return null;
  return (
    <div style={{
      position: 'absolute', right: 20, top: topOf(full), zIndex: 2, maxWidth: 440,
      display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 10,
    }}>
      {actions && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>{actions}</div>}
      {children}
    </div>
  );
}

export function GraphLegend({ tr, items }: { tr: Tr; items: Array<{ id: string; name: string; color: string }> }) {
  if (items.length === 0) return null;
  return (
    <div className="eco-gcard" style={{
      maxWidth: 440, padding: '14px 18px',
      display: 'flex', flexDirection: 'column', gap: 10,
    }}>
      <div className="eco-gkicker" style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
        <span aria-hidden="true" style={{ display: 'flex', color: 'var(--g-text)' }}><IconLeaf size={14}/></span>
        {tr('graph.legend.title')}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 16px' }}>
        {items.map((it) => (
          <div key={it.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--g-text-2)' }}>
            <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: '50%', background: it.color }}/>
            {it.name}
          </div>
        ))}
      </div>
    </div>
  );
}

export type DetailGlyph = { type: 'hub' } | { type: 'project' } | { type: 'group' } | { type: 'text'; text: string };

export type Detail = {
  kind: string; name: string; info: string; color: string;
  glyph: DetailGlyph;
  /** Colores de las lunas que orbitan la miniatura (una por herramienta en un agente). */
  moons: string[];
  onOpen?: () => void;
  /** Qué trata el agente (modo exploración). `describing`: se está generando. */
  description?: string | null;
  describing?: boolean;
  sats?: Satellite[];
  onSat?: (kind: SatKind) => void;
};

/** Descripción del agente bajo su nombre; mientras se genera, un aviso que respira. */
function DetailDescription({ tr, detail, size }: { tr: Tr; detail: Detail; size: number }) {
  if (detail.description) {
    // Completa, sin recortar: el backend ya la escribe corta. La bandera se clava al llegar.
    return (
      <div className="eco-gdesc" style={{ fontSize: size }}>
        <PlantedFlag key={detail.description}/>
        {detail.description}
      </div>
    );
  }
  if (!detail.describing) return null;
  return (
    <div className="eco-gdesc is-loading" style={{ fontSize: size }}>
      <ScanRadar/>
      {tr('graph.detail.describing')}
    </div>
  );
}

/** Bandera de "explorado": el mástil se clava, la tela se despliega y ondea unas veces. */
function PlantedFlag() {
  return (
    <svg className="eco-gflag" viewBox="0 0 16 16" aria-hidden="true">
      <line className="eco-gflag__pole" x1="4" y1="15" x2="4" y2="2"/>
      <path className="eco-gflag__cloth" d="M4.6 2.4 C7 1.4 8.6 3.6 12.8 2.6 L12.8 8 C8.6 9 7 6.8 4.6 7.8 Z"/>
      <path className="eco-gflag__ground" d="M1.5 15 H7"/>
    </svg>
  );
}

/** Radar que barre mientras se genera la descripción: un haz que gira y un punto que aparece. */
function ScanRadar() {
  return (
    <svg className="eco-gradar" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.5" className="eco-gradar__ring"/>
      <circle cx="8" cy="8" r="3.2" className="eco-gradar__ring"/>
      <g className="eco-gradar__sweep">
        <path d="M8 8 L8 1.5 A6.5 6.5 0 0 1 13.6 4.7 Z"/>
        <line x1="8" y1="8" x2="8" y2="1.5"/>
      </g>
      <circle cx="11" cy="5.6" r="1" className="eco-gradar__blip"/>
    </svg>
  );
}

/** Teléfono: una franja baja (planeta chico, nombre y una línea), que deja libre el botón de controles. */
function PhoneDetail({ tr, full, detail }: { tr: Tr; full: boolean; detail: Detail }) {
  return (
    <div className="eco-gcard eco-gdetail is-phone" style={{
      position: 'absolute', left: 10, right: 62, bottom: bottomOf(full),
      padding: '6px 8px 6px 4px', borderRadius: 14,
      display: 'flex', gap: 8, alignItems: 'center',
    }}>
      <DetailPlanet detail={detail} small/>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: 1 }}>
        <div style={{ fontSize: 14, fontWeight: 500, color: 'var(--g-text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {detail.name}
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--g-text-2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {detail.kind} · {detail.info}
        </div>
        <DetailDescription tr={tr} detail={detail} size={11.5}/>
      </div>
      {detail.onOpen && (
        <button type="button" className="eco-gbtn" onClick={detail.onOpen} style={{ height: 28, padding: '0 10px', fontSize: 12, flex: 'none' }}>
          {tr('graph.detail.open')}
        </button>
      )}
    </div>
  );
}

export function GraphDetail({ tr, full, detail, phone }: { tr: Tr; full: boolean; detail: Detail; phone: boolean }) {
  if (phone) return <PhoneDetail tr={tr} full={full} detail={detail}/>;
  return (
    // En el teléfono la tarjeta es una franja baja a todo el ancho, sobre los controles.
    <div className={'eco-gcard' + (phone ? ' eco-gdetail is-phone' : ' eco-gdetail')} style={{
      position: 'absolute', left: phone ? 10 : 16, bottom: bottomOf(full, phone ? 50 : 0),
      width: phone ? 'calc(100% - 20px)' : 'min(400px, calc(100% - 32px))',
      padding: phone ? '10px 12px' : '16px 18px', borderRadius: phone ? 16 : undefined,
      display: 'flex', gap: phone ? 10 : 14, alignItems: 'center',
    }}>
      <DetailPlanet detail={detail} small={phone}/>
      <div style={{ display: 'flex', flexDirection: 'column', gap: phone ? 2 : 4, minWidth: 0, flex: 1 }}>
        <div className="eco-gkicker">{detail.kind}</div>
        <div style={{ fontSize: phone ? 16 : 20, fontWeight: 500, color: 'var(--g-text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {detail.name}
        </div>
        <div style={{ fontSize: phone ? 12 : 13, color: 'var(--g-text-2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{detail.info}</div>
        <DetailDescription tr={tr} detail={detail} size={13}/>
        {detail.sats && detail.sats.length > 0 && (
          <div style={{ display: 'flex', flexWrap: phone ? 'nowrap' : 'wrap', overflowX: phone ? 'auto' : undefined, gap: 6, marginTop: 4 }}>
            {detail.sats.map((s) => (
              <button key={s.kind} type="button" className="eco-gbtn" onClick={() => detail.onSat?.(s.kind)}
                style={{ height: phone ? 26 : 28, padding: '0 10px', flex: 'none' }}>
                {/* El punto es el color de esa luna en el grafo: así se sabe qué es cada una. */}
                <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: '50%', background: s.fill, flex: 'none' }}/>
                {tr('graph.sat.' + s.kind)}
              </button>
            ))}
          </div>
        )}
      </div>
      {detail.onOpen && (
        <button type="button" className="eco-gbtn" onClick={detail.onOpen} style={{ alignSelf: 'flex-start' }}>
          {tr('graph.detail.open')}
        </button>
      )}
    </div>
  );
}

/** Miniatura del nodo seleccionado como un planeta: su ícono adentro y lunas en órbita. */
/** Más lunas no entran en la órbita de la miniatura sin encimarse. */
const MAX_PLANET_MOONS = 8;

function DetailPlanet({ detail, small = false }: { detail: Detail; small?: boolean }) {
  const g = detail.glyph;
  const moons = detail.moons.slice(0, MAX_PLANET_MOONS);
  return (
    <div aria-hidden="true" className={'eco-gplanet' + (small ? ' is-small' : '')} style={{ ['--c' as string]: detail.color }}>
      {/* El giro y el contragiro de cada luna son dos animaciones: tienen que arrancar juntas o
          las lunas se ven como óvalos. Por eso la órbita se re-monta entera cuando cambian. */}
      {/* El anillo va en dos mitades: la lejana queda detrás del planeta y la cercana por delante. */}
      <span className="eco-gplanet-ring is-back"/>
      <span className="eco-gplanet-ring is-front"/>
      <div className="eco-gplanet-orbit" key={moons.join('|')}>
        <div className="eco-gplanet-spin">
          {moons.map((m, i) => {
            const deg = (360 / moons.length) * i - 45;
            return (
              <span key={i} className="eco-gplanet-moon" style={{ transform: `rotate(${deg}deg) translateX(31px) rotate(${-deg}deg)` }}>
                <span className="eco-gplanet-dot" style={{ background: m }}/>
              </span>
            );
          })}
        </div>
      </div>
      <div className="eco-gplanet-body">
        {g.type === 'hub' && <span style={{ fontSize: 13, fontWeight: 300, color: 'var(--g-text)' }}>eco</span>}
        {g.type === 'project' && <GraphIcon size={20} stroke={1.6}>{ICON_LAYERS}</GraphIcon>}
        {g.type === 'group' && <span style={{ display: 'flex', color: 'var(--group)' }}><GraphIcon size={20} stroke={1.6}>{GROUP_ICON_PATHS}</GraphIcon></span>}
        {g.type === 'text' && <span style={{ fontSize: g.text.length > 1 ? 14 : 16, fontWeight: 500 }}>{g.text}</span>}
      </div>
    </div>
  );
}

function Pill({ icon, title, value, onLess, onReset, onMore, less, more }: {
  icon: JSX.Element; title: string; value: number; less: string; more: string;
  onLess: () => void; onReset: () => void; onMore: () => void;
}) {
  return (
    <div className="eco-gpill">
      <span className="eco-gpill-icon" title={title}><GraphIcon size={13}>{icon}</GraphIcon></span>
      <button type="button" className="eco-gpill-btn" onClick={onLess} aria-label={less} title={less}>
        <GraphIcon size={13} stroke={2.4}><path d="M5 12h14"/></GraphIcon>
      </button>
      <button type="button" className="eco-gpill-btn" onClick={onReset} title={title} style={{ minWidth: 42 }}>
        {Math.round(value * 100)}%
      </button>
      <button type="button" className="eco-gpill-btn" onClick={onMore} aria-label={more} title={more}>
        <GraphIcon size={13} stroke={2.4}><path d="M12 5v14M5 12h14"/></GraphIcon>
      </button>
    </div>
  );
}

export type ControlsProps = {
  tr: Tr; full: boolean; phone: boolean; hierarchical: boolean;
  spreadNodes: number; spreadWs: number; viewScale: number;
  setSpreadNodes: (f: (v: number) => number) => void;
  setSpreadWs: (f: (v: number) => number) => void;
  setViewScale: (f: (v: number) => number) => void;
  onToggleFull: () => void;
  singleLevel: boolean;
  onSetSingleLevel: (v: boolean) => void;
  /** Botón del modo exploración. */
  viewToggle?: JSX.Element | null;
};

/** Cómo se reparten los agentes alrededor de su proyecto: escalonados en anillos o todos en uno. */
function LevelToggle({ c }: { c: ControlsProps }) {
  const label = c.tr(c.singleLevel ? 'graph.level.single' : 'graph.level.staggered');
  return (
    <button type="button" className="eco-gbtn" aria-pressed={c.singleLevel} title={c.tr('graph.level.title')}
      onClick={() => c.onSetSingleLevel(!c.singleLevel)} style={{ gap: 6 }}>
      <GraphIcon size={14}>
        {c.singleLevel
          ? <><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="1.6"/></>
          : <><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2"/></>}
      </GraphIcon>
      {label}
    </button>
  );
}

export function GraphControls(c: ControlsProps) {
  if (c.phone) return <PhoneControls c={c}/>;
  const style: CSSProperties = {
    position: 'absolute', right: 16, bottom: bottomOf(c.full), zIndex: 2,
    display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end',
    maxWidth: c.phone ? 'calc(100% - 32px)' : 'calc(100% - 448px)',
  };
  return (
    <div style={style}>
      {!c.phone && (
        <Pill less={c.tr('graph.spread_less')} more={c.tr('graph.spread_more')} title={c.tr('graph.spread_nodes')} value={c.spreadNodes}
          icon={<path d="M2 12h20 M6 8l-4 4 4 4 M18 8l4 4-4 4"/>}
          onLess={() => c.setSpreadNodes((z) => (z > 1 ? Math.max(1, z / 1.2) : z - 0.1))} onReset={() => c.setSpreadNodes(() => 1)}
          onMore={() => c.setSpreadNodes((z) => (z < 1 ? Math.min(1, z + 0.1) : z * 1.2))}/>
      )}
      {!c.phone && c.hierarchical && (
        <Pill less={c.tr('graph.spread_less')} more={c.tr('graph.spread_more')} title={c.tr('graph.spread_ws')} value={c.spreadWs}
          icon={<path d="M12 2.5l9 4.8-9 4.8-9-4.8z M3 11.8l9 4.8 9-4.8 M3 16.3l9 4.8 9-4.8"/>}
          onLess={() => c.setSpreadWs((z) => (z > 1 ? Math.max(1, z / 1.2) : z - 0.1))} onReset={() => c.setSpreadWs(() => 1)}
          onMore={() => c.setSpreadWs((z) => (z < 1 ? Math.min(1, z + 0.1) : z * 1.2))}/>
      )}
      {c.hierarchical && <LevelToggle c={c}/>}
      {c.viewToggle}
      <Pill less={c.tr('graph.zoom_out')} more={c.tr('graph.zoom_in')} title={c.tr('graph.view_zoom')} value={c.viewScale}
        icon={<><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></>}
        onLess={() => c.setViewScale((z) => z / 1.2)} onReset={() => c.setViewScale(() => 1)}
        onMore={() => c.setViewScale((z) => z * 1.2)}/>
      <button type="button" className="eco-gbtn" onClick={c.onToggleFull}
        aria-label={c.tr(c.full ? 'graph.exit_fullscreen' : 'graph.fullscreen')}
        title={c.tr(c.full ? 'graph.exit_fullscreen' : 'graph.fullscreen')}
        style={{ width: 32, padding: 0, justifyContent: 'center' }}>
        <GraphIcon size={14}>
          {c.full
            ? <path d="M8 3v3a2 2 0 0 1-2 2H3 M21 8h-3a2 2 0 0 1-2-2V3 M3 16h3a2 2 0 0 1 2 2v3 M16 21v-3a2 2 0 0 1 2-2h3"/>
            : <path d="M8 3H5a2 2 0 0 0-2 2v3 M21 8V5a2 2 0 0 0-2-2h-3 M3 16v3a2 2 0 0 0 2 2h3 M16 21h3a2 2 0 0 0 2-2v-3"/>}
        </GraphIcon>
      </button>
    </div>
  );
}

/** Teléfono: todos los controles detrás de un solo botón, en un panel que se abre hacia arriba. */
function PhoneControls({ c }: { c: ControlsProps }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  const title = c.tr('graph.controls.title');
  return (
    <div ref={rootRef} onPointerDown={(e) => e.stopPropagation()}
      style={{ position: 'absolute', right: 10, bottom: bottomOf(c.full), zIndex: 3 }}>
      {open && (
        <div className="eco-gcard eco-gphonemenu" role="dialog" aria-label={title}>
          {c.viewToggle && <div className="eco-gphonemenu__row">{c.viewToggle}</div>}
          <div className="eco-gphonemenu__row">
            <span className="eco-gphonemenu__label">{c.tr('graph.spread_nodes')}</span>
            <Pill less={c.tr('graph.spread_less')} more={c.tr('graph.spread_more')} title={c.tr('graph.spread_nodes')} value={c.spreadNodes}
              icon={<path d="M2 12h20 M6 8l-4 4 4 4 M18 8l4 4-4 4"/>}
              onLess={() => c.setSpreadNodes((z) => (z > 1 ? Math.max(1, z / 1.2) : z - 0.1))} onReset={() => c.setSpreadNodes(() => 1)}
              onMore={() => c.setSpreadNodes((z) => (z < 1 ? Math.min(1, z + 0.1) : z * 1.2))}/>
          </div>
          {c.hierarchical && (
            <div className="eco-gphonemenu__row">
              <span className="eco-gphonemenu__label">{c.tr('graph.spread_ws')}</span>
              <Pill less={c.tr('graph.spread_less')} more={c.tr('graph.spread_more')} title={c.tr('graph.spread_ws')} value={c.spreadWs}
                icon={<path d="M12 2.5l9 4.8-9 4.8-9-4.8z M3 11.8l9 4.8 9-4.8 M3 16.3l9 4.8 9-4.8"/>}
                onLess={() => c.setSpreadWs((z) => (z > 1 ? Math.max(1, z / 1.2) : z - 0.1))} onReset={() => c.setSpreadWs(() => 1)}
                onMore={() => c.setSpreadWs((z) => (z < 1 ? Math.min(1, z + 0.1) : z * 1.2))}/>
            </div>
          )}
          {c.hierarchical && (
            <div className="eco-gphonemenu__row">
              <span className="eco-gphonemenu__label">{c.tr('graph.level.title')}</span>
              <LevelToggle c={c}/>
            </div>
          )}
          <div className="eco-gphonemenu__row">
            <span className="eco-gphonemenu__label">{c.tr('graph.view_zoom')}</span>
            <Pill less={c.tr('graph.zoom_out')} more={c.tr('graph.zoom_in')} title={c.tr('graph.view_zoom')} value={c.viewScale}
              icon={<><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></>}
              onLess={() => c.setViewScale((z) => z / 1.2)} onReset={() => c.setViewScale(() => 1)}
              onMore={() => c.setViewScale((z) => z * 1.2)}/>
          </div>
          <button type="button" className="eco-gbtn" onClick={() => { setOpen(false); c.onToggleFull(); }}
            style={{ justifyContent: 'center' }}>
            {c.tr(c.full ? 'graph.exit_fullscreen' : 'graph.fullscreen')}
          </button>
        </div>
      )}
      <button type="button" className="eco-gbtn eco-gphonemenu__btn" aria-label={title} title={title}
        aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <GraphIcon size={18}><>
          <path d="M4 6h10 M18 6h2 M4 12h4 M12 12h8 M4 18h12 M20 18h0"/>
          <circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>
        </></GraphIcon>
      </button>
    </div>
  );
}
