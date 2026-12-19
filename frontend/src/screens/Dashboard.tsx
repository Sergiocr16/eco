import { FocusButton } from '@/components/FocusButton';
import { EcoGlyph } from '@/design/EcoMark';
import { dvh, vh, vw } from '@/lib/ui-zoom';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { apiFetch } from '@/lib/api';
import { motion, AnimatePresence } from 'motion/react';
import { useTokens } from '@/design/theme';
import {
  glassEffect, IconBtn, StatusDot, AgentGlyph, bubbleLetter, Chip, Segmented,
} from '@/design/primitives';
import {
  IconExt,
  IconPause, IconPlay, IconResume, IconMore, IconFolder, IconTerminal, IconCheck, IconAgent,
  IconZap, IconCpu, IconTrash, IconX,
  IconGlobe, IconLayers, IconShield, IconGithub, IconCommand, IconSearch, IconLayoutGrid, IconKanban, IconNetwork, IconChevU, IconChevD, type IconProps,
  IconGroup,
} from '@/design/icons';
import type { Bubble } from '@/lib/types';
import { stateColor, type AgentState } from '@/design/tokens';
import { useI18n, useT } from '@/hooks/useI18n';
import { T_UI, tween } from '@/design/motion';
import { on as ecoOn } from '@/lib/eco-bus';
import { useBubbleActive, useActiveBubbleIds } from '@/hooks/useBubbleActive';
import { useBubbleBusy, useBusyBubbleIds } from '@/hooks/usePtyBusyNotifier';
import { useCategories } from '@/hooks/useCategories';
import { getBubbleGroupById, groupOps, sortByGroup, useBubbleGroups, type BubbleGroup } from '@/hooks/useBubbleGroups';
import { GroupChip, GroupMenuSection, GroupOptionsMenu } from '@/components/GroupUi';
import { groupByWorkspace, NO_WORKSPACE, useAgentOrder, useGroupOrder, type Subgroup } from '@/hooks/useAgentGroups';
import { useDashboardFocus } from '@/hooks/useDashboardFocus';
import { getWorkspaceConfig } from '@/lib/workspace-config';
import { useBubbleHasFilesMap, useBubbleChangeCountMap } from '@/hooks/useGitChanges';

import { useTeamBubbles } from '@/components/AdminGraph';
import { useIsPhone } from '@/hooks/useMediaQuery';
import { useKeyboardInset } from '@/hooks/useKeyboardInset';
import { cssZoom } from '@/lib/ui-zoom';
import type { JSX } from 'react';
import { GraphView } from '@/components/AgentGraph/GraphView';

type Props = {
  bubbles: Bubble[];
  activeBubbleId: string | null;
  onOpenAgent: (id: string) => void;
  onCreateAgent: (title?: string, workspace?: string, baseBranch?: string) => void;
  onFocus: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onRemove: (id: string) => void;
  onChangeWorkspace: (id: string, workspace: string) => void;
  onToggleCategory: (id: string, categoryId: string | undefined) => void;
  onSetCategories: (id: string, categoryIds: string[]) => void;
  availableWorkspaces: string[];
  role?: 'admin' | 'member' | null;
  userId?: string | null;
};

export function Dashboard(props: Props) {
  const t = useTokens();
  const tr = useT();
  const { bubbles: rawBubbles, onOpenAgent, onCreateAgent, onRename, onRemove, onChangeWorkspace, onToggleCategory, onSetCategories, availableWorkspaces, role, userId } = props;
  // Filtramos los archivados: no aparecen en Dashboard (viven en su propia
  // pantalla). Esto incluye stats, vistas y nodos del grafo.
  const bubbles = rawBubbles.filter((b) => !b.archived);
  const { lang } = useI18n();
  const isAdmin = role === 'admin';
  // Grafo de equipo del admin: bubbles propias (reales) + las de otros usuarios
  // (sintetizadas desde /admin/overview). Para members el hook no hace nada.
  const { teamBubbles, ownerNames } = useTeamBubbles(bubbles, userId ?? null, isAdmin);
  // Vista del Dashboard persistida en localStorage — al volver al dashboard
  // se mantiene la última vista elegida (grid / kanban / graph).
  type DashView = 'grid' | 'graph' | 'kanban';
  const [view, setViewState] = useState<DashView>(() => {
    try {
      const saved = window.localStorage.getItem('eco.dashboard.view');
      if (saved === 'grid' || saved === 'graph' || saved === 'kanban') return saved;
    } catch { /* noop */ }
    return 'grid';
  });
  const setView = (v: DashView) => {
    setViewState(v);
    try { window.localStorage.setItem('eco.dashboard.view', v); } catch { /* noop */ }
  };
  useEffect(() => ecoOn('eco:dashboard_view', (e) => setViewState(e.view)), []);
  const isPhone = useIsPhone();
  // El grafo se dibuja en todos lados: el pan y el arrastre de nodos pasaron
  // a Pointer Events, así que funcionan con el dedo igual que con el mouse, y
  // el zoom tiene botones propios (la rueda no existe en táctil).
  const effectiveView: DashView = view;

  // Alcance del dashboard (solo admin): "mine" = mis agentes, "all" = todos los
  // usuarios. Persistido. Un member (o admin degradado) siempre queda en "mine".
  type DashScope = 'mine' | 'all';
  const [scope, setScopeState] = useState<DashScope>(() => {
    try {
      const saved = window.localStorage.getItem('eco.dashboard.scope');
      if (saved === 'all') return 'all';
    } catch { /* noop */ }
    return 'mine';
  });
  const setScope = (s: DashScope) => {
    setScopeState(s);
    try { window.localStorage.setItem('eco.dashboard.scope', s); } catch { /* noop */ }
  };
  const showAll = isAdmin && scope === 'all';
  // En modo "todos" usamos las bubbles de equipo (propias reales + ajenas
  // sintetizadas, ya sin archivadas y con ownerId). El grafo de admin ya lo hacía.
  // Más recientes arriba. `updatedAt` ya refleja el último uso real del
  // agente, así que no hace falta un orden manual persistido: los que estás
  // usando suben solos y los viejos se hunden.
  // Modo focus (grilla, kanban y grafo): deja solo los agentes con alguna de
  // las categorías elegidas. Persistido; los ids de categorías borradas se
  // ignoran.
  const { activeFocus, applyFocus } = useDashboardFocus();
  const scopeBubbles = showAll ? teamBubbles : bubbles;
  const [agentQuery, setAgentQuery] = useState('');
  const q = agentQuery.trim().toLowerCase();
  const viewBubbles = applyFocus([...scopeBubbles])
    .filter((b) => !q || b.title.toLowerCase().includes(q) || (b.workspace ?? '').toLowerCase().includes(q))
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  const focusEmpty = activeFocus.length > 0 && viewBubbles.length === 0;
  // Clic inerte sobre agentes ajenos: el admin solo abre los que realmente posee.
  const openGuarded = (id: string) => { if (!showAll || bubbles.some((b) => b.id === id)) onOpenAgent(id); };

  // "Activos" usa el criterio compartido (Claude SDK busy, PTY busy, server
  // up, browser abierto, archivos modificados) — mismo que la card "Agentes
  // en vivo" y la vista de nodos. Sin esto, el header decía "0 agentes
  // activos" mientras la card mostraba 1.
  const activeIds = useActiveBubbleIds(bubbles);
  const active = bubbles.filter((b) => activeIds.has(b.id));
  const busyIds = useBusyBubbleIds();
  const running = active.filter((b) => busyIds.has(b.id) || b.status === 'running' || b.status === 'thinking' || b.status === 'executing');
  const waiting = active.filter((b) => !busyIds.has(b.id) && b.status === 'waiting' as string);
  const errors = bubbles.filter((b) => !busyIds.has(b.id) && b.status === 'error' as string);

  const mainScrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => ecoOn('eco:scroll', ({ dir }) => {
    const el = mainScrollRef.current;
    if (!el) return;
    const step = el.clientHeight * 0.85;
    if (dir === 'top') el.scrollTo({ top: 0, behavior: 'smooth' });
    else if (dir === 'bottom') el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    else if (dir === 'up') el.scrollBy({ top: -step, behavior: 'smooth' });
    else if (dir === 'down') el.scrollBy({ top: step, behavior: 'smooth' });
  }), []);

  const projects = new Set(bubbles.map((b) => b.workspace).filter(Boolean)).size || 1;
  const allIdle = running.length === 0 && waiting.length === 0 && errors.length === 0;

  return (
    <div style={{ display: 'flex', height: '100%', position: 'relative' }}>
      <div ref={mainScrollRef} className="eco-page eco-page--scroll" style={{ overflowX: 'hidden', position: 'relative' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: isPhone ? 12 : 18, alignItems: 'stretch' }}>
          <div style={{ flex: '1.4 1 300px', minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 8 }}>
            {/* En el teléfono no hay barra lateral: la marca vive aquí. */}
            {isPhone ? (
              <div className="eco-hstack" style={{ gap: 9 }}>
                <EcoGlyph size={24}/>
                <span style={{ fontSize: 16, fontWeight: 600 }}>eco</span>
                <div className="eco-eyebrow" style={{ marginLeft: 'auto', textAlign: 'right' }}>{todayLabel(new Date(), lang)}</div>
              </div>
            ) : (
              <div className="eco-eyebrow">{todayLabel(new Date(), lang)}</div>
            )}
            <h1 className="eco-title">
              {tr(active.length === 1 ? 'dash.active_summary_one' : 'dash.active_summary_many', { n: active.length })}
              <br/>
              {tr(projects === 1 ? 'dash.in_projects' : 'dash.in_projects_many', { n: projects })}
            </h1>
            <div className="eco-hstack eco-hstack--wrap" style={{ gap: 8 }}>
              {running.length > 0 && <Chip tone="ok" dot={t.ok}>{tr('dash.stat.running', { n: running.length })}</Chip>}
              {waiting.length > 0 && <Chip tone="warn" dot={t.warn}>{tr('dash.stat.waiting', { n: waiting.length })}</Chip>}
              {errors.length > 0 && <Chip tone="err" dot={t.err}>{tr('dash.stat.errors', { n: errors.length })}</Chip>}
              {allIdle && <Chip dot style={{ color: t.text1 }}>{tr('dash.stat.idle')}</Chip>}
            </div>
          </div>
          <DashboardCards bubbles={bubbles} onOpenAgent={onOpenAgent} compact={isPhone}/>
        </div>

        <div className="eco-hstack eco-hstack--wrap">
          <h2 className="eco-h2">{tr('dash.section.agents')}</h2>
          <span className="eco-count">{viewBubbles.length}</span>
          <div className="eco-spacer"/>
          {isAdmin && (
            <Segmented<DashScope> size="md" value={scope} onChange={setScope} options={[
              { id: 'mine', label: tr('dash.scope.mine') },
              { id: 'all', label: tr('dash.scope.all') },
            ]}/>
          )}
          {/* En escritorio el focus vive junto al buscador del menú. */}
          {isPhone && <FocusButton autoFocusSearch={false}/>}
          <Segmented<DashView> size="md" iconsOnly value={effectiveView} onChange={setView} options={[
            { id: 'grid', icon: IconLayoutGrid, label: tr('dash.view.grid') },
            { id: 'kanban', icon: IconKanban, label: tr('dash.view.board') },
            { id: 'graph', icon: IconNetwork, label: tr('dash.view.graph') },
          ]}/>
          <CreateAgentButton onCreate={onCreateAgent} workspaces={availableWorkspaces}/>
        </div>

        {/* El grafo tiene su propia navegación: el buscador filtra la grilla y el tablero. */}
        {(isPhone || effectiveView !== 'graph') && (
          <label className="eco-inputbar">
            <IconSearch size={16}/>
            <input className="eco-input-bare" value={agentQuery} onChange={(e) => setAgentQuery(e.target.value)}
              placeholder={tr('nav.search_agents')} aria-label={tr('nav.search_agents')} style={{ fontSize: isPhone ? 16 : 14 }}/>
          </label>
        )}

        {/* Cada cambio de vista entra con una transición corta. */}
        <div key={effectiveView + (showAll ? ':all' : '')} className="eco-pane">
        {focusEmpty && effectiveView !== 'graph' ? (
          <div style={{
            padding: '40px 16px', textAlign: 'center',
            fontFamily: t.fontSans, fontSize: 13, color: t.text2,
          }}>{tr('graph.focus.empty')}</div>
        ) : effectiveView === 'grid' ? (
          <GridView
            bubbles={viewBubbles}
            workspaces={availableWorkspaces}
            onOpenAgent={openGuarded}
            onRename={onRename}
            onRemove={onRemove}
            onChangeWorkspace={onChangeWorkspace}
            onToggleCategory={onToggleCategory}
            onCreateAgent={onCreateAgent}
            groupByOwner={showAll}
            ownerNames={showAll ? ownerNames : undefined}
            readOnlyOwnerId={showAll ? (userId ?? null) : null}
          />
        ) : effectiveView === 'kanban' ? (
          <KanbanView
            bubbles={viewBubbles}
            onOpenAgent={openGuarded}
            onCreateAgent={onCreateAgent}
            onSetCategories={onSetCategories}
            focusIds={activeFocus}
            workspaces={availableWorkspaces}
            ownerNames={showAll ? ownerNames : undefined}
            readOnlyOwnerId={showAll ? (userId ?? null) : null}
          />
        ) : showAll ? (
          // Admin en modo "todos": el MISMO GraphView agrupado por usuario
          // (Eco → usuario → sus bubbles), con todas las animaciones/controles.
          <div className="eco-graphsurface">
            <GraphView
              bubbles={applyFocus(teamBubbles)}
              groupMode="owner"
              ownerNames={ownerNames}
              onOpenAgent={openGuarded}
            />
          </div>
        ) : (
          <div className="eco-graphsurface">
            <GraphView bubbles={applyFocus(bubbles)} onOpenAgent={onOpenAgent}/>
          </div>
        )}
        </div>
      </div>

      {/* El input global se removió del Dashboard. Para crear un agente
          nuevo, usar el botón "+" del grid. */}
    </div>
  );
}

