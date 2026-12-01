import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { Bubble } from '@/lib/types';
import { useTheme, useTokens } from '@/design/theme';
import { useT } from '@/hooks/useI18n';
import { emit as ecoEmit } from '@/lib/eco-bus';
import { useBusyBubbleIds } from '@/hooks/usePtyBusyNotifier';
import { useCategories, getCategoryById } from '@/hooks/useCategories';
import { useBubbleGroups } from '@/hooks/useBubbleGroups';
import { useBubbleHasFilesMap } from '@/hooks/useGitChanges';
import { useIsPhone } from '@/hooks/useMediaQuery';
import { useDashboardFocus } from '@/hooks/useDashboardFocus';
import { cssZoom, vh } from '@/lib/ui-zoom';
import { belongsTo, computeLayout, fitScale, HUB_GROUP, layoutBox, MOON_ORBIT, MOON_R, MOON_ZOOM, projectBox, type AgentFlags, type GraphLayout } from './layout';
import { categoryStateColor, graphPalette, projectNodeColor, type GraphMode, type SatKind } from './palette';
import { buildAgentLook, SEL_HUB, selAgent, selProject, type AgentLook, type Selection } from './model';
import { AgentNodeView, GraphEdges, HubNode, OwnerNodeView, ProjectNodeView, type NodeCtx } from './GraphNodes';
import { GraphControls, GraphDetail, GraphHeader, GraphLegend, GraphTopRight, type Detail } from './GraphOverlay';
import { GraphParticles } from './GraphParticles';
import { GraphViewToggle } from './GraphViewMenu';
import { useBubbleDescription } from './useBubbleDescription';
import { useAgentSignals } from './useAgentSignals';
import { useGraphPrefs } from './useGraphPrefs';
import { useGraphDrag } from './useGraphDrag';
import { useGraphMotion, type Cam } from './useGraphMotion';
import './graph.css';

const SAT_TAB: Record<SatKind, 'terminal' | 'server' | 'browser' | 'git'> = {
  working: 'terminal', waiting: 'terminal', remote: 'terminal', changes: 'git', live: 'server', browser: 'browser',
};

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!mq) return;
    const fn = () => setReduced(mq.matches);
    mq.addEventListener('change', fn);
    return () => mq.removeEventListener('change', fn);
  }, []);
  return reduced;
}

// `mountKey` cambia cuando el lienzo se re-monta (pantalla completa va por portal a otro nodo).
function useContainerSize(ref: RefObject<HTMLDivElement | null>, mountKey: unknown) {
  const [size, setSize] = useState({ W: 920, H: 760 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const z = cssZoom();
      const W = Math.max(280, Math.round(r.width / z));
      const H = Math.max(280, Math.round(r.height / z));
      setSize((prev) => (prev.W === W && prev.H === H ? prev : { W, H }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, mountKey]);
  return size;
}

function scrollParentOf(el: HTMLElement): HTMLElement | null {
  for (let cur = el.parentElement; cur; cur = cur.parentElement) {
    const oy = getComputedStyle(cur).overflowY;
    if (oy === 'auto' || oy === 'scroll') return cur;
  }
  return null;
}

/** Alto que queda desde el borde superior del grafo hasta el fondo de su contenedor con scroll. */
function useAvailableHeight(ref: RefObject<HTMLDivElement | null>, enabled: boolean): number | null {
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    const parent = scrollParentOf(el);
    const measure = () => {
      const z = cssZoom();
      const r = el.getBoundingClientRect();
      const bottom = parent ? parent.getBoundingClientRect().bottom : window.innerHeight;
      const pad = parent ? parseFloat(getComputedStyle(parent).paddingBottom) || 0 : 0;
      const scroll = parent ? parent.scrollTop : 0;
      // El alto no depende del scroll actual: se mide como si el contenedor estuviera arriba del todo.
      const h = Math.floor((bottom - (r.top + scroll) - pad - 12) / z);
      setHeight((prev) => (prev === h ? prev : h));
    };
    measure();
    window.addEventListener('resize', measure);
    const ro = new ResizeObserver(measure);
    if (parent) ro.observe(parent);
    return () => { window.removeEventListener('resize', measure); ro.disconnect(); };
  }, [ref, enabled]);
  return height;
}

/** `base` null: escala calculada para el tamaño actual (al restaurar la vista, antes de medir el lienzo). */
type Focus = { key: string; base: number | null } | null;

// Última vista del grafo (proyecto abierto y 2D/3D): al volver al grafo se retoma ahí.
const VIEW_KEY = 'eco.graph.view';
type StoredView = { focus: string | null; globe: boolean; fromGlobe: boolean };

function readStoredView(): StoredView {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(VIEW_KEY) ?? 'null');
    if (!raw || typeof raw !== 'object') return { focus: null, globe: false, fromGlobe: false };
    const v = raw as Record<string, unknown>;
    return {
      focus: typeof v.focus === 'string' ? v.focus : null,
      globe: v.globe === true,
      fromGlobe: v.fromGlobe === true,
    };
  } catch { return { focus: null, globe: false, fromGlobe: false }; }
}

