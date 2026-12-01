import { useId, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import {
  AGENT_R, HUB_GROUP, HUB_R, MOON_ORBIT, MOON_R, OWNER_R, PROJECT_R, projectR, satelliteAngles,
  type AgentNode, type GraphLayout, type OwnerNode, type ProjectNode,
} from './layout';
import { agentBend, edgeEnds, hubCurve } from './geom';
import { GROUP_ICON_PATHS, IconRocket } from '@/design/icons';
import { ICON_LAYERS, GraphIcon, SAT_ICON } from './icons';
import type { GraphPalette, SatKind } from './palette';
import { projectNodeColor } from './palette';
import { SEL_HUB, selAgent, selProject, type AgentLook, type Selection } from './model';

type Tr = (key: string, vars?: Record<string, string | number>) => string;

export type NodeCtx = {
  p: GraphPalette;
  tr: Tr;
  selected: Selection;
  focus: string | null;
  reduced: boolean;
  anyActive: boolean;
  totalAgents: number;
  looks: Map<string, AgentLook>;
  select: (sel: Selection) => void;
  toggleProject: (key: string) => void;
  /** Doble clic en eco: todo el modelo en 3D (proyectos orbitando eco, agentes orbitando su proyecto). */
  toggleGlobe: () => void;
  /** Agente que la cámara mira de cerca (3D) y cómo volver de ahí. */
  agentZoom: string | null;
  exitAgentZoom: () => void;
  /** Tramo de la arista del agente visto de cerca hacia su proyecto (o eco), ya proyectado. */
  agentZoomStub: { x: number; y: number; px: number; py: number; k: number } | null;
  openAgent: (id: string, kind?: SatKind) => void;
  startDrag: (kind: 'ws' | 'agent', key: string, e: ReactPointerEvent) => void;
  /** true si el click viene de soltar un arrastre y hay que ignorarlo. */
  swallowClick: () => boolean;
};

const box = (x: number, y: number, r: number): CSSProperties => ({ left: x - r, top: y - r, width: r * 2, height: r * 2 });
const SIN45 = Math.SQRT1_2;

// Une tramos en un solo recorrido: el `M` de cada tramo siguiente pasa a `L`.
function joinPaths(parts: string[]): string {
  return parts.map((d, i) => (i === 0 ? d : d.replace(/^M/, 'L'))).join(' ');
}

/** Dato que sale de eco y viaja por los enlaces hasta el agente que está trabajando. */
const pulseDur = (length: number) => Math.max(1.4, Math.min(3.6, length / 220));
/** Partículas por agente activo, repartidas a lo largo del recorrido. */
const PULSE_OFFSETS = [0, 1 / 3, 2 / 3];

/** Largo del tramo que queda de la línea a eco cuando se está dentro del proyecto. */
const STUB_LEN = 150;

export function GraphEdges({ layout, cx, cy, ctx }: { layout: GraphLayout; cx: number; cy: number; ctx: NodeCtx }) {
  const { p } = ctx;
  const owners = new Map(layout.owners.map((o) => [o.key, o]));
  const uid = useId().replace(/:/g, '');
  // Recorrido eco → (usuario) → proyecto, para que el pulso de cada agente lo siga.
  const ownerPath = new Map(layout.owners.map((o) => [o.key, {
    d: hubCurve(cx, cy, HUB_R, o.x, o.y, OWNER_R), len: Math.hypot(o.x - cx, o.y - cy),
  }]));
  const projectPath = new Map(layout.projects.map((pr) => {
    const own = pr.ownerId !== undefined ? ownerPath.get('owner:' + pr.ownerId) : undefined;
    const d = hubCurve(pr.parentX, pr.parentY, pr.parentR, pr.x, pr.y, projectR(pr));
    const len = Math.hypot(pr.x - pr.parentX, pr.y - pr.parentY);
    return [pr.key, own ? { d: joinPaths([own.d, d]), len: own.len + len } : { d, len }];
  }));
  // Un grupo cuelga de su proyecto: su recorrido suma el del proyecto (los proyectos van antes en la lista).
  for (const pr of layout.projects) {
    const up = pr.isGroup ? projectPath.get(pr.parentKey) : undefined;
    const me = projectPath.get(pr.key);
    if (up && me) projectPath.set(pr.key, { d: joinPaths([up.d, me.d]), len: up.len + me.len });
  }
  return (
    <svg className="eco-gedges" aria-hidden="true">
      {layout.owners.map((o) => (
        <path key={'eo-' + o.key} data-g={HUB_GROUP} d={ownerPath.get(o.key)!.d} fill="none" stroke={p.edgeHub} strokeWidth={1.5}/>
      ))}
      {layout.projects.map((pr, i) => {
        // De un usuario o, si es un grupo, de su proyecto: no gira con el núcleo.
        const fromOwner = pr.isGroup || (pr.ownerId !== undefined && owners.has('owner:' + pr.ownerId));
        const R = projectR(pr);
        const d = hubCurve(pr.parentX, pr.parentY, pr.parentR, pr.x, pr.y, R);
        const color = pr.isGroup ? p.edgeGroup : fromOwner ? p.edgeProject : p.edgeHub;
        // Dentro del proyecto la línea a eco se apaga y queda solo un tramo corto, del mismo color, que sale del
        // proyecto y se difumina: indica que está conectado a eco sin cruzar la pantalla.
        const gid = `${uid}-ep-${i}`;
        const sid = `${uid}-es-${i}`;
        const faded = ctx.focus === pr.key;
        const dx = pr.parentX - pr.x, dy = pr.parentY - pr.y;
        const len = Math.hypot(dx, dy) || 1;
        const reach = Math.min(len, R + STUB_LEN);
        return (
          <g key={'ep-' + pr.key} data-g={pr.key}>
            <defs>
              <linearGradient id={gid} gradientUnits="userSpaceOnUse" x1={pr.x} y1={pr.y} x2={pr.parentX} y2={pr.parentY}>
                <stop offset="0.15" stopColor={color} className="eco-gfade-stop" style={{ stopOpacity: faded ? 0 : 1 }}/>
                <stop offset="0.85" stopColor={color} className="eco-gfade-stop" style={{ stopOpacity: faded ? 0 : 1 }}/>
              </linearGradient>
              <linearGradient id={sid} gradientUnits="userSpaceOnUse" x1={pr.x} y1={pr.y}
                x2={pr.x + (dx / len) * reach} y2={pr.y + (dy / len) * reach}>
                <stop offset={R / reach} stopColor={color} className="eco-gfade-stop" style={{ stopOpacity: faded ? 1 : 0 }}/>
                <stop offset="1" stopColor={color} stopOpacity={0}/>
              </linearGradient>
            </defs>
            <path d={d} fill="none" stroke={`url(#${gid})`} strokeWidth={1.5}
              {...(pr.isGroup ? { 'data-orbit-gedge': pr.key, 'data-parent': pr.parentKey, 'data-x': pr.x, 'data-y': pr.y, 'data-px': pr.parentX, 'data-py': pr.parentY }
                : fromOwner ? {} : { 'data-orbit-pedge': pr.key, 'data-x': pr.x, 'data-y': pr.y })}/>
            <path d={d} fill="none" stroke={`url(#${sid})`} strokeWidth={1.5}/>
          </g>
        );
      })}
      {layout.agents.map((a) => <AgentEdges key={'ea-' + a.bubble.id} a={a} ctx={ctx} flat={!layout.hierarchical}/>)}
      {ctx.agentZoomStub && <AgentZoomStub st={ctx.agentZoomStub} id={`${uid}-zs`}
        color={agentEdgeColor(layout.agents.find((a) => a.bubble.id === ctx.agentZoom), p, !layout.hierarchical)}/>}
      {!ctx.reduced && layout.agents.map((a, i) => {
        if (!a.flags.isActive) return null;
        const e = edgeEnds(a.parentX, a.parentY, a.parentR, a.x, a.y, AGENT_R);
        const via = projectPath.get(a.group);
        const dur = pulseDur((via?.len ?? 0) + e.d);
        // Partículas que viajan eco → proyecto → agente mientras trabaja. Las mueve el bucle de
        // animación sobre las aristas tal como se ven en ese cuadro, así sirven igual en 2D y en 3D.
        return (
          <g key={'pulse-' + a.bubble.id}>
            {PULSE_OFFSETS.map((off) => (
              <circle key={off} data-pulse3d={a.bubble.id} data-group={a.group}
                data-dur={dur} data-phase={(i * 0.37 + off * dur).toFixed(2)}
                r={2.6} fill={p.accent} opacity={0}/>
            ))}
          </g>
        );
      })}
    </svg>
  );
}

/** Datos para que el bucle de animación haga orbitar al agente alrededor de su proyecto. */
function orbitData(a: AgentNode) {
  return { 'data-aid': a.bubble.id, 'data-x': a.x, 'data-y': a.y, 'data-px': a.parentX, 'data-py': a.parentY, 'data-pr': a.parentR };
}

/** Línea que sale del agente visto de cerca hacia su proyecto y se difumina antes de llegar. */
function AgentZoomStub({ st, color, id }: { st: { x: number; y: number; px: number; py: number; k: number }; color: string; id: string }) {
  const dx = st.px - st.x, dy = st.py - st.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  const r0 = AGENT_R * st.k;
  const reach = Math.min(len, r0 + ZOOM_STUB_LEN * st.k);
  const x0 = st.x + ux * r0, y0 = st.y + uy * r0;
  const x1 = st.x + ux * reach, y1 = st.y + uy * reach;
  return (
    <g data-zkeep="" className="eco-gstub">
      <defs>
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1={x0} y1={y0} x2={x1} y2={y1}>
          <stop offset="0" stopColor={color}/>
          <stop offset="1" stopColor={color} stopOpacity={0}/>
        </linearGradient>
      </defs>
      <path d={`M${x0.toFixed(1)},${y0.toFixed(1)} L${x1.toFixed(1)},${y1.toFixed(1)}`} fill="none" stroke={`url(#${id})`} strokeWidth={1.25}/>
    </g>
  );
}

const ZOOM_STUB_LEN = 80;

/** El tramo conserva el color de la arista completa (naranja hacia eco, gris hacia un proyecto). */
function agentEdgeColor(a: AgentNode | undefined, p: NodeCtx['p'], flat: boolean): string {
  if (a?.flags.isActive) return p.accent;
  return flat ? p.edgeHub : p.edgeProject;
}

function AgentEdges({ a, ctx, flat }: { a: AgentNode; ctx: NodeCtx; flat: boolean }) {
  return (
    <g data-g={a.group}>
      <path d={hubCurve(a.parentX, a.parentY, a.parentR, a.x, a.y, AGENT_R, agentBend(a.parentR, PROJECT_R, 0))} fill="none"
        {...orbitData(a)} data-orbit-edge={a.group}
        stroke={agentEdgeColor(a, ctx.p, flat)}
        strokeOpacity={a.flags.isActive ? 0.85 : 1} strokeWidth={a.flags.isActive ? 1.5 : 1.25}/>
    </g>
  );
}

export function HubNode({ cx, cy, ctx }: { cx: number; cy: number; ctx: NodeCtx }) {
  return (
    <button type="button" data-g={HUB_GROUP} data-breath="hub" data-active={ctx.anyActive ? '1' : '0'}
      className={'eco-gnode eco-gnode--hub' + (ctx.selected === SEL_HUB ? ' is-sel' : '')}
      aria-label={ctx.tr('graph.aria.hub', { n: ctx.totalAgents })}
      onClick={() => ctx.select(SEL_HUB)}
      onDoubleClick={ctx.toggleGlobe}
      style={{ ...box(cx, cy, HUB_R), ['--c' as string]: ctx.p.accent }}>
      <span className="eco-ghub-glow" aria-hidden="true"/>
      <span className="eco-ghub-word">eco</span>
    </button>
  );
}

export function OwnerNodeView({ o, ctx }: { o: OwnerNode; ctx: NodeCtx }) {
  const sel = ctx.selected === o.key;
  return (
    <>
      <button type="button" data-g={HUB_GROUP}
        className={'eco-gnode' + (sel ? ' is-sel' : '')}
        aria-label={ctx.tr('graph.aria.owner', { name: o.label, n: o.items.length })}
        onPointerDown={(e) => ctx.startDrag('ws', o.key, e)}
        onClick={() => { if (!ctx.swallowClick()) ctx.select(o.key); }}
        style={{ ...box(o.x, o.y, OWNER_R), ['--c' as string]: ctx.p.accent }}>
        <span className="eco-ginit" style={{ color: ctx.p.accent }}>{o.label.charAt(0).toUpperCase()}</span>
      </button>
      <div data-g={HUB_GROUP} className="eco-glabel eco-glabel--strong" style={{ left: o.x - 100, top: o.y + OWNER_R + 10 }}>
        {o.label}
      </div>
    </>
  );
}

export function ProjectNodeView({ pr, idx, ctx }: { pr: ProjectNode; idx: number; ctx: NodeCtx }) {
  const color = projectNodeColor(ctx.p, pr);
  const sel = ctx.selected === selProject(pr.key);
  const inside = ctx.focus === pr.key;
  const n = pr.items.length;
  const exitLabel = ctx.tr('graph.project.exit');
  const R = projectR(pr);
  return (
    <div className="eco-gorbit-p" data-key={pr.key} data-x={pr.x} data-y={pr.y} style={{ transformOrigin: `${pr.x}px ${pr.y}px` }}>
      <button type="button" data-g={pr.key} data-breath="proj" data-key={pr.key} data-active={pr.active ? '1' : '0'}
        data-idx={idx} data-color={color}
        className={'eco-gnode' + (sel ? ' is-sel' : '')}
        aria-label={ctx.tr(n === 1 ? 'graph.aria.project_one' : 'graph.aria.project_many', { name: pr.label, n })}
        onPointerDown={(e) => ctx.startDrag('ws', pr.key, e)}
        onClick={() => { if (!ctx.swallowClick()) ctx.select(selProject(pr.key)); }}
        onDoubleClick={() => ctx.toggleProject(pr.key)}
        style={{ ...box(pr.x, pr.y, R), ['--c' as string]: color, color }}>
        {/* Siempre montado: la respiración lo enciende y apaga gradualmente al entrar o salir. */}
        <span className="eco-ghub-glow" aria-hidden="true" style={{ opacity: 0 }}/>
        {pr.isGroup
          ? <span style={{ display: 'flex', color: ctx.p.group }}><GraphIcon size={26} stroke={1.6}>{GROUP_ICON_PATHS}</GraphIcon></span>
          : <GraphIcon size={30} stroke={1.6}>{ICON_LAYERS}</GraphIcon>}
      </button>
      {inside && (
        <button type="button" data-g={pr.key} className="eco-gexit"
          aria-label={exitLabel} title={exitLabel}
          onClick={() => ctx.toggleProject(pr.key)}
          style={{ left: pr.x + R * SIN45 - 16, top: pr.y - R * SIN45 - 16, ['--c' as string]: color }}>
          <IconRocket size={15}/>
        </button>
      )}
      <div data-g={pr.key} className="eco-glabel eco-glabel--strong" style={{ left: pr.x - 110, top: pr.y + R + 10 }}>
        {pr.label}
      </div>
      <div data-g={pr.key} className="eco-glabel eco-glabel--sub" style={{ left: pr.x - 110, top: pr.y + R + 32 }}>
        {pr.isGroup
          ? ctx.tr(n === 1 ? 'graph.group.agents_one' : 'graph.group.agents_many', { n })
          : ctx.tr(n === 1 ? 'graph.ws.agents_one' : 'graph.ws.agents_many', { n })}
      </div>
    </div>
  );
}

export function AgentNodeView({ a, ctx }: { a: AgentNode; ctx: NodeCtx }) {
  // Visto de cerca (3D), solo este agente queda a la vista: el resto se apaga.
  const keep = ctx.agentZoom === a.bubble.id ? { 'data-zkeep': '' } : {};
  const look = ctx.looks.get(a.bubble.id);
  if (!look) return null;
  const id = a.bubble.id;
  const sel = ctx.selected === selAgent(id);
  const title = a.bubble.title;
  const stateLabel = look.stateName ?? ctx.tr('graph.state.idle');
  // Un clic selecciona (muestra el detalle); doble clic entra, y en un satélite directo a su tab.
  const select = () => { if (!ctx.swallowClick()) ctx.select(selAgent(id)); };
  const open = (kind?: SatKind) => () => ctx.openAgent(id, kind);
  const angles = satelliteAngles(a, look.sats.length, ctx.reduced);
  return (
    <div className="eco-gorbit" {...orbitData(a)} data-orbit={a.group} style={{ transformOrigin: `${a.x}px ${a.y}px` }}>
      {/* Anillo de las lunas en dos mitades: la de atrás va antes del nodo (queda tapada por la
          burbuja) y la de adelante después (pasa por delante), como el anillo de un planeta. */}
      {look.sats.length > 0 && (
        <span data-g={a.group} {...keep} data-moonring="" aria-hidden="true" className="eco-gmoonring is-back" style={box(a.x, a.y, MOON_ORBIT)}/>
      )}
      <button type="button" data-g={a.group} {...keep}
        className={'eco-gnode' + (sel ? ' is-sel' : '')}
        aria-label={ctx.tr('graph.aria.agent', { name: title, state: stateLabel })}
        onPointerDown={(e) => ctx.startDrag('agent', id, e)}
        onClick={select}
        onDoubleClick={open()}
        style={{ ...box(a.x, a.y, AGENT_R), ['--c' as string]: look.color }}>
        <span className="eco-ginit" style={{ color: look.color, fontSize: look.initials.length > 1 ? 20 : 22 }}>
          {look.initials}
        </span>
      </button>
      {look.sats.length > 0 && (
        <span data-g={a.group} {...keep} data-moonring="" aria-hidden="true" className="eco-gmoonring is-front" style={box(a.x, a.y, MOON_ORBIT)}/>
      )}
      {ctx.agentZoom === id && (
        <button type="button" data-g={a.group} {...keep} className="eco-gexit"
          aria-label={ctx.tr('graph.agent.exit_zoom')} title={ctx.tr('graph.agent.exit_zoom')}
          onClick={ctx.exitAgentZoom}
          style={{ left: a.x - AGENT_R * SIN45 - 16, top: a.y - AGENT_R * SIN45 - 16, ['--c' as string]: look.color }}>
          <IconRocket size={15}/>
        </button>
      )}
      <span data-g={a.group} {...keep} aria-hidden="true" className={'eco-gpip' + (look.blink ? ' is-blink' : '')}
        style={{ left: a.x + AGENT_R * SIN45 - 5, top: a.y - AGENT_R * SIN45 - 5, background: look.color }}/>
      <div data-g={a.group} {...keep} className="eco-glabel" style={{ left: a.x - 90, top: a.y + AGENT_R + 8, width: 180 }}>
        {title}
      </div>
      {look.sats.map((s, i) => {
        const th = angles[i]!;
        const sx = a.x + Math.cos(th) * MOON_ORBIT, sy = a.y + Math.sin(th) * MOON_ORBIT;
        const label = ctx.tr('graph.sat.' + s.kind);
        return (
          <span key={s.kind} style={{ display: 'contents' }}>
            <button type="button" data-g={a.group} {...keep}
              data-moon={i} data-mid={id} data-ax={a.x} data-ay={a.y} data-th={th}
              className={'eco-gnode eco-gsat eco-gmoon' + (s.ring ? ' has-ring' : '')}
              aria-label={ctx.tr('graph.aria.sat', { label, name: title })}
              title={label}
              onPointerDown={(e) => ctx.startDrag('agent', id, e)}
              onClick={select}
              onDoubleClick={open(s.kind)}
              style={{ ...box(sx, sy, MOON_R), ['--c' as string]: s.fill }}>
              {/* Solo se ve cuando la cámara se acerca al agente en 3D (--mz lo sube el bucle). */}
              <span className="eco-gmoon-icon"><GraphIcon size={6.5} stroke={2.8}>{SAT_ICON[s.kind]}</GraphIcon></span>
            </button>
          </span>
        );
      })}
    </div>
  );
}