// The header names the day instead of greeting the user.
function todayLabel(d: Date, lang: string): string {
  const s = new Intl.DateTimeFormat(lang, { weekday: 'long', day: 'numeric', month: 'long' }).format(d);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ─────────────────────────── Dashboard top cards
// 4 cards con info útil: próxima acción, agentes en vivo, recursos en uso,
// estado del sistema. Diseño Liquid Glass con icono prominente + número
// grande + sub-label.

function DashboardCards({
  bubbles, compact = false,
}: {
  bubbles: Bubble[];
  onOpenAgent: (id: string) => void;
  compact?: boolean;
}) {
  // Con `nowrap` + minWidth 180 las tres cards exigen 540px antes de poder
  // acomodarse: en el teléfono envuelven y quedan a mitad de ancho cada una.
  const slot: CSSProperties = compact
    ? { flex: '1 1 140px', minWidth: 140, display: 'flex' }
    : { flex: '1 1 180px', minWidth: 180, display: 'flex' };
  return (
    <div style={{
      display: 'flex',
      flexDirection: 'row',
      flexWrap: compact ? 'wrap' : 'nowrap',
      alignItems: 'stretch',
      gap: compact ? 10 : 16,
      marginBottom: 8,
      // Las cards viven en el lado DERECHO del header — usamos marginLeft
      // auto para empujarlas al borde derecho dentro del flex padre.
      marginLeft: compact ? undefined : 'auto',
      // Cards encogibles: cada una mínimo 180px, crecen equitativamente.
      // Si no entran en una fila, el flex-wrap del padre las envía abajo.
      flex: '1 1 auto',
      ...(compact ? { width: '100%' } : { maxWidth: 760 }), // 3 × 240 + 2 × gap; tope para no estirarse demás
    }}>
      <div style={slot}><LiveAgentsCard bubbles={bubbles}/></div>
      <div style={slot}><ResourcesCard bubbles={bubbles}/></div>
      <div style={slot}><SystemStatusCard/></div>
    </div>
  );
}

function CardShell({
  accentBorder = false, onClick, children,
}: {
  icon?: (p: IconProps) => JSX.Element;
  iconColor?: string;
  accentBorder?: boolean;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <div onClick={onClick}
      className={`eco-card${onClick ? ' eco-card--click' : ''}`}
      style={{
        width: '100%', height: '100%', boxSizing: 'border-box', display: 'flex', flexDirection: 'column',
        ...(accentBorder ? { boxShadow: 'inset 0 0 0 1px var(--ac-line)' } : null),
      }}>
      {children}
    </div>
  );
}

function LiveAgentsCard({ bubbles }: { bubbles: Bubble[] }) {
  const t = useTokens();
  const tr = useT();
  // Mismo criterio que la graph view: contamos agentes "activos" usando
  // dev server / browser / archivos modificados / Claude busy. El
  // bubble.status solo NO alcanza — está en 'idle' aunque haya server up.
  const activeIds = useActiveBubbleIds(bubbles);
  const active = activeIds.size;
  const busyIds = useBusyBubbleIds();
  const running = bubbles.filter((b) => busyIds.has(b.id) || b.status === 'running' || b.status === 'thinking' || b.status === 'executing').length;
  const waiting = bubbles.filter((b) => !busyIds.has(b.id) && b.status === 'waiting').length;
  const errors = bubbles.filter((b) => !busyIds.has(b.id) && b.status === 'error').length;
  const idle = bubbles.length - active - errors;
  const total = bubbles.length;
  const pct = (n: number) => total === 0 ? 0 : (n / total) * 100;
  void running; void waiting;

  return (
    <CardShell icon={IconZap} iconColor={t.accent}>
      <div className="eco-eyebrow" style={{ fontSize: 11, marginBottom: 8 }}>{tr('dash.card.live.title')}</div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
        <span style={{
          fontSize: 36, lineHeight: 1.05, letterSpacing: '-0.03em', color: t.text0,
        }}>{active}</span>
        <span style={{ fontFamily: t.fontMono, color: t.text3 }}>/ {total}</span>
      </div>
      {/* Mini barra horizontal apilada: running | waiting | errors | idle */}
      <div style={{
        height: 6, borderRadius: 4, marginTop: 8,
        background: t.raised, overflow: 'hidden',
        display: 'flex',
      }}>
        {running > 0 && <div style={{ width: `${pct(running)}%`, background: t.ok }}/>}
        {waiting > 0 && <div style={{ width: `${pct(waiting)}%`, background: t.warn }}/>}
        {errors > 0 && <div style={{ width: `${pct(errors)}%`, background: t.err }}/>}
        {idle > 0 && <div style={{ width: `${pct(idle)}%`, background: t.text3, opacity: 0.4 }}/>}
      </div>
      {/* Solo mostramos los conteos que aportan info — un "● 0" no sirve. */}
      <div style={{
        display: 'flex', gap: 10, marginTop: 8,
        fontSize: 11, color: t.text2, fontFamily: t.fontMono,
      }}>
        {running > 0 && <span><span style={{ color: t.ok }}>●</span> {running}</span>}
        {waiting > 0 && <span><span style={{ color: t.warn }}>●</span> {waiting}</span>}
        {errors > 0 && <span><span style={{ color: t.err }}>●</span> {errors}</span>}
        {idle > 0 && <span><span style={{ color: t.text3 }}>●</span> {idle}</span>}
      </div>
    </CardShell>
  );
}

function ResourcesCard({ bubbles }: { bubbles: Bubble[] }) {
  const t = useTokens();
  const tr = useT();

  // ─── Counts en vivo de cada subsistema ──────────────────────────────────
  // Todos filtran por burbujas vivas (`liveIds`) y reflejan estado ACTIVO en
  // tiempo real — mismo criterio que los satélites de la vista de nodos.
  const liveIds = new Set(bubbles.map((b) => b.id));

  // Terminales: PTYs abiertos en cualquier bubble viva (mismo criterio que
  // el satélite "pty" en la vista de nodos, que se prende con b.ptyOpen).
  // Antes solo contábamos los busy — pero el label es "Terminales activas"
  // = abiertas, no procesando. Así matchea el satélite.
  const ptys = bubbles.filter((b) => b.ptyOpen).length;
  // Mantenemos referencia al hook para no perder el suscriptor de eventos
  // que actualiza el spinner de "Procesando…" en los satélites individuales.
  void useBusyBubbleIds();

  // Dev servers: escuchamos eco:dev_status para mantener un Map por bubble.
  // Seed inicial con /dev/active para no perder estado al montar el dashboard
  // después de que los servers ya estén corriendo.
  const [serverRoles, setServerRoles] = useState<Record<string, Set<string>>>({});
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await apiFetch('/dev/active');
        if (!r.ok || cancelled) return;
        const data = await r.json() as { sessions: Array<{ bubbleId: string; role: string; status: string }> };
        const seed: Record<string, Set<string>> = {};
        for (const s of data.sessions ?? []) {
          if (s.status !== 'running' && s.status !== 'starting') continue;
          if (!seed[s.bubbleId]) seed[s.bubbleId] = new Set();
          seed[s.bubbleId]!.add(s.role);
        }
        setServerRoles((prev) => ({ ...prev, ...seed }));
      } catch { /* noop */ }
    })();
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    return ecoOn('eco:dev_status', (d) => {
      const role = d.role ?? 'main';
      const live = d.status === 'running' || d.status === 'starting';
      setServerRoles((prev) => {
        const cur = new Set(prev[d.bubbleId] ?? []);
        if (live) cur.add(role); else cur.delete(role);
        return { ...prev, [d.bubbleId]: cur };
      });
    });
  }, []);
  const servers = Object.entries(serverRoles)
    .filter(([id]) => liveIds.has(id))
    .reduce((sum, [, s]) => sum + s.size, 0);

  // Navegadores con URL: leemos localStorage + escuchamos eco:browser_url_changed
  // para vivos updates sin re-leer todo el storage en cada render.
  const [browsersSet, setBrowsersSet] = useState<Set<string>>(() => {
    const s = new Set<string>();
    try {
      for (const b of bubbles) {
        if (window.localStorage.getItem(`eco.browser.url.${b.id}`)) s.add(b.id);
      }
    } catch { /* noop */ }
    return s;
  });
  useEffect(() => {
    return ecoOn('eco:browser_url_changed', (e) => {
      setBrowsersSet((prev) => {
        const next = new Set(prev);
        if (e.hasUrl) next.add(e.bubbleId); else next.delete(e.bubbleId);
        return next;
      });
    });
  }, []);
  // Filtramos por bubbles vivas — si una se cerró, su entry en el set queda
  // huérfana hasta el siguiente unload.
  const browsers = [...browsersSet].filter((id) => liveIds.has(id)).length;

  // Archivos modificados: comparte cache con FilesPanel y el Dashboard.
  const hasFilesMap = useBubbleHasFilesMap(
    bubbles.map((b) => ({ id: b.id, workspace: b.workspace || '' })),
  );
  const files = bubbles.filter((b) => hasFilesMap.get(b.id)).length;

  // Remote control activo por bubble — usamos el evento del RemoteControlBar.
  const [remoteSet, setRemoteSet] = useState<Set<string>>(() => {
    const s = new Set<string>();
    try {
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && k.startsWith('eco.remote.') && window.localStorage.getItem(k)) {
          s.add(k.slice('eco.remote.'.length));
        }
      }
    } catch { /* noop */ }
    return s;
  });
  useEffect(() => {
    function onChange(e: Event) {
      const detail = (e as CustomEvent<{ bubbleId: string; slug: string | null }>).detail;
      if (!detail?.bubbleId) return;
      setRemoteSet((prev) => {
        const next = new Set(prev);
        if (detail.slug) next.add(detail.bubbleId); else next.delete(detail.bubbleId);
        return next;
      });
    }
    window.addEventListener('eco:remote-changed', onChange);
    return () => window.removeEventListener('eco:remote-changed', onChange);
  }, []);
  const remote = [...remoteSet].filter((id) => liveIds.has(id)).length;

  // Worktrees: uno por bubble con workspace git. Cada bubble tiene su propio
  // worktree aislado (~/.eco/worktrees/<bubbleId>), aunque varias bubbles
  // compartan el mismo workspace padre.
  const worktrees = bubbles.filter((b) => !!b.workspace).length;

  // Colores en sync con los satélites de la vista de nodos para que el
  // user reconozca cada subsistema con el mismo color en ambos lados.
  const items = [
    { icon: IconTerminal, count: ptys,      color: t.ok,      label: tr('dash.card.res.ptys') },       // verde
    { icon: IconCpu,      count: servers,   color: '#facc15', label: tr('dash.card.res.servers') },    // amarillo
    { icon: IconGlobe,    count: browsers,  color: '#94a3b8', label: tr('dash.card.res.browsers') },   // gris
    { icon: IconGithub,   count: files,     color: '#a855f7', label: tr('dash.card.res.files') },      // morado
    { icon: IconCommand,  count: remote,    color: '#d97757', label: tr('dash.card.res.remote') },     // naranja Claude
    { icon: IconFolder,   count: worktrees, color: t.text2,   label: tr('dash.card.res.worktrees') },  // gris tema (sin satélite asociado)
  ];

  const openItems = items.filter((it) => it.count > 0);

  return (
    <CardShell icon={IconLayers} iconColor={t.busy}>
      <div className="eco-eyebrow" style={{ fontSize: 11, marginBottom: 8 }}>{tr('dash.card.res.title')}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {openItems.length === 0 ? (
          <span style={{ fontSize: 12, color: t.text3 }}>{tr('dash.card.res.empty')}</span>
        ) : openItems.map((it) => (
          <div key={it.label} style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span style={{ flex: 1, fontSize: 12, color: t.text2 }}>{it.label}</span>
            <span style={{ fontSize: 13, color: t.text0 }}>{it.count}</span>
          </div>
        ))}
      </div>
    </CardShell>
  );
}