function writeStoredView(v: StoredView) {
  try { window.localStorage.setItem(VIEW_KEY, JSON.stringify(v)); } catch (err) { console.warn('[graph] no se pudo guardar la vista', err); }
}

export function GraphView({ bubbles, onOpenAgent, groupMode = 'workspace', ownerNames }: {
  bubbles: Bubble[];
  onOpenAgent: (id: string) => void;
  groupMode?: 'workspace' | 'owner';
  ownerNames?: Record<string, string>;
}) {
  const t = useTokens();
  const tr = useT();
  const mode: GraphMode = useTheme().effectiveMode === 'light' ? 'light' : 'dark';
  const p = graphPalette(mode);
  const phone = useIsPhone();
  const reduced = useReducedMotion();
  const { categories } = useCategories();
  // El layout lee los grupos del store: suscribirse lo recalcula cuando cambian.
  useBubbleGroups();
  const prefs = useGraphPrefs();
  const signals = useAgentSignals();
  const busyIds = useBusyBubbleIds();
  const hasFilesMap = useBubbleHasFilesMap(bubbles.map((b) => ({ id: b.id, workspace: b.workspace || '' })));

  const rootRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);
  const { W, H } = useContainerSize(rootRef, prefs.isFull);
  const availH = useAvailableHeight(rootRef, !prefs.isFull);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [storedView] = useState(readStoredView);
  const [selected, setSelected] = useState<Selection>(() => (storedView.focus ? selProject(storedView.focus) : SEL_HUB));
  const [focus, setFocus] = useState<Focus>(() => (storedView.focus ? { key: storedView.focus, base: null } : null));
  const motion = useGraphMotion(worldRef);

  const flagsOf = (b: Bubble): AgentFlags => {
    const s = b.status;
    const ptyBusy = busyIds.has(b.id);
    return {
      hasPty: !!b.ptyOpen, ptyBusy,
      hasServer: signals.hasServer(b.id), hasBrowser: signals.hasBrowser(b.id),
      hasRemote: signals.hasRemote(b.id), hasFiles: hasFilesMap.get(b.id) ?? false,
      isActive: ptyBusy || s === 'thinking' || s === 'executing' || s === 'running' || s === 'pending',
    };
  };

  const layout: GraphLayout = computeLayout({
    bubbles, groupMode, ownerNames, noFolderLabel: tr('dash.no_folder'), W, H,
    spreadNodes: prefs.spreadNodes, spreadWs: prefs.spreadWs,
    wsOffsets: prefs.wsOffsets, agentOffsets: prefs.agentOffsets, flagsOf,
    singleLevel: prefs.singleLevel,
  });
  const cx = W / 2, cy = H / 2;

  const looks = new Map<string, AgentLook>();
  for (const a of layout.agents) looks.set(a.bubble.id, buildAgentLook(a, mode, p, getCategoryById));

  // El encuadre general no sigue a los arrastres: solo cambia con el tamaño,
  // la cantidad de nodos o las separaciones, así la vista no salta al mover algo.
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const fitKey = `${W}x${H}|${bubbles.length}|${layout.projects.length}|${prefs.spreadNodes}|${prefs.spreadWs}|${groupMode}`;
  const overview: Cam = useMemo(() => {
    const box = layoutBox(layoutRef.current, cx, cy);
    const s = Math.max(0.1, Math.min(1, fitScale(box, W, H, 0.86)));
    return { cx: (box.x0 + box.x1) / 2, cy: (box.y0 + box.y1) / 2, s };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);

  // Un foco restaurado llega sin `base`: se encuadra con el zoom que había al montar. Dividir
  // por el zoom vigente lo cancelaba y los controles de zoom no movían nada.
  const mountScaleRef = useRef(prefs.viewScale);
  const projectCam = (key: string, base: number | null): Cam | null => {
    const box = projectBox(layout, key);
    if (!box) return null;
    const s = base ?? Math.max(0.3, Math.min(2.2, fitScale(box, W, H, 0.8))) / mountScaleRef.current;
    return { cx: (box.x0 + box.x1) / 2, cy: (box.y0 + box.y1) / 2, s };
  };
  const focusedProject = focus ? layout.projects.find((x) => x.key === focus.key) ?? null : null;
  const baseCam = (focus && focusedProject && projectCam(focus.key, focus.base)) || overview;
  // En 3D, doble clic en un agente acerca la cámara a él (sus lunas muestran el ícono).
  type AgentZoom = { id: string; cam: Cam; prevPan: { x: number; y: number }; stub: NonNullable<NodeCtx['agentZoomStub']> };
  const [agentZoom, setAgentZoom] = useState<AgentZoom | null>(null);
  const restCam = agentZoom?.cam ?? baseCam;

  // Vista 3D de todo el modelo (doble clic en eco). No aplica a la vista de equipo (usuarios).
  const [globe, setGlobe] = useState(() => storedView.globe && !storedView.focus);
  const canGlobe = !reduced && layout.owners.length === 0;
  motion.ctlRef.current = {
    W, H, pan, viewScale: prefs.viewScale,
    focus: focusedProject ? focusedProject.key : null,
    restCam, reducedMotion: reduced, overviewScale: overview.s,
    glowAnchor: focusedProject ? { x: focusedProject.x, y: focusedProject.y } : { x: cx, y: cy },
    groups: [HUB_GROUP, ...layout.projects.map((x) => x.key)],
    breath: { from: p.hubBreathFrom, to: p.hubBreathTo, nodeBorder: p.nodeBorder },
    onOrbitCommit: commitOrbit,
    globe: globe && canGlobe, hub: { x: cx, y: cy },
    project3d: prefs.project3d, agentZoom: agentZoom?.id ?? null,
    onGlobeCommit: commitGlobe, onGlobeFlat: onGlobeFlat, onHandbackReady: handbackReady,
  };
  useLayoutEffect(() => {
    motion.markDirty();
    // Las posiciones giradas ya están en el DOM: la animación suelta el giro que sostenía.
    if (orbitCommitRef.current) { orbitCommitRef.current = false; motion.orbitCommitted(); }
    if (globeCommitRef.current) { globeCommitRef.current = false; motion.globeCommitted(); }
  });

  // Si el proyecto enfocado desaparece (filtro, archivado), volvemos a la vista general.
  useEffect(() => {
    if (focus && !focusedProject) setFocus(null);
  }, [focus, focusedProject]);

  // Al salir de un proyecto, sus agentes quedan donde los dejó la órbita: el giro
  // alrededor del proyecto se suma a sus desplazamientos, como si se hubieran arrastrado.
  const orbitCommitRef = useRef(false);
  function commitOrbit(key: string, yaw: number) {
    const agents = layoutRef.current.agents.filter((a) => belongsTo(a.group, key));
    if (agents.length === 0) { motion.orbitCommitted(); return; }
    const c = Math.cos(yaw), sn = Math.sin(yaw);
    orbitCommitRef.current = true;
    // Los grupos del proyecto giraron con él: su lugar respecto del proyecto también se guarda.
    const nested = layoutRef.current.projects.filter((g) => g.key !== key && belongsTo(g.key, key));
    if (nested.length > 0) prefs.setWsOffsets((prev) => {
      const next = { ...prev };
      for (const g of nested) {
        const ox = g.x - g.parentX, oy = g.y - g.parentY;
        const cur = prev[g.key] ?? { dx: 0, dy: 0 };
        next[g.key] = { dx: cur.dx + (ox * c - oy * sn - ox), dy: cur.dy + (ox * sn + oy * c - oy) };
      }
      return next;
    });
    prefs.setAgentOffsets((prev) => {
      const next = { ...prev };
      for (const a of agents) {
        const ox = a.x - a.parentX, oy = a.y - a.parentY;
        const cur = prev[a.bubble.id] ?? { dx: 0, dy: 0 };
        next[a.bubble.id] = { dx: cur.dx + (ox * c - oy * sn - ox), dy: cur.dy + (ox * sn + oy * c - oy) };
      }
      return next;
    });
  }

  const globeCommitRef = useRef(false);
  const enterAfterGlobeRef = useRef<string | null>(null);
  /** El proyecto se alcanza directo desde 3D (sin bajar a plano). */
  const handoffRef = useRef(false);
  /** Se entró al proyecto desde la vista 3D de eco: al salir se vuelve a ella. */
  const fromGlobeRef = useRef(storedView.fromGlobe && storedView.focus !== null);
  useEffect(() => {
    writeStoredView({ focus: focus?.key ?? null, globe, fromGlobe: focus !== null && fromGlobeRef.current });
  }, [focus?.key, globe]);
  function toggleGlobe() {
    if (agentZoom) { exitAgentZoom(); return; }
    if (!canGlobe || focus) return;
    setGlobe((v) => !v);
  }
  // Al salir de la vista 3D todo queda donde lo dejó la órbita: los giros pasan a los
  // desplazamientos de proyectos (alrededor de eco) y agentes (alrededor de su proyecto).
  function commitGlobe(yawP: number, yawA: number) {
    const L = layoutRef.current;
    const rotDelta = (ox: number, oy: number, a: number) => {
      const c = Math.cos(a), sn = Math.sin(a);
      return { dx: ox * c - oy * sn - ox, dy: ox * sn + oy * c - oy };
    };
    const projectKeys = new Set(L.projects.map((pr) => pr.key));
    globeCommitRef.current = true;
    prefs.setWsOffsets((prev) => {
      const next = { ...prev };
      for (const pr of L.projects) {
        // Un grupo se guarda respecto de su proyecto, que ya giró: solo queda su giro alrededor de él.
        const d = pr.isGroup ? rotDelta(pr.x - pr.parentX, pr.y - pr.parentY, yawP) : rotDelta(pr.x - cx, pr.y - cy, yawP);
        const cur = prev[pr.key] ?? { dx: 0, dy: 0 };
        next[pr.key] = { dx: cur.dx + d.dx, dy: cur.dy + d.dy };
      }
      return next;
    });
    prefs.setAgentOffsets((prev) => {
      const next = { ...prev };
      for (const a of L.agents) {
        const d = rotDelta(a.x - a.parentX, a.y - a.parentY, projectKeys.has(a.group) ? yawA : yawP);
        const cur = prev[a.bubble.id] ?? { dx: 0, dy: 0 };
        next[a.bubble.id] = { dx: cur.dx + d.dx, dy: cur.dy + d.dy };
      }
      return next;
    });
  }
  function onGlobeFlat() {
    const key = enterAfterGlobeRef.current;
    const handoff = handoffRef.current;
    enterAfterGlobeRef.current = null;
    handoffRef.current = false;
    if (!key) return;
    if (handoff) { enterProject(key, true); setGlobe(false); } else enterProject(key);
    fromGlobeRef.current = handoff;
  }

  /** `fromGlobe`: se llega desde la vista 3D de eco; la cámara sigue inclinada todo el viaje. */
  function enterProject(key: string, fromGlobe = false) {
    const box = projectBox(layout, key);
    if (!box) return;
    const base = Math.max(0.3, Math.min(2.2, fitScale(box, W, H, 0.8))) / prefs.viewScale;
    const to = projectCam(key, base);
    if (!to) return;
    // `travel` lee la opacidad vigente con el foco anterior: el foco nuevo se fija después.
    // El proyecto se ve en 3D solo si se llega en modo exploración; desde la vista plana queda en 2D.
    if (prefs.project3d !== fromGlobe) prefs.setProject3d(fromGlobe);
    motion.ctlRef.current!.project3d = fromGlobe;
    motion.travel(key, to, !fromGlobe);
    if (fromGlobe) motion.startHandoff(key);
    motion.ctlRef.current!.focus = key;
    setPan({ x: 0, y: 0 });
    setFocus({ key, base });
    setSelected(selProject(key));
  }
  function exitProject() {
    if (agentZoom) { exitAgentZoom(); return; }
    if (!focus) return;
    // Si se llegó desde la vista 3D de eco, se vuelve a ella sin bajar a plano.
    if (fromGlobeRef.current && canGlobe) { motion.projectHandback(focus.key); return; }
    fromGlobeRef.current = false;
    motion.travel(null, overview);
    motion.ctlRef.current!.focus = null;
    setPan({ x: 0, y: 0 });
    setFocus(null);
  }
  function handbackReady() {
    if (!focus) return;
    const key = focus.key;
    fromGlobeRef.current = false;
    motion.travel(null, overview, false);
    motion.ctlRef.current!.focus = null;
    motion.startHandback(key);
    setPan({ x: 0, y: 0 });
    setFocus(null);
    setGlobe(true);
  }

  const toggleProject = (key: string) => {
    if (agentZoom) { exitAgentZoom(); return; }
    // Desde la vista 3D: primero vuelve a plano y después entra al proyecto.
    // Desde la vista 3D se entra directo al 3D del proyecto (sin bajar a plano).
    if (globe) {
      enterAfterGlobeRef.current = key;
      handoffRef.current = true;
      if (!motion.globeHandoff(key)) { handoffRef.current = false; setGlobe(false); }
      return;
    }
    if (focus?.key === key) exitProject(); else enterProject(key);
  };

  const drag = useGraphDrag({
    scaleRef: motion.scaleRef, pan, setPan,
    wsOffsets: prefs.wsOffsets, agentOffsets: prefs.agentOffsets,
    setWsOffsets: prefs.setWsOffsets, setAgentOffsets: prefs.setAgentOffsets,
  });
  useEffect(() => {
    if (!drag.dragging) prefs.persistOffsets(prefs.wsOffsets, prefs.agentOffsets);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag.dragging, prefs.wsOffsets, prefs.agentOffsets]);

  // El listener de la rueda se registra una vez: lee el modo por ref.
  const exploreRef = useRef(false);
  const viewPointersRef = useRef(new Map<number, { x: number; y: number }>());
  const viewMovedRef = useRef(false);

  // Doble toque: iOS no manda `dblclick` desde el dedo, así que se arma con dos toques seguidos
  // sobre el mismo nodo. Si el navegador igual manda el suyo, se descarta para no entrar y salir.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    let last: { t: number; x: number; y: number; node: Element | null } | null = null;
    let down: { x: number; y: number } | null = null;
    let sentAt = 0;
    const onDown = (e: PointerEvent) => { if (e.pointerType === 'touch') down = { x: e.clientX, y: e.clientY }; };
    const onUp = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' || !down) return;
      const still = Math.hypot(e.clientX - down.x, e.clientY - down.y) < 12;
      down = null;
      if (!still) { last = null; return; }
      const node = (e.target as Element | null)?.closest?.('button') ?? null;
      const now = performance.now();
      if (node && last && last.node === node && now - last.t < 380 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 40) {
        last = null;
        sentAt = now;
        node.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY }));
        return;
      }
      last = { t: now, x: e.clientX, y: e.clientY, node };
    };
    const onNativeDbl = (e: MouseEvent) => {
      if (e.isTrusted && performance.now() - sentAt < 700) { e.stopPropagation(); e.preventDefault(); }
    };
    el.addEventListener('pointerdown', onDown, true);
    el.addEventListener('pointerup', onUp, true);
    el.addEventListener('dblclick', onNativeDbl, true);
    return () => {
      el.removeEventListener('pointerdown', onDown, true);
      el.removeEventListener('pointerup', onUp, true);
      el.removeEventListener('dblclick', onNativeDbl, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefs.isFull]);
  // Rueda / pinch → zoom visual de toda la vista. No pasivo para frenar el scroll de la página.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      // En modo exploración, dos dedos en el trackpad: arriba/abajo inclina la perspectiva y
      // hacia los lados recorre el universo (arrastrar lo mueve en cualquier dirección). El
      // pellizco (llega con ctrlKey) sigue haciendo zoom. En 2D la rueda es zoom.
      if (exploreRef.current && !e.ctrlKey) {
        if (Math.abs(e.deltaY) >= Math.abs(e.deltaX)) motion.tiltBy(e.deltaY * 0.0035);
        else { const z = cssZoom(); setPan((p) => ({ ...p, x: p.x - e.deltaX / z })); }
        return;
      }
      prefs.setViewScale((z) => z * (1 - e.deltaY * 0.0015));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefs.isFull]);

  // Al entrar o salir de pantalla completa la vista se recentra sobre el nuevo tamaño.
  const firstFullRef = useRef(true);
  useEffect(() => {
    if (firstFullRef.current) { firstFullRef.current = false; return; }
    setPan({ x: 0, y: 0 });
  }, [prefs.isFull]);

  useEffect(() => {
    if (!prefs.isFull) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !focus && !globe) prefs.setIsFull(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefs.isFull, focus, globe]);

  useEffect(() => {
    if (!globe) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setGlobe(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [globe]);

  const is3dNow = !reduced && ((globe && canGlobe) || (focusedProject !== null && prefs.project3d));
  exploreRef.current = is3dNow;

  // Encuadra al agente donde se ve ahora (con órbita y perspectiva) y lo muestra de cerca.
  function zoomToAgent(id: string) {
    const a = layout.agents.find((x) => x.bubble.id === id);
    if (!a) return;
    const pos = motion.agentPos(id) ?? { x: a.x, y: a.y, k: 1, px: a.parentX, py: a.parentY };
    const reach = (MOON_ORBIT + MOON_R * MOON_ZOOM + 18) * 2 * pos.k;
    const s = Math.max(1, Math.min(4, (Math.min(W, H) * 0.42) / reach)) / prefs.viewScale;
    const to: Cam = { cx: pos.x, cy: pos.y, s };
    motion.travel(motion.ctlRef.current?.focus ?? null, to, false);
    setPan({ x: 0, y: 0 });
    setAgentZoom((prev) => ({ id, cam: to, prevPan: prev?.prevPan ?? pan, stub: pos }));
    setSelected(selAgent(id));
  }
  function exitAgentZoom() {
    if (!agentZoom) return;
    // Vuelve a la vista desde la que se entró (eco en 3D o el proyecto), con su encuadre.
    motion.travel(motion.ctlRef.current?.focus ?? null, baseCam, false);
    setPan(agentZoom.prevPan);
    setAgentZoom(null);
  }
  // Doble clic en un agente: en 2D lo abre. En modo exploración (3D) solo navega: se acerca
  // al agente y nunca lo abre; para eso está el botón de su tarjeta.
  function onAgentDoubleClick(id: string, kind?: SatKind) {
    if (is3dNow) { if (agentZoom?.id !== id) zoomToAgent(id); return; }
    openAgentTab(id, kind);
  }
  useEffect(() => {
    if (!agentZoom) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      exitAgentZoom();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
  // Si se sale del 3D (selector 2D, salir del proyecto, …) la vista de cerca deja de tener sentido.
  useEffect(() => { if (agentZoom && !is3dNow) setAgentZoom(null); }, [agentZoom, is3dNow]);

  function openAgentTab(id: string, kind?: SatKind) {
    onOpenAgent(id);
    if (!kind) return;
    // AgentDetail monta después de abrir: el cambio de tab espera un instante.
    window.setTimeout(() => ecoEmit('eco:switch_tab', { tab: SAT_TAB[kind], bubbleId: id }), 60);
  }

  const anyActive = layout.agents.some((a) => a.flags.isActive);
  const ctx: NodeCtx = {
    p, tr, selected, focus: focusedProject?.key ?? null, reduced, anyActive,
    totalAgents: bubbles.length, looks,
    select: setSelected, toggleProject, toggleGlobe, openAgent: onAgentDoubleClick,
    agentZoom: agentZoom?.id ?? null, exitAgentZoom, agentZoomStub: agentZoom?.stub ?? null,
    // En la vista 3D las posiciones las da la órbita: los nodos no se arrastran.
    // En modo exploración los nodos no se reacomodan: arrastrar desde uno mueve la vista igual que
    // desde el fondo (en el teléfono casi no queda fondo libre donde apoyar el dedo).
    startDrag: (kind, key, e) => {
      if (is3dNow) { e.stopPropagation(); startViewDrag(e, true); return; }
      viewMovedRef.current = false;
      drag.startDrag(kind, key, e);
    },
    swallowClick: () => {
      if (viewMovedRef.current) { viewMovedRef.current = false; return true; }
      return drag.swallowClick();
    },
  };

  // En modo exploración la tarjeta del agente seleccionado suma una descripción de qué trata.
  const describedId = is3dNow && selected.startsWith('a:') ? selected.slice(2) : null;
  const description = useBubbleDescription(describedId);
  const detail: Detail = {
    ...buildDetail({ selected, layout, looks, tr, p, bubbles: bubbles.length, openAgentTab }),
    ...(describedId ? { description: description.text, describing: description.loading } : {}),
  };

  // La leyenda solo se muestra en modo focus, y solo con las categorías elegidas.
  const { activeFocus } = useDashboardFocus();
  const focusKey = activeFocus.join(',');
  const legend = useMemo(() => {
    if (activeFocus.length === 0) return [];
    const want = new Set(activeFocus);
    const seen = new Map<string, { id: string; name: string; color: string }>();
    for (const a of layout.agents) {
      const look = looks.get(a.bubble.id);
      if (!look) continue;
      for (const c of look.categories) {
        if (want.has(c.id) && !seen.has(c.id)) seen.set(c.id, { id: c.id, name: c.name, color: categoryStateColor(mode, c.name, c.color) });
      }
    }
    const order = new Map(categories.map((c, i) => [c.id, i]));
    const items = [...seen.values()].sort((x, y) => (order.get(x.id) ?? 0) - (order.get(y.id) ?? 0));
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, categories, mode, focusKey]);

  const onRootPointerDown = (e: ReactPointerEvent) => {
    const target = e.target as Element;
    if (!(target === rootRef.current || target === worldRef.current || target.closest('.eco-gedges'))) return;
    // De cerca a un agente se navega igual que en el resto del modo exploración (se sale con el
    // cohete o Esc): arrastrar mueve e inclina la vista.
    startViewDrag(e, is3dNow);
  };
  // Navegación del fondo, como un mapa: un dedo (o arrastrar) mueve la vista en cualquier dirección;
  // dos dedos hacen zoom al pellizcar y, en 3D, inclinan la cámara al moverlos juntos hacia arriba o
  // abajo. Con mouse, Shift + arrastrar inclina.
  function startViewDrag(e: ReactPointerEvent, tiltable: boolean) {
    const pts = viewPointersRef.current;
    const first = pts.size === 0;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!first) return;
    viewMovedRef.current = false;
    const tiltDrag = tiltable && e.shiftKey;
    const sx = e.clientX, sy = e.clientY;
    const move = (ev: PointerEvent) => {
      const prev = pts.get(ev.pointerId);
      if (!prev) return;
      const z = cssZoom();
      const dx = (ev.clientX - prev.x) / z, dy = (ev.clientY - prev.y) / z;
      if (!viewMovedRef.current && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 6) viewMovedRef.current = true;
      if (pts.size >= 2) {
        viewMovedRef.current = true;
        const other = [...pts.entries()].find(([id]) => id !== ev.pointerId)?.[1];
        if (other) {
          const d0 = Math.hypot(prev.x - other.x, prev.y - other.y);
          const d1 = Math.hypot(ev.clientX - other.x, ev.clientY - other.y);
          if (d0 > 8) prefs.setViewScale((v) => v * (d1 / d0));
        }
        if (tiltable) motion.tiltBy(-dy * 0.0035);
      } else if (tiltDrag) {
        motion.tiltBy(-dy * 0.005);
      } else if (viewMovedRef.current) {
        setPan((p) => ({ x: p.x + dx, y: p.y + dy }));
      }
      pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    };
    // El tramo hacia el padre del agente visto de cerca se redibuja mientras cambia la inclinación
    // (y un momento después, hasta que el suavizado termina).
    const zid = agentZoom?.id ?? null;
    let raf = 0;
    let stopAt = Infinity;
    const follow = (now: number) => {
      const pos = zid ? motion.agentPos(zid) : null;
      if (pos) setAgentZoom((z) => (z && z.id === zid ? { ...z, stub: { ...pos } } : z));
      if (now < stopAt) raf = requestAnimationFrame(follow);
    };
    if (zid) raf = requestAnimationFrame(follow);
    const up = (ev: PointerEvent) => {
      pts.delete(ev.pointerId);
      if (pts.size > 0) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (zid) { stopAt = performance.now() + 400; cancelAnimationFrame(raf); raf = requestAnimationFrame(follow); }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  const hasOffsets = Object.keys(prefs.wsOffsets).length > 0 || Object.keys(prefs.agentOffsets).length > 0
    || prefs.spreadNodes !== 1 || prefs.spreadWs !== 1;
  const viewActions = (pan.x !== 0 || pan.y !== 0 || hasOffsets) ? (
    <>
      {(pan.x !== 0 || pan.y !== 0) && (
        <button type="button" className="eco-gbtn" onClick={() => setPan({ x: 0, y: 0 })}>{tr('graph.recenter')}</button>
      )}
      {hasOffsets && (
        <button type="button" className="eco-gbtn" onClick={() => {
          setPan({ x: 0, y: 0 });
          prefs.setWsOffsets(() => ({}));
          prefs.setAgentOffsets(() => ({}));
          // Volver a la distribución de fábrica incluye las separaciones.
          prefs.setSpreadNodes(() => 1);
          prefs.setSpreadWs(() => 1);
        }}>{tr('graph.reset_layout')}</button>
      )}
    </>
  ) : null;

  const particleColors = useMemo(
    () => [p.accent, p.projects[1]!, p.projects[2]!] as const,
    [p],
  );
  const full = prefs.isFull;
  const rootStyle: CSSProperties = {
    ['--g-bg' as string]: p.bg, ['--g-node' as string]: p.nodeBg, ['--g-border' as string]: p.nodeBorder,
    ['--g-card-border' as string]: p.cardBorder, ['--g-text' as string]: p.text, ['--g-strong' as string]: p.strongLabel, ['--g-label' as string]: p.label,
    ['--g-text-2' as string]: p.textSecondary, ['--g-muted' as string]: p.textMuted, ['--g-grid' as string]: p.gridDot,
    ['--g-accent' as string]: p.accent, ['--g-sans' as string]: t.fontSans, ['--g-mono' as string]: t.fontMono,
    // Solo la grilla se desplaza con el pan; el degradado y su máscara quedan fijos al marco.
    ['--g-grid-pos' as string]: `${pan.x * 0.2}px ${pan.y * 0.2}px`,
    cursor: drag.dragging ? 'grabbing' : 'grab',
    ...(full
      ? { position: 'fixed', inset: 0, zIndex: 9000, borderRadius: 0 }
      : { height: availH ?? `min(${vh(80)}, 1600px)`, minHeight: phone ? 380 : 460, borderRadius: 20 }),
  };

  const graph = (
    <div ref={rootRef} className={'eco-graph' + (agentZoom ? ' is-agent-zoom' : '')
      + (phone ? ' is-phone' : '') + (phone && !focus && !agentZoom ? ' is-overview' : '')} style={rootStyle} onPointerDown={onRootPointerDown}
      onKeyDown={(e) => { if (e.key === 'Escape' && focus) { e.stopPropagation(); exitProject(); } }}>
      {!reduced && (
        <div className="eco-gparticles-wrap">
          <GraphParticles W={W} H={H} colors={particleColors}/>
        </div>
      )}
      <div ref={worldRef} className="eco-gworld">
        <GraphEdges layout={layout} cx={cx} cy={cy} ctx={ctx}/>
        <HubNode cx={cx} cy={cy} ctx={ctx}/>
        {layout.owners.map((o) => <OwnerNodeView key={o.key} o={o} ctx={ctx}/>)}
        {layout.projects.map((pr, i) => <ProjectNodeView key={pr.key} pr={pr} idx={i} ctx={ctx}/>)}
        {layout.agents.map((a) => <AgentNodeView key={a.bubble.id} a={a} ctx={ctx}/>)}
      </div>
      <GraphHeader tr={tr} full={full} hierarchical={layout.hierarchical} actions={phone ? viewActions : null}
        globe={globe && canGlobe} globeAvailable={canGlobe} agentZoom={agentZoom !== null} phone={phone}
        focus={focusedProject ? { name: focusedProject.label, color: projectNodeColor(p, focusedProject), onBack: exitProject } : null}/>
      {!phone && (
        <GraphTopRight full={full} actions={viewActions}>
          {legend.length > 0 ? <GraphLegend tr={tr} items={legend}/> : null}
        </GraphTopRight>
      )}
      <GraphDetail tr={tr} full={full} detail={detail} phone={phone}/>
      <GraphControls tr={tr} full={full} phone={phone} hierarchical={layout.hierarchical}
        spreadNodes={prefs.spreadNodes} spreadWs={prefs.spreadWs} viewScale={prefs.viewScale}
        setSpreadNodes={prefs.setSpreadNodes} setSpreadWs={prefs.setSpreadWs} setViewScale={prefs.setViewScale}
        onToggleFull={() => prefs.setIsFull((v) => !v)}
        singleLevel={prefs.singleLevel}
        onSetSingleLevel={(v) => {
          // Cambiar la distribución la aplica limpia: sin las posiciones movidas a mano.
          prefs.setSingleLevel(v);
          prefs.setAgentOffsets(() => ({}));
          prefs.persistOffsets(prefs.wsOffsets, {});
        }}
        viewToggle={reduced ? null : (
          <GraphViewToggle tr={tr}
            is3d={focus ? prefs.project3d : globe && canGlobe}
            can3d={focus ? true : canGlobe}
            onSet3d={(v) => {
              if (agentZoom) exitAgentZoom();
              if (focus) prefs.setProject3d(v); else if (canGlobe) setGlobe(v);
            }}/>
        )}
/>
    </div>
  );
  // En pantalla completa va a <body> para escapar de los stacking contexts (si no, el dock queda encima).
  return full ? createPortal(graph, document.body) : graph;
}

type Tr = (key: string, vars?: Record<string, string | number>) => string;

function countParts(tr: Tr, agents: number, active: number, projects?: number): string {
  const parts: string[] = [];
  if (projects !== undefined) parts.push(tr(projects === 1 ? 'graph.count.projects_one' : 'graph.count.projects_many', { n: projects }));
  parts.push(tr(agents === 1 ? 'graph.ws.agents_one' : 'graph.ws.agents_many', { n: agents }));
  if (active > 0) parts.push(tr(active === 1 ? 'graph.count.active_one' : 'graph.count.active_many', { n: active }));
  return parts.join(' · ');
}

function buildDetail(o: {
  selected: Selection; layout: GraphLayout; looks: Map<string, AgentLook>; tr: Tr;
  p: ReturnType<typeof graphPalette>; bubbles: number;
  openAgentTab: (id: string, kind?: SatKind) => void;
}): Detail {
  const { selected, layout, tr, p } = o;
  const activeAll = layout.agents.filter((a) => a.flags.isActive).length;
  if (selected.startsWith('a:')) {
    const a = layout.agents.find((x) => selAgent(x.bubble.id) === selected);
    const look = a && o.looks.get(a.bubble.id);
    if (a && look) {
      const project = layout.projects.find((x) => x.key === a.group);
      const parts = [look.stateName ?? tr('graph.state.idle'), ...look.sats.map((s) => tr('graph.sat.' + s.kind))];
      return {
        kind: project ? tr('graph.kind.agent', { project: project.label }) : tr('graph.kind.agent_flat'),
        name: a.bubble.title, info: parts.join(' · '), color: look.color,
        glyph: { type: 'text', text: look.initials }, moons: look.sats.map((s) => s.fill),
        onOpen: () => o.openAgentTab(a.bubble.id),
        sats: look.sats, onSat: (kind) => o.openAgentTab(a.bubble.id, kind),
      };
    }
  }
  if (selected.startsWith('p:')) {
    const pr = layout.projects.find((x) => selProject(x.key) === selected);
    if (pr) {
      const color = projectNodeColor(p, pr);
      return {
        kind: tr(pr.isGroup ? 'graph.kind.group' : 'graph.kind.project'), name: pr.label,
        info: countParts(tr, pr.items.length, pr.activeCount), color,
        glyph: { type: pr.isGroup ? 'group' : 'project' }, moons: [color],
      };
    }
  }
  if (selected.startsWith('owner:')) {
    const ow = layout.owners.find((x) => x.key === selected);
    if (ow) {
      const active = layout.agents.filter((a) => a.flags.isActive && ow.items.includes(a.bubble)).length;
      return {
        kind: tr('graph.kind.owner'), name: ow.label, info: countParts(tr, ow.items.length, active), color: p.accent,
        glyph: { type: 'text', text: ow.label.charAt(0).toUpperCase() }, moons: [p.accent],
      };
    }
  }
  // Los grupos cuelgan de su proyecto: no cuentan como proyectos.
  const folders = layout.projects.filter((pr) => !pr.isGroup);
  return {
    kind: tr('graph.kind.hub'), name: 'eco', color: p.accent,
    // Los proyectos orbitan eco, cada uno con su color.
    glyph: { type: 'hub' },
    moons: layout.hierarchical && folders.length > 0 ? folders.map((pr) => projectNodeColor(p, pr)) : [p.accent],
    info: countParts(tr, o.bubbles, activeAll, layout.hierarchical ? folders.length : undefined),
  };
}