function SystemStatusCard() {
  const t = useTokens();
  const tr = useT();
  // Estados básicos — backend siempre OK (si estás viendo esto, está vivo).
  const [apiKey, setApiKey] = useState<'ok' | 'missing' | 'invalid'>('missing');
  const [obsidianActive, setObsidianActive] = useState<boolean>(false);
  useEffect(() => {
    let cancel = false;
    apiFetch('/config/api-key').then(async (r) => {
      if (cancel) return;
      if (r.ok) {
        const data = await r.json().catch(() => ({}));
        setApiKey(data?.configured ? 'ok' : 'missing');
      }
    }).catch(() => { /* noop */ });
    // Obsidian: activo = configurado + habilitado.
    apiFetch('/integrations/obsidian/status').then(async (r) => {
      if (cancel || !r.ok) return;
      const data = await r.json().catch(() => ({}));
      setObsidianActive(!!(data?.configured && data?.enabled));
    }).catch(() => { /* noop */ });
    return () => { cancel = true; };
  }, []);

  const rows = [
    { label: tr('dash.card.sys.backend'),  color: t.ok },
    { label: tr('dash.card.sys.apikey'),   color: apiKey === 'ok' ? t.ok : (apiKey === 'invalid' ? t.err : t.warn) },
    // Obsidian solo aparece cuando está activo.
    ...(obsidianActive ? [{ label: tr('dash.card.sys.obsidian'), color: t.ok }] : []),
  ];

  return (
    <CardShell icon={IconShield} iconColor={t.ok}>
      <div className="eco-eyebrow" style={{ fontSize: 11, marginBottom: 8 }}>{tr('dash.card.sys.title')}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {rows.map((r, i) => (
          <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{
              width: 7, height: 7, borderRadius: '50%',
              background: r.color,
            }}/>
            <span style={{ fontSize: 12, color: t.text1, fontFamily: t.fontSans }}>{r.label}</span>
          </div>
        ))}
      </div>
    </CardShell>
  );
}


function AgentBubble({
  bubble, workspaces, onClick, onRename, onRemove, onChangeWorkspace, onToggleCategory,
  ownerLabel, readOnly = false, changes = 0,
}: {
  bubble: Bubble;
  workspaces: string[];
  onClick: () => void;
  onRename: (title: string) => void;
  onRemove: () => void;
  onChangeWorkspace: (ws: string) => void;
  onToggleCategory: (categoryId: string | undefined) => void;
  ownerLabel?: string;
  readOnly?: boolean;
  changes?: number;
}) {
  const t = useTokens();
  const [hover, setHover] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(bubble.title);
  const menuAnchorRef = useRef<HTMLDivElement>(null);
  const tr = useT();
  const isPhone = useIsPhone();
  const state = (bubble.status as AgentState) || 'idle';
  const sColor = stateColor(state, t);
  const busy = useBubbleBusy(bubble.id);
  const { byId: categoryById } = useCategories();
  const bubbleCategories = (bubble.categoryIds ?? [])
    .map(categoryById)
    .filter((c): c is NonNullable<ReturnType<typeof categoryById>> => c !== null);
  const STATE_LABELS_I18N: Record<AgentState, string> = {
    idle: tr('state.idle'),
    pending: tr('state.pending'),
    running: tr('state.running'),
    waiting: tr('state.waiting'),
    paused: tr('state.paused'),
    done: tr('state.done'),
    error: tr('state.error'),
    thinking: tr('state.thinking'),
    executing: tr('state.executing'),
  };
  const minutesAgo = Math.max(1, Math.round((Date.now() - bubble.updatedAt) / 60000));
  const tStr = minutesAgo < 60 ? `${minutesAgo}m` : `${Math.round(minutesAgo / 60)}h`;

  useEffect(() => { setDraft(bubble.title); }, [bubble.title]);

  function commitRename() {
    const v = draft.trim();
    if (v && v !== bubble.title) onRename(v);
    setRenaming(false);
  }

  function startRename(e?: React.MouseEvent) {
    e?.stopPropagation();
    setDraft(bubble.title);
    setRenaming(true);
    setMenuOpen(false);
  }

  return (
    <div
      onClick={() => !renaming && onClick()}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => { setHover(false); setMenuOpen(false); }}
      style={{
        position: 'relative',
        ...glassEffect(t, { hovered: hover, intensity: 'normal' }),
        borderRadius: 18,
        padding: isPhone ? '14px 14px 12px' : '16px',
        cursor: renaming ? 'default' : 'pointer',
        transition: T_UI,
        overflow: 'visible',
        flex: 1, minWidth: 0,
        display: 'flex', flexDirection: 'column', gap: 12,
        ...(busy ? { boxShadow: `inset 0 0 0 1px ${t.accentLine}` } : null),
      }}
    >
      <div style={{
        display: 'flex', alignItems: 'flex-start',
        gap: isPhone ? 10 : 12,
      }}>
        <AgentGlyph size={32} state={state} letter={bubbleLetter(bubble.title)} accent={bubble.accent}/>
        <div style={{ flex: 1, minWidth: 0 }}>
          {renaming ? (
            <input
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onClick={(e) => e.stopPropagation()}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); commitRename(); }
                if (e.key === 'Escape') { setDraft(bubble.title); setRenaming(false); }
              }}
              style={{
                width: '100%', boxSizing: 'border-box',
                background: t.bg3, border: `1px solid ${t.accent}`,
                borderRadius: 8, padding: '4px 8px',
                fontFamily: t.fontSans, fontSize: 14, fontWeight: 500, color: t.text0,
                outline: 'none',
              }}
            />
          ) : (
            <div
              onDoubleClick={(e) => { if (!readOnly) startRename(e); }}
              title={readOnly ? undefined : tr('dash.bubble.rename_tip')}
              style={{
                fontFamily: t.fontSans, fontSize: 14, fontWeight: 500, color: t.text0,
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
              }}>{bubble.title}</div>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
            <StatusDot color={busy ? t.ok : sColor} pulse={busy || state === 'running' || state === 'thinking' || state === 'executing'} size={6}/>
            <span style={{ fontSize: 12, color: busy || state !== 'idle' ? t.text1 : t.text2 }}>
              {busy ? tr('detail.agent.state.working') : (STATE_LABELS_I18N[state] || tr('state.idle'))}
            </span>
            <span style={{ color: t.text3 }}>·</span>
            <span style={{ fontSize: 12, color: t.text2 }}>{tStr}</span>
            {changes > 0 && (
              <>
                <span style={{ color: t.text3 }}>·</span>
                <span style={{ fontSize: 12, color: t.text2 }}>
                  {changes === 1 ? tr('dash.bubble.files_one') : tr('dash.bubble.files_many', { n: changes })}
                </span>
              </>
            )}
            {ownerLabel && (
              <span title={tr('dash.bubble.owner')} style={{
                display: 'inline-flex', alignItems: 'center', gap: 4,
                padding: '1px 8px', borderRadius: 999,
                background: t.accentFaint, border: `1px solid ${t.accentDim}`,
                fontSize: 11, fontWeight: 500, color: t.accent,
                whiteSpace: 'nowrap', maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis',
              }}>{ownerLabel}</span>
            )}
          </div>
        </div>
        {!readOnly && (
          <div ref={menuAnchorRef} style={{ position: 'relative' }}>
            <IconBtn
              icon={IconMore}
              size={26}
              onClick={(e) => { e.stopPropagation(); setMenuOpen((o) => !o); }}
            />
            {menuOpen && (
              <BubbleMenu
                anchorRef={menuAnchorRef}
                onClose={() => setMenuOpen(false)}
                onRename={startRename}
                onRemove={(e) => { e.stopPropagation(); onRemove(); setMenuOpen(false); }}
                bubbleId={bubble.id}
                groupId={bubble.groupId}
                currentCategoryIds={bubble.categoryIds}
                // Toggle de categoría deja el menú abierto (multi-selección);
                // "Sin categoría" (undefined) limpia todo y cierra.
                onToggleCategory={(catId) => { onToggleCategory(catId); if (!catId) setMenuOpen(false); }}
              />
            )}
          </div>
        )}
      </div>

      {bubbleCategories.length > 0 && (
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{
            minWidth: 0,
            display: 'inline-flex', alignItems: 'center', gap: 4,
            flexWrap: 'wrap',
          }}>
            {bubbleCategories.map((category) => (
              <span key={category.id} style={{
                display: 'inline-flex', alignItems: 'center', gap: 7,
                padding: '2px 10px', borderRadius: 11,
                background: t.raised,
                fontSize: 12, color: t.text0,
                whiteSpace: 'nowrap', maxWidth: 130,
                overflow: 'hidden', textOverflow: 'ellipsis',
              }}>
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: category.color, flexShrink: 0 }}/>
                {category.name}
              </span>
            ))}
          </span>
      </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 'auto' }}>
        {readOnly ? (
          <span style={{
            display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0,
            background: t.bg3, border: `1px solid ${t.glassBorder}`,
            borderRadius: 999, padding: '4px 10px',
            fontFamily: t.fontMono, fontSize: 11, color: bubble.workspace ? t.text1 : t.text3,
          }} title={bubble.workspace}>
            <IconFolder size={10}/>
            <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {bubble.workspace ? bubble.workspace.split('/').filter(Boolean).slice(-2).join('/') : tr('wsp.chip.none')}
            </span>
          </span>
        ) : (
          <>
            <WorkspaceChip
              workspace={bubble.workspace}
              workspaces={workspaces}
              onChange={onChangeWorkspace}
            />
            <div style={{ display: 'flex', gap: 2 }}>
              {state === 'running' || state === 'thinking' || state === 'executing' ? (
                <IconBtn icon={IconPause} size={26} title={tr('dash.bubble.pause')}/>
              ) : state === 'paused' ? (
                <IconBtn icon={IconPlay} size={26} title={tr('dash.bubble.resume')}/>
              ) : state === 'error' ? (
                <IconBtn icon={IconResume} size={26} title={tr('dash.bubble.retry')}/>
              ) : null}
              <IconBtn icon={IconExt} size={26} title={tr('dash.bubble.open_detail')}/>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// Best-effort: detectamos el home del user a partir de un path conocido
// para mostrar los workspaces como `~/Documents/...` en lugar del absoluto.
// Cacheado para no recalcular en cada render.
let _cachedHome = '';
function getHome(): string {
  if (_cachedHome) return _cachedHome;
  try {
    // Buscamos un workspace en localStorage y nos quedamos con el prefijo
    // común estándar de macOS: /Users/<name>/.
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (!k) continue;
      const v = window.localStorage.getItem(k) || '';
      const m = v.match(/^\/Users\/[^/]+/);
      if (m) { _cachedHome = m[0]; return _cachedHome; }
    }
  } catch { /* noop */ }
  return '';
}

// Hook + modal compartido para naming de agente nuevo. Lo usan el botón
// del header del Dashboard y la columna "Sin categoría" del Kanban.
function useNameAgentDialog(
  onCreate: (title?: string, workspace?: string, baseBranch?: string) => void,
  workspaces: string[],
) {
  const [open, setOpen] = useState(false);
  const dialog = <NameAgentDialog open={open} onClose={() => setOpen(false)} onCreate={onCreate} workspaces={workspaces}/>;
  return { open: () => setOpen(true), dialog };
}

// Selector de workspace compartido por el diálogo del header y la tarjeta
// "nuevo agente" de la grilla. Solo aparece con más de un workspace. El
// filtro mira el path completo, así "aditum" matchea aunque la carpeta se
// llame distinto; el seleccionado se conserva aunque el filtro lo oculte.
function WorkspacePicker({ workspaces, selected, onSelect, onSubmit }: {
  workspaces: string[];
  selected: string;
  onSelect: (ws: string) => void;
  onSubmit: () => void;
}) {
  const tr = useT();
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const visible = q ? workspaces.filter((ws) => ws.toLowerCase().includes(q)) : workspaces;
  if (workspaces.length <= 1) return null;
  const home = getHome();
  return (
    <div className="eco-dialog__section">
      <div className="eco-field-label">{tr('dash.bubble.workspace_label')}</div>
      <div className="eco-optlist">
        <label className="eco-optlist__search">
          <IconSearch size={15}/>
          <input
            className="eco-input-bare"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              // Con un único match, Enter lo elige y crea: el teclado alcanza
              // sin bajar a la lista.
              if (e.key === 'Enter' && visible.length === 1) {
                onSelect(visible[0]!);
                onSubmit();
              }
            }}
            placeholder={tr('dash.bubble.workspace_search')}
          />
        </label>
        {/* La lista scrollea sola: con muchas carpetas empujaba los botones
            fuera de la ventana. */}
        <div className="eco-optlist__scroll" style={{ maxHeight: 236 }}>
          {visible.length === 0 && (
            <div className="eco-faint" style={{ padding: '12px 4px', textAlign: 'center' }}>
              {tr('dash.bubble.workspace_no_match')}
            </div>
          )}
          {visible.map((ws) => {
            const active = selected === ws;
            const name = ws.split('/').filter(Boolean).slice(-1)[0] || ws;
            const display = ws.startsWith(home) ? '~' + ws.slice(home.length) : ws;
            return (
              <button
                key={ws}
                type="button"
                onClick={() => onSelect(ws)}
                title={ws}
                className={`eco-option${active ? ' is-on' : ''}`}>
                <span className="eco-option__tile"><IconFolder size={16}/></span>
                <span className="eco-option__text">
                  <span className="eco-option__title">{name}</span>
                  <span className="eco-option__sub">{display}</span>
                </span>
                {active && <IconCheck size={16} className="eco-option__check"/>}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function NameAgentDialog({
  open, onClose, onCreate, workspaces,
}: {
  open: boolean;
  onClose: () => void;
  onCreate: (title?: string, workspace?: string, baseBranch?: string) => void;
  workspaces: string[];
}) {
  const tr = useT();
  const isPhone = useIsPhone();
  const keyboardInset = useKeyboardInset();
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  // Flujo nuevo: PRIMERO elegís workspace, DESPUÉS el branch. Los branches
  // listados son los favoritos del workspace seleccionado (configurables en
  // Settings → Carpetas). Si no hay favoritos para ese ws, solo "otra…".
  const defaultWs = typeof window !== 'undefined'
    ? (window.localStorage?.getItem('eco.workspace.default') || '')
    : '';
  const [selectedWs, setSelectedWs] = useState<string>(() => {
    if (defaultWs && workspaces.includes(defaultWs)) return defaultWs;
    return workspaces[0] || '';
  });
  const favorites = useMemo<string[]>(() => {
    if (!selectedWs) return [];
    try {
      const raw = getWorkspaceConfig(selectedWs).baseBranches;
      return raw.split(',').map((s) => s.trim()).filter(Boolean);
    } catch { return []; }
  }, [selectedWs]);
  const lastChosen = (() => {
    if (!selectedWs) return '';
    try { return window.localStorage.getItem(`eco.worktree.last_branch.${selectedWs}`) || ''; }
    catch { return ''; }
  })();
  const [baseBranch, setBaseBranch] = useState<string>(() => lastChosen || favorites[0] || '');
  // Modo "otra...": el user typea una rama custom no listada.
  const [customMode, setCustomMode] = useState(false);
  const [customDraft, setCustomDraft] = useState('');

  useEffect(() => {
    if (open) {
      setDraft('');
      // Re-evaluamos workspace al abrir (puede haber cambiado el default).
      const ws = (defaultWs && workspaces.includes(defaultWs)) ? defaultWs : (workspaces[0] || '');
      setSelectedWs(ws);
      setCustomMode(false);
      setCustomDraft('');
      const id = window.setTimeout(() => inputRef.current?.focus(), 60);
      return () => window.clearTimeout(id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Cuando cambia el workspace seleccionado, reset al baseBranch desde
  // los favoritos / last_chosen del NUEVO ws.
  useEffect(() => {
    if (!selectedWs) { setBaseBranch(''); return; }
    let last = '';
    try { last = window.localStorage.getItem(`eco.worktree.last_branch.${selectedWs}`) || ''; }
    catch { /* noop */ }
    let favs: string[] = [];
    try {
      const raw = getWorkspaceConfig(selectedWs).baseBranches;
      favs = raw.split(',').map((s) => s.trim()).filter(Boolean);
    } catch { /* noop */ }
    setBaseBranch(last || favs[0] || '');
    setCustomMode(false);
    setCustomDraft('');
  }, [selectedWs]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  function submit() {
    const v = draft.trim();
    const branch = customMode ? customDraft.trim() : baseBranch.trim();
    if (branch && selectedWs) {
      try { window.localStorage.setItem(`eco.worktree.last_branch.${selectedWs}`, branch); }
      catch { /* noop */ }
    }
    onClose();
    onCreate(v || undefined, selectedWs || undefined, branch || undefined);
  }

  // Portal: la hoja del shell crea un contexto de apilamiento y el velo debe
  // cubrir también la barra lateral y el dock.
  return createPortal(
    <div
      className="eco-scrim"
      onClick={onClose}
      // El overlay es fixed, así que el teclado de iOS lo taparía por abajo.
      // Cortarlo en la altura del teclado deja la sheet completa a la vista.
      style={{ bottom: keyboardInset }}>
      <div
        className="eco-dialog"
        role="dialog" aria-modal="true" aria-label={tr('dash.bubble.new')}
        onClick={(e) => e.stopPropagation()}
        // Sin tope de altura, con muchas carpetas el diálogo crecía más que la
        // ventana y los botones quedaban fuera de pantalla.
        style={{ maxHeight: isPhone ? dvh(85) : vh(88), ...(isPhone && keyboardInset > 0 ? { paddingBottom: 20 } : null) }}>
        <div className="eco-dialog__head">
          <span className="eco-dialog__tile"><IconAgent size={20} strokeWidth={2}/></span>
          <h2 className="eco-dialog__title">{tr('dash.bubble.new')}</h2>
          <IconBtn icon={IconX} size={32} onClick={onClose} title={tr('common.close')}/>
        </div>
        {workspaces.length === 0 ? (
          <>
            <div className="eco-dialog__section" style={{ textAlign: 'center', padding: '8px 4px' }}>
              <div className="eco-label">{tr('wsp.no_workspaces')}</div>
              <div className="eco-dialog__body">{tr('wsp.ask_admin')}</div>
            </div>
            <div className="eco-dialog__foot">
              <div className="eco-dialog__actions">
                <button type="button" onClick={onClose} className="eco-btn eco-btn--lg eco-btn--outline">
                  {tr('common.close')}
                </button>
              </div>
            </div>
          </>
        ) : (
        <>
        <div className="eco-dialog__section">
          <label className="eco-field-label" htmlFor="eco-new-agent-name">{tr('dash.bubble.name_label')}</label>
          <input
            id="eco-new-agent-name"
            ref={inputRef}
            className="eco-field"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
            placeholder={tr('dash.bubble.name_placeholder')}
          />
        </div>
        <WorkspacePicker workspaces={workspaces} selected={selectedWs} onSelect={setSelectedWs} onSubmit={submit}/>
        {/* Selector de rama base — siempre visible cuando hay workspace
            seleccionado. Favoritos vienen de Settings → Carpetas → ws actual.
            Si no hay favoritos para este ws, mostramos solo "otra…". */}
        <div className="eco-dialog__section">
          <div className="eco-field-label">
            {tr('dash.bubble.base_branch_label')} {favorites.length === 0 && (
              <span className="eco-faint">{tr('dash.bubble.base_branch_no_favorites')}</span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {favorites.map((b: string) => {
              const active = !customMode && baseBranch === b;
              return (
                <button
                  key={b}
                  type="button"
                  onClick={() => { setCustomMode(false); setBaseBranch(b); }}
                  className={`eco-choice eco-choice--mono${active ? ' is-on' : ''}`}>{b}</button>
              );
            })}
            <button
              type="button"
              onClick={() => setCustomMode(true)}
              className={`eco-choice eco-choice--dashed${customMode ? ' is-on' : ''}`}>{tr('dash.bubble.base_branch_other')}</button>
          </div>
          {customMode && (
            <input
              className="eco-field eco-field--mono"
              value={customDraft}
              onChange={(e) => setCustomDraft(e.target.value)}
              placeholder={tr('dash.branch_name_placeholder')}
              spellCheck={false}
              autoCorrect="off"
            />
          )}
        </div>
        <div className="eco-dialog__foot">
          <div className="eco-dialog__hint">{tr('dash.bubble.enter_hint')}</div>
          <div className="eco-dialog__actions">
            <button type="button" onClick={onClose} className="eco-btn eco-btn--lg eco-btn--outline">
              {tr('common.cancel')}
            </button>
            <button type="button" onClick={submit} className="eco-btn eco-btn--lg eco-btn--primary">
              {tr('common.create')}
            </button>
          </div>
        </div>
        </>
        )}
      </div>
    </div>,
    document.body,
  );
}

// Botón "Nuevo agente" (header del Dashboard) — pill prominent.
function CreateAgentButton({
  onCreate, workspaces,
}: {
  onCreate: (title?: string, workspace?: string, baseBranch?: string) => void;
  workspaces: string[];
}) {
  const t = useTokens();
  const tr = useT();
  const { open, dialog } = useNameAgentDialog(onCreate, workspaces);
  return (
    <>
      <button
        type="button"
        onClick={open}
        title={tr('dash.bubble.new')}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 6,
          padding: '6px 12px', borderRadius: 8, border: 0,
          background: t.accent, color: t.accentOn,
          fontFamily: t.fontSans, fontSize: 12, fontWeight: 500,
          cursor: 'pointer',
        }}>
        <IconAgent size={14} strokeWidth={2}/>
        {tr('dash.bubble.new')}
      </button>
      {dialog}
    </>
  );
}

function NewAgentCard({
  onCreate, workspaces,
}: {
  onCreate: (title?: string, workspace?: string, baseBranch?: string) => void;
  workspaces: string[];
}) {
  const t = useTokens();
  const tr = useT();
  const isPhone = useIsPhone();
  const [h, setH] = useState(false);
  const [naming, setNaming] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  // Mismo flujo que el dialog del header: workspace primero, branch después
  // basado en los favoritos del workspace.
  const defaultWs = typeof window !== 'undefined'
    ? (window.localStorage?.getItem('eco.workspace.default') || '')
    : '';
  const [selectedWs, setSelectedWs] = useState<string>(() => {
    if (defaultWs && workspaces.includes(defaultWs)) return defaultWs;
    return workspaces[0] || '';
  });
  const favorites = useMemo<string[]>(() => {
    if (!selectedWs) return [];
    try {
      const raw = getWorkspaceConfig(selectedWs).baseBranches;
      return raw.split(',').map((s) => s.trim()).filter(Boolean);
    } catch { return []; }
  }, [selectedWs]);
  const [baseBranch, setBaseBranch] = useState<string>('');
  const [customMode, setCustomMode] = useState(false);
  const [customDraft, setCustomDraft] = useState('');

  useEffect(() => {
    if (naming) {
      inputRef.current?.focus();
      const ws = (defaultWs && workspaces.includes(defaultWs)) ? defaultWs : (workspaces[0] || '');
      setSelectedWs(ws);
      setCustomMode(false);
      setCustomDraft('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [naming]);

  useEffect(() => {
    if (!selectedWs) { setBaseBranch(''); return; }
    let last = '';
    try { last = window.localStorage.getItem(`eco.worktree.last_branch.${selectedWs}`) || ''; }
    catch { /* noop */ }
    let favs: string[] = [];
    try {
      const raw = getWorkspaceConfig(selectedWs).baseBranches;
      favs = raw.split(',').map((s) => s.trim()).filter(Boolean);
    } catch { /* noop */ }
    setBaseBranch(last || favs[0] || '');
    setCustomMode(false);
    setCustomDraft('');
  }, [selectedWs]);

  function submit() {
    const v = draft.trim();
    const branch = customMode ? customDraft.trim() : baseBranch.trim();
    if (branch && selectedWs) {
      try { window.localStorage.setItem(`eco.worktree.last_branch.${selectedWs}`, branch); }
      catch { /* noop */ }
    }
    onCreate(v || undefined, selectedWs || undefined, branch || undefined);
    setDraft('');
    setNaming(false);
  }

  if (naming) {
    return (
      <div
        style={{
          ...glassEffect(t, { intensity: 'normal' }),
          border: `1px solid ${t.accentDim}`,
          borderRadius: 16,
          padding: isPhone ? 16 : 24,
          display: 'flex', flexDirection: 'column', gap: isPhone ? 10 : 16,
        }}
      >
        <div style={{
          width: 44, height: 44, borderRadius: '50%',
          background: t.bg3, display: 'flex', alignItems: 'center', justifyContent: 'center',
          border: `1px solid ${t.glassBorder}`, color: t.accent,
        }}>
          <IconAgent size={22} strokeWidth={1.8}/>
        </div>
        <div style={{ fontSize: 13, color: t.text2 }}>{tr('dash.bubble.name_label')}</div>
        <input
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={tr('dash.bubble.name_placeholder')}
          onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
            if (e.key === 'Enter') submit();
            if (e.key === 'Escape') { setDraft(''); setNaming(false); }
          }}
          style={{
            width: '100%', boxSizing: 'border-box',
            background: t.bg2, border: `1px solid ${t.glassBorder}`,
            borderRadius: 10, padding: '10px 12px',
            fontFamily: t.fontSans, fontSize: 14, color: t.text0,
            outline: 'none',
          }}
        />
        <WorkspacePicker workspaces={workspaces} selected={selectedWs} onSelect={setSelectedWs} onSubmit={submit}/>
        {/* Picker de rama base — favoritos del workspace seleccionado. */}
        <div>
          <div style={{ fontSize: 11, color: t.text2, marginBottom: 6 }}>
            {tr('dash.bubble.base_branch_label')} {favorites.length === 0 && (
              <span style={{ color: t.text3, fontWeight: 400 }}>
                {tr('dash.bubble.base_branch_no_favorites')}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {favorites.map((b: string) => {
              const active = !customMode && baseBranch === b;
              return (
                <button
                  key={b}
                  type="button"
                  onClick={() => { setCustomMode(false); setBaseBranch(b); }}
                  style={{
                    padding: '6px 10px', borderRadius: 999,
                    border: `1px solid ${active ? t.accent : t.glassBorder}`,
                    background: active ? t.accentFaint : t.bg2,
                    color: active ? t.accent : t.text1,
                    fontFamily: t.fontMono, fontSize: 11, cursor: 'pointer',
                  }}>{b}</button>
              );
            })}
            <button
              type="button"
              onClick={() => setCustomMode(true)}
              style={{
                padding: '6px 10px', borderRadius: 999,
                border: `1px solid ${customMode ? t.accent : t.glassBorder}`,
                background: customMode ? t.accentFaint : t.bg2,
                color: customMode ? t.accent : t.text2,
                fontFamily: t.fontSans, fontSize: 11, cursor: 'pointer',
              }}>{tr('dash.bubble.base_branch_other')}</button>
          </div>
          {customMode && (
            <input
              value={customDraft}
              onChange={(e) => setCustomDraft(e.target.value)}
              placeholder={tr('dash.branch_name_placeholder')}
              spellCheck={false}
              autoCorrect="off"
              style={{
                marginTop: 6, width: '100%', boxSizing: 'border-box',
                background: t.bg2, border: `1px solid ${t.glassBorder}`,
                borderRadius: 8, padding: '8px 10px',
                fontFamily: t.fontMono, fontSize: 12, color: t.text0,
                outline: 'none',
              }}
            />
          )}
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 'auto' }}>
          <button
            type="button"
            onClick={() => { setDraft(''); setNaming(false); }}
            style={{
              flex: 1, height: 32, borderRadius: 999, border: `1px solid ${t.glassBorder}`,
              background: 'transparent', color: t.text1, fontFamily: t.fontSans, fontSize: 13,
              cursor: 'pointer',
            }}>{tr('common.cancel')}</button>
          <button
            type="button"
            onClick={submit}
            style={{
              flex: 1, height: 32, borderRadius: 999, border: `1px solid ${t.accent}`,
              background: t.accent, color: t.accentOn, fontFamily: t.fontSans, fontSize: 13, fontWeight: 500,
              cursor: 'pointer',
            }}>{tr('common.create')}</button>
        </div>
        <div style={{ fontSize: 11, color: t.text3 }}>{tr('dash.bubble.enter_hint')}</div>
      </div>
    );
  }

  return (
    <div
      onClick={() => setNaming(true)}
      onMouseEnter={() => setH(true)} onMouseLeave={() => setH(false)}
      style={{
        ...glassEffect(t, { hovered: h, intensity: 'subtle' }),
        border: `1px dashed ${h ? t.accentDim : t.glassBorder}`,
        background: h ? t.accentFaint : t.glassBg,
        borderRadius: 16, minHeight: isPhone ? 84 : 112,
        display: 'flex', flexDirection: 'column', alignItems: 'center',
        justifyContent: 'center', gap: 10, cursor: 'pointer',
        color: h ? t.accent : t.text2,
        transform: h ? 'translateY(-1px)' : 'translateY(0)',
        transition: 'background 200ms ease, border-color 200ms ease, transform 200ms ease',
      }}>
      <div style={{
        width: 44, height: 44, borderRadius: '50%',
        background: t.bg3, display: 'flex', alignItems: 'center', justifyContent: 'center',
        border: `1px solid ${t.glassBorder}`,
      }}>
        <IconAgent size={22} strokeWidth={1.8}/>
      </div>
      <div style={{ fontSize: 13, fontWeight: 500 }}>{tr('dash.new_bubble')}</div>
      <div style={{ fontSize: 11, color: t.text3 }} dangerouslySetInnerHTML={{ __html: tr('dash.new_bubble_hint') }}/>
    </div>
  );
}

function WorkspaceChip({
  workspace, workspaces, onChange,
}: {
  workspace: string;
  workspaces: string[];
  onChange: (ws: string) => void;
}) {
  const t = useTokens();
  const tr = useT();
  const [open, setOpen] = useState(false);
  const label = workspace
    ? workspace.split('/').filter(Boolean).slice(-2).join('/')
    : tr('wsp.chip.none');
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    document.addEventListener('click', close, { once: true });
    return () => document.removeEventListener('click', close);
  }, [open]);
  return (
    <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
        title={workspace || tr('wsp.chip.assign')}
        style={{
          display: 'flex', alignItems: 'center', gap: 6,
          background: t.bg3, border: `1px solid ${t.glassBorder}`,
          borderRadius: 999, padding: '4px 10px',
          fontFamily: t.fontMono, fontSize: 11, color: workspace ? t.text1 : t.text3,
          cursor: 'pointer', maxWidth: '100%', minWidth: 0,
        }}>
        <IconFolder size={10}/>
        <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {label}
        </span>
      </button>
      {open && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'absolute', bottom: '110%', left: 0, zIndex: 30,
            // El minWidth fijo desbordaba la card en el teléfono; el clamp
            // contra el viewport es el mismo patrón que ya usan los otros
            // popovers del Dashboard.
            minWidth: `min(240px, calc(${vw(100)} - 32px))`,
            maxWidth: `min(320px, calc(${vw(100)} - 32px))`, padding: 4,
            background: t.bg1, border: `1px solid ${t.glassBorder}`,
            borderRadius: 12, boxShadow: t.shadowLg,
            display: 'flex', flexDirection: 'column',
          }}>
          {workspaces.length === 0 ? (
            <div style={{ padding: 10, fontSize: 12, color: t.text3 }}>
              {tr('wsp.chip.empty_picker')}
            </div>
          ) : workspaces.map((ws) => (
            <button
              key={ws} type="button"
              onClick={() => { onChange(ws); setOpen(false); }}
              style={{
                ...menuItemStyle(t), fontFamily: t.fontMono, fontSize: 12,
                color: ws === workspace ? t.accent : t.text1,
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
              }}>
              <IconFolder size={11}/> {ws}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function BubbleMenu({
  anchorRef, onClose, onRename, onRemove, currentCategoryIds, onToggleCategory, bubbleId, groupId,
}: {
  bubbleId: string;
  groupId?: string;
  anchorRef: React.RefObject<HTMLDivElement | null>;
  onClose: () => void;
  onRename: (e: React.MouseEvent) => void;
  onRemove: (e: React.MouseEvent) => void;
  currentCategoryIds?: string[];
  onToggleCategory: (categoryId: string | undefined) => void;
}) {
  const t = useTokens();
  const tr = useT();
  const { categories } = useCategories();
  // Posición fija calculada desde el botón ancla. Portaleamos a <body> para
  // que el menú no quede atrapado bajo el card del agente vecino — cada card
  // es un motion.div con transform → su propio stacking context, así que un
  // z-index local no alcanzaba.
  const [rect] = useState<DOMRect | null>(() =>
    anchorRef.current?.getBoundingClientRect() ?? null);
  useEffect(() => {
    const onDocClick = () => onClose();
    document.addEventListener('click', onDocClick, { once: true });
    return () => document.removeEventListener('click', onDocClick);
  }, [onClose]);
  const menu = (
    <div
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'fixed', zIndex: 400,
        top: rect ? rect.bottom / cssZoom() + 4 : 0,
        right: rect ? Math.max(8, (window.innerWidth - rect.right) / cssZoom()) : 8,
        minWidth: 180, padding: 4,
        background: t.bg1, border: `1px solid ${t.glassBorder}`,
        borderRadius: 12, boxShadow: t.shadowLg,
        display: 'flex', flexDirection: 'column',
      }}
    >
      <button type="button" onClick={onRename} style={menuItemStyle(t)}>
        <IconAgent size={13}/> {tr('menu.rename')}
      </button>
      {/* Sección de categorías — solo si hay categorías configuradas. */}
      {categories.length > 0 && (
        <>
          <div style={{
            fontSize: 11, color: t.text3,
            fontWeight: 500,
            padding: '6px 10px 4px',
          }}>{tr('dash.category.label')}</div>
          {categories.map((c) => {
            const active = currentCategoryIds?.includes(c.id) ?? false;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => onToggleCategory(c.id)}
                style={{ ...menuItemStyle(t), color: active ? t.text0 : t.text1 }}>
                <span style={{
                  width: 10, height: 10, borderRadius: '50%',
                  background: c.color, flexShrink: 0,
                  boxShadow: active ? `0 0 0 2px ${t.bg1}, 0 0 0 3px ${c.color}` : 'none',
                }}/>
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.name}</span>
                {active && <IconCheck size={12}/>}
              </button>
            );
          })}
          {(currentCategoryIds?.length ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => onToggleCategory(undefined)}
              style={{ ...menuItemStyle(t), color: t.text3 }}>
              <IconX size={11}/> {tr('dash.category.none')}
            </button>
          )}
          <div style={{ height: 1, background: t.glassBorder, margin: '4px 6px' }}/>
        </>
      )}
      <GroupMenuSection groupId={groupId} onSelect={(id) => groupOps().assign(bubbleId, id)}/>
      <div style={{ height: 1, background: t.glassBorder, margin: '4px 6px' }}/>
      <button type="button" onClick={onRemove} style={{ ...menuItemStyle(t), color: t.err }}>
        <IconTrash size={12}/> {tr('menu.close_bubble')}
      </button>
    </div>
  );
  return createPortal(menu, document.body);
}

function menuItemStyle(t: ReturnType<typeof useTokens>): CSSProperties {
  return {
    display: 'flex', alignItems: 'center', gap: 8,
    padding: '8px 10px', borderRadius: 8, border: 0, background: 'transparent',
    color: t.text1, fontFamily: t.fontSans, fontSize: 13, cursor: 'pointer',
    textAlign: 'left',
  };
}

// ──────────────────── Vista Grid ───────────────────────────────────────────
// Cards de agentes. Si hay más de un workspace en uso, se agrupan por carpeta
// con un header por grupo; con una sola carpeta es un grid plano (un header
// sería ruido).
function GridView({
  bubbles, workspaces, onOpenAgent, onRename, onRemove,
  onChangeWorkspace, onToggleCategory, onCreateAgent,
  groupByOwner = false, ownerNames, readOnlyOwnerId = null,
}: {
  bubbles: Bubble[];
  workspaces: string[];
  onOpenAgent: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onRemove: (id: string) => void;
  onChangeWorkspace: (id: string, workspace: string) => void;
  onToggleCategory: (id: string, categoryId: string | undefined) => void;
  onCreateAgent: (title?: string, workspace?: string, baseBranch?: string) => void;
  groupByOwner?: boolean;
  ownerNames?: Record<string, string>;
  readOnlyOwnerId?: string | null;
}) {
  const t = useTokens();
  const tr = useT();
  const ordered = lastOpenedFirst(bubbles);
  const changeCounts = useBubbleChangeCountMap(bubbles);
  const { categories } = useCategories();
  const [agentOrder] = useAgentOrder();
  const [groupOrder, saveGroupOrder] = useGroupOrder();
  const isPhone = useIsPhone();
  // groupByWorkspace lee los grupos del store: suscribirse re-renderiza al cambiar.
  useBubbleGroups();
  const [groupMenu, setGroupMenu] = useState<{ group: BubbleGroup; anchor: HTMLElement } | null>(null);

  // Modo admin "todos": una sección por dueño. Modo normal: por proyecto, en el mismo orden
  // que el menú lateral (proyectos en el orden elegido, agentes por categoría y recientes arriba).
  const groups = !groupByOwner
    ? groupByWorkspace(bubbles, categories.map((c) => c.id), groupOrder, agentOrder).map((g) => ({
        key: g.key || '__none__',
        label: g.key === NO_WORKSPACE ? tr('dash.no_folder') : g.name,
        path: g.key,
        // En el teléfono, dentro de cada proyecto, arriba queda el último que abriste.
        items: isPhone ? lastOpenedFirst(g.agents) : g.agents,
        subgroups: g.subgroups,
        loose: isPhone ? lastOpenedFirst(g.loose) : g.loose,
      }))
    : (() => {
    const map = new Map<string, Bubble[]>();
    for (const b of ordered) {
      const key = groupByOwner
        ? (b.ownerId || '__none__')
        : (b.workspace || '__none__');
      const arr = map.get(key);
      if (arr) arr.push(b);
      else map.set(key, [b]);
    }
    return [...map.entries()].map(([key, items]) => ({
      key,
      label: groupByOwner
        ? (key === '__none__' ? tr('dash.no_owner') : (ownerNames?.[key] ?? key))
        : (key === '__none__' ? tr('dash.no_folder') : (key.split('/').filter(Boolean).pop() || key)),
      path: groupByOwner ? '' : (key === '__none__' ? '' : key),
      items,
      subgroups: [] as Subgroup[],
      loose: items,
    }));
  })();
  const grouped = groupByOwner || groups.length > 1 || groups.some((g) => g.subgroups.length > 0);
  const movable = groupByOwner ? [] : groups.map((g) => g.key).filter((k) => k !== '__none__');
  // Sube o baja un proyecto: fija el orden visible completo y permuta (igual que el menú).
  const moveGroup = (key: string, dir: -1 | 1) => {
    const keys = [...movable];
    const i = keys.indexOf(key);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= keys.length) return;
    [keys[i], keys[j]] = [keys[j]!, keys[i]!];
    // Con el buscador o el focus activos no se ven todos: los ocultos conservan su lugar relativo detrás.
    saveGroupOrder([...keys, ...groupOrder.filter((k) => !keys.includes(k))]);
  };

  const ownerLabelFor = (b: Bubble): string | undefined =>
    ownerNames && b.ownerId && b.ownerId !== readOnlyOwnerId ? ownerNames[b.ownerId] : undefined;

  // El `min(280px, 100%)` es lo que colapsa a una sola columna cuando el
  // contenedor es más angosto que una card: sin él, `minmax(280px, …)` fuerza
  // 280px de ancho y el grid desborda (el padre tiene overflowX hidden, así
  // que se cortaba sin aviso).
  const gridStyle: CSSProperties = {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(min(280px, 100%), 1fr))',
    gap: 16,
  };

  const renderCard = (b: Bubble, i: number) => (
    <motion.div
      key={b.id}
      layout
      // La celda se estira al alto de la fila; la tarjeta la llena.
      style={{ display: 'flex', minWidth: 0 }}
      initial={{ opacity: 0, scale: 0.92, y: 12 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.94, y: -8 }}
      transition={tween(Math.min(i * 0.03, 0.25))}
    >
      <AgentBubble
        bubble={b}
        workspaces={workspaces}
        onClick={() => onOpenAgent(b.id)}
        onRename={(title) => onRename(b.id, title)}
        onRemove={() => onRemove(b.id)}
        onChangeWorkspace={(ws) => onChangeWorkspace(b.id, ws)}
        onToggleCategory={(catId) => onToggleCategory(b.id, catId)}
        ownerLabel={ownerLabelFor(b)}
        readOnly={!!ownerLabelFor(b)}
        changes={changeCounts.get(b.id) ?? 0}
      />
    </motion.div>
  );

  const newCard = groupByOwner ? null : (
    <motion.div
      layout
      initial={{ opacity: 0, scale: 0.92 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={tween(0.1)}
    >
      <NewAgentCard onCreate={onCreateAgent} workspaces={workspaces}/>
    </motion.div>
  );

  if (!grouped) {
    return (
      <div style={gridStyle}>
        <AnimatePresence initial={false} mode="popLayout">
          {ordered.map(renderCard)}
        </AnimatePresence>
        {newCard}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      {groups.map((g) => (
        <div key={g.key}>
          <div style={{
            display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 10,
          }}>
            <IconLayers size={13} strokeWidth={2} style={{ flex: 'none', alignSelf: 'center' }}/>
            <span style={{
              fontFamily: t.fontSans, fontSize: 13, fontWeight: 500, color: t.text0, whiteSpace: 'nowrap',
            }}>{g.label}</span>
            {g.path && (
              <span style={{
                fontFamily: t.fontMono, fontSize: 11, color: t.text3, minWidth: 0,
                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              }}>
                {g.path}
              </span>
            )}
            <span style={{ fontFamily: t.fontMono, fontSize: 11, color: t.text3, whiteSpace: 'nowrap' }}>
              · {g.items.length}
            </span>
            {/* Mismo orden que el menú lateral: subir o bajar un proyecto lo cambia en los dos. */}
            {!groupByOwner && g.key !== '__none__' && (
              <span style={{ marginLeft: 'auto', display: 'flex', gap: 2, flex: 'none', alignSelf: 'center' }}>
                <button type="button" className="eco-iconbtn eco-iconbtn--xs" onClick={() => moveGroup(g.key, -1)}
                  disabled={movable.indexOf(g.key) <= 0}
                  title={tr('nav.group.move_up')} aria-label={tr('nav.group.move_up')}><IconChevU size={14}/></button>
                <button type="button" className="eco-iconbtn eco-iconbtn--xs" onClick={() => moveGroup(g.key, 1)}
                  disabled={movable.indexOf(g.key) === movable.length - 1}
                  title={tr('nav.group.move_down')} aria-label={tr('nav.group.move_down')}><IconChevD size={14}/></button>
              </span>
            )}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {g.subgroups.map((sg) => (
              <div key={sg.group.id} className="eco-groupsec eco-groupsec--grid">
                <div className="eco-hstack" style={{ gap: 7, paddingLeft: 4 }}>
                  <IconGroup size={14} strokeWidth={2.2} style={{ flex: 'none' }}/>
                  <span className="eco-truncate" style={{ fontSize: 13, fontWeight: 500 }}>{sg.group.name}</span>
                  <span className="eco-mono eco-muted" style={{ fontSize: 11 }}>{sg.agents.length}</span>
                  <button type="button" className="eco-iconbtn eco-iconbtn--xs" style={{ marginLeft: 'auto' }}
                    title={tr('group.options')} aria-label={tr('group.options')} aria-haspopup="menu"
                    onClick={(e) => setGroupMenu({ group: sg.group, anchor: e.currentTarget })}>
                    <IconMore size={14}/>
                  </button>
                </div>
                <div style={gridStyle}>
                  <AnimatePresence initial={false} mode="popLayout">
                    {sg.agents.map(renderCard)}
                  </AnimatePresence>
                </div>
              </div>
            ))}
            {g.loose.length > 0 && (
              <div style={gridStyle}>
                <AnimatePresence initial={false} mode="popLayout">
                  {g.loose.map(renderCard)}
                </AnimatePresence>
              </div>
            )}
          </div>
        </div>
      ))}
      <div style={gridStyle}>{newCard}</div>
      {groupMenu && getBubbleGroupById(groupMenu.group.id) && (
        <GroupOptionsMenu
          anchor={groupMenu.anchor}
          group={getBubbleGroupById(groupMenu.group.id)!}
          count={bubbles.filter((b) => b.groupId === groupMenu.group.id).length}
          onClose={() => setGroupMenu(null)}
        />
      )}
    </div>
  );
}

// Orden tipo pila: la última burbuja que el usuario abrió queda arriba
// (`lastOpenedAt`, lo setea `focusBubble`). Las que nunca se abrieron desde
// que existe el campo caen por `updatedAt`; empate → orden de entrada.
// Se probó "activas primero" y no servía: lo que importa es lo que estoy
// usando, no lo que tiene un dev server o archivos modificados.
function lastOpenedFirst(items: Bubble[]): Bubble[] {
  return items
    .map((b, i) => ({ b, i, at: b.lastOpenedAt ?? 0 }))
    .sort((x, y) => y.at - x.at || y.b.updatedAt - x.b.updatedAt || x.i - y.i)
    .map((x) => x.b);
}

// ──────────────────── Vista Kanban ─────────────────────────────────────────
// Un tablero por categoría (+ "Sin categoría"). Un agente con varias
// categorías aparece en cada una: son etiquetas, no estados. Dentro de cada
// columna, la última abierta arriba. Arrastrar una tarjeta a otro tablero le
// cambia la categoría de ESE tablero por la del destino (las demás quedan);
// soltarla en "Sin categoría" le quita todas. Arrastrar el encabezado de un
// tablero reordena las categorías ("Sin categoría" queda siempre al final).
const NONE_COL = '__none__';
function KanbanView({
  bubbles, onOpenAgent, onCreateAgent, onSetCategories, focusIds = [], workspaces,
  ownerNames, readOnlyOwnerId = null,
}: {
  bubbles: Bubble[];
  onOpenAgent: (id: string) => void;
  onCreateAgent: (title?: string, workspace?: string, baseBranch?: string) => void;
  onSetCategories: (id: string, categoryIds: string[]) => void;
  focusIds?: string[];
  workspaces: string[];
  ownerNames?: Record<string, string>;
  readOnlyOwnerId?: string | null;
}) {
  const t = useTokens();
  const tr = useT();
  const { open: openNameDialog, dialog: nameDialog } = useNameAgentDialog(onCreateAgent, workspaces);
  const ownerLabelFor = (b: Bubble): string | undefined =>
    ownerNames && b.ownerId && b.ownerId !== readOnlyOwnerId ? ownerNames[b.ownerId] : undefined;

  const { categories, move: moveCategory } = useCategories();
  type Drag = { kind: 'card'; id: string; from: string } | { kind: 'col'; id: string };
  const [drag, setDrag] = useState<Drag | null>(null);
  const [overCol, setOverCol] = useState<string | null>(null);
  // En la vista admin "todos" solo se mueven los agentes propios.
  const canDrag = (b: Bubble) => !readOnlyOwnerId || b.ownerId === readOnlyOwnerId;

  const moveTo = (bubbleId: string, from: string, to: string) => {
    if (from === to) return;
    const b = bubbles.find((x) => x.id === bubbleId);
    if (!b) return;
    const current = (b.categoryIds ?? []).filter((id) => known.has(id));
    const next = to === NONE_COL
      ? []
      : [...current.filter((id) => id !== from && id !== to), to];
    onSetCategories(bubbleId, next);
  };

  type ColumnDef = { id: string; label: string; color: string; items: Bubble[] };
  const known = new Set(categories.map((c) => c.id));
  const columns: ColumnDef[] = categories.map((c) => ({
    id: c.id,
    label: c.name,
    color: c.color,
    // Dentro del tablero, los agentes de un mismo grupo quedan juntos.
    items: sortByGroup(lastOpenedFirst(bubbles.filter((b) => (b.categoryIds ?? []).includes(c.id)))),
  }));
  // Sin categoría conocida (incluye categorías de otros usuarios en la vista
  // admin "todos", cuyos ids no resuelven acá).
  const loose = bubbles.filter((b) => !(b.categoryIds ?? []).some((id) => known.has(id)));
  const uncategorized: ColumnDef = {
    id: NONE_COL, label: tr('dash.col.uncategorized'), color: t.text2, items: sortByGroup(lastOpenedFirst(loose)),
  };
  columns.push(uncategorized);
  // Solo tableros con agentes; sin ninguno, queda el de "Sin categoría" vacío.
  // Mientras se arrastra una tarjeta se muestran todos, para poder soltarla en
  // uno vacío.
  // Con focus activo, solo los tableros de las categorías elegidas.
  const visibleCols = drag?.kind === 'card'
    ? columns
    : columns.filter((c) => c.items.length > 0 && (focusIds.length === 0 || focusIds.includes(c.id)));
  if (visibleCols.length === 0) visibleCols.push(uncategorized);

  return (
    // Mampostería: los tableros se apilan en tantas columnas como quepan, sin
    // scroll horizontal. Uno largo ocupa su columna y los cortos se acomodan.
    <div style={{ columnWidth: 300, columnGap: 16 }}>
      {nameDialog}
      {visibleCols.map((col) => {
        const items = col.items;
        const isTarget = drag?.kind === 'card'
          ? drag.from !== col.id
          : drag?.kind === 'col' && drag.id !== col.id;
        const isOver = isTarget && overCol === col.id;
        const colDraggable = col.id !== NONE_COL && !readOnlyOwnerId;
        return (
          <motion.div
            key={col.id}
            onDragOver={(e: React.DragEvent) => {
              if (!isTarget) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (overCol !== col.id) setOverCol(col.id);
            }}
            onDragLeave={(e: React.DragEvent) => {
              if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
              if (overCol === col.id) setOverCol(null);
            }}
            onDrop={(e: React.DragEvent) => {
              e.preventDefault();
              if (drag && isTarget) {
                if (drag.kind === 'card') moveTo(drag.id, drag.from, col.id);
                else moveCategory(drag.id, col.id === NONE_COL ? null : col.id);
              }
              setDrag(null); setOverCol(null);
            }}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={tween()}
            style={{
              breakInside: 'avoid', marginBottom: 16,
              background: isOver ? `color-mix(in oklch, ${col.color} 10%, ${t.card})` : t.card,
              border: `1px ${isTarget ? 'dashed' : 'solid'} ${isOver ? col.color : isTarget ? t.line2 : 'transparent'}`,
              opacity: drag?.kind === 'col' && drag.id === col.id ? 0.45 : 1,
              borderRadius: 22,
              padding: 14,
              // Vacío (solo visible al arrastrar) deja lugar donde soltar.
              minHeight: items.length === 0 ? 120 : undefined,
              transition: 'background 140ms, border-color 140ms',
              display: 'flex', flexDirection: 'column', gap: 10,
            }}>
            <div
              draggable={colDraggable}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', col.id);
                setDrag({ kind: 'col', id: col.id });
              }}
              onDragEnd={() => { setDrag(null); setOverCol(null); }}
              title={colDraggable ? tr('dash.kanban.reorder_hint') : undefined}
              style={{
                display: 'flex', alignItems: 'center', gap: 8,
                padding: '2px 4px',
                cursor: colDraggable ? 'grab' : undefined,
              }}>
              <span style={{
                width: 8, height: 8, borderRadius: '50%', background: col.color,
              }}/>
              <span style={{
                fontFamily: t.fontSans, fontSize: 13, color: t.text0, fontWeight: 500,
                flex: 1,
              }}>{col.label}</span>
              <span style={{
                fontFamily: t.fontMono, fontSize: 11.5, color: t.text3,
              }}>{items.length}</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <AnimatePresence initial={false} mode="popLayout">
                {items.map((b, i) => (
                  <motion.div
                    key={b.id}
                    layout
                    initial={{ opacity: 0, scale: 0.95, y: 8 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.95, y: -8 }}
                    transition={tween(Math.min(i * 0.02, 0.15))}
                                >
                    <div
                      draggable={canDrag(b)}
                      onDragStart={(e) => {
                        e.stopPropagation();
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', b.id);
                        setDrag({ kind: 'card', id: b.id, from: col.id });
                      }}
                      onDragEnd={() => { setDrag(null); setOverCol(null); }}
                      style={{
                        opacity: drag?.kind === 'card' && drag.id === b.id && drag.from === col.id ? 0.4 : 1,
                        cursor: canDrag(b) ? 'grab' : undefined,
                      }}
                    >
                      <KanbanCard bubble={b} onOpen={() => onOpenAgent(b.id)} ownerLabel={ownerLabelFor(b)}/>
                    </div>
                  </motion.div>
                ))}
              </AnimatePresence>
              {items.length === 0 && (
                <div style={{
                  padding: '16px 8px', textAlign: 'center',
                  fontSize: 12, color: t.text3, fontFamily: t.fontSans,
                }}>{tr(drag?.kind === 'card' && isTarget ? 'dash.kanban.drop_here' : 'dash.empty.cell')}</div>
              )}
            </div>
            {col.id === NONE_COL && (
              <button
                type="button"
                onClick={openNameDialog}
                style={{
                  marginTop: 'auto',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                  padding: '8px 10px', border: `1px dashed ${t.glassBorder}`,
                  borderRadius: 10, background: 'transparent', cursor: 'pointer',
                  color: t.text2, fontFamily: t.fontSans, fontSize: 12,
                }}>
                <IconAgent size={13} strokeWidth={2}/> {tr('dash.new_bubble')}
              </button>
            )}
          </motion.div>
        );
      })}
    </div>
  );
}

function KanbanCard({ bubble, onOpen, ownerLabel }: { bubble: Bubble; onOpen: () => void; ownerLabel?: string }) {
  const t = useTokens();
  const tr = useT();
  const state = (bubble.status as AgentState) || 'idle';
  const busy = useBubbleBusy(bubble.id);
  const sColor = busy ? t.ok : stateColor(state, t);
  // "Activo" = Claude procesando, dev server arriba, o página web abierta.
  // Un PTY abierto solo no cuenta (shell idle no es trabajo).
  const isActive = useBubbleActive(bubble) || busy;
  const { byId: groupById } = useBubbleGroups();
  const group = groupById(bubble.groupId);
  // Para bubbles ajenas (sin messages) caemos al preview sintetizado.
  return (
    <button
      type="button"
      onClick={onOpen}
      style={{
        width: '100%', textAlign: 'left',
        display: 'flex', flexDirection: 'column', gap: 6,
        padding: 12, borderRadius: 14,
        background: t.raised, color: t.text0, fontFamily: 'inherit',
        border: `1px solid ${isActive ? sColor : 'transparent'}`,
        cursor: 'pointer',
        transition: 'border-color 180ms',
      }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        <span style={{
          width: 30, height: 30, borderRadius: 9, flexShrink: 0,
          background: t.card,
          color: t.text0,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontFamily: t.fontSans, fontSize: 12, fontWeight: 500,
        }}>{bubbleLetter(bubble.title)}</span>
        <span style={{
          flex: 1, minWidth: 0,
          fontFamily: t.fontSans, fontSize: 13, color: t.text0, fontWeight: 500,
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        }}>{bubble.title}</span>
        {isActive && (
          <span style={{
            width: 7, height: 7, borderRadius: '50%', flexShrink: 0,
            background: sColor,
            animation: 'eco-shimmer 1.1s ease-in-out infinite',
          }}/>
        )}
      </div>
      {group && <div style={{ display: 'flex', minWidth: 0 }}><GroupChip group={group}/></div>}
      {ownerLabel && (
        <div style={{
          fontFamily: t.fontSans, fontSize: 11, color: t.accent, fontWeight: 500,
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        }} title={tr('dash.bubble.owner')}>{ownerLabel}</div>
      )}
      {bubble.workspace && (
        <div style={{
          fontFamily: t.fontMono, fontSize: 11, color: t.text3,
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        }}>{bubble.workspace.split('/').pop()}</div>
      )}
    </button>
  );
}

