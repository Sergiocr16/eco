import { useEffect, useRef, type RefObject } from 'react';
import { mixHex } from './palette';
import { AGENT_R, belongsTo, groupParentKey, GROUP_R, HUB_GROUP, HUB_R, MOON_ORBIT, MOON_ZOOM, PROJECT_R } from './layout';
import { agentBend, hubCurve } from './geom';

// Un solo requestAnimationFrame para todo el grafo: cámara (pan + zoom +
// entrar/salir de un proyecto), fundidos por grupo y respiración de nodos.
// Escribe estilos directo en el DOM para no re-renderizar React por frame.

export type Cam = { cx: number; cy: number; s: number };

export type MotionControl = {
  W: number; H: number;
  pan: { x: number; y: number };
  viewScale: number;
  /** Proyecto en el que está la cámara (null = vista general). */
  focus: string | null;
  /** Cámara de reposo para el estado actual (general o proyecto). */
  restCam: Cam;
  /** Orden del fundido en cascada al salir: núcleo primero, luego proyectos. */
  groups: string[];
  reducedMotion: boolean;
  /** Escala de cámara de la vista general: referencia para el zoom de las partículas. */
  overviewScale: number;
  /** Punto del mundo que sigue el brillo del fondo: eco, o el proyecto enfocado. */
  glowAnchor: { x: number; y: number };
  breath: { from: string; to: string; nodeBorder: string };
  /** Al salir de un proyecto: fija el giro de la órbita como nueva posición de sus agentes. */
  onOrbitCommit?: (key: string, yaw: number) => void;
  /** Vista 3D de todo el modelo (doble clic en eco). */
  globe: boolean;
  /** Dentro de un proyecto: cámara inclinada (3D) o desde arriba (2D). */
  project3d: boolean;
  /** Agente que la cámara mira de cerca (3D): las órbitas se pausan y sus lunas muestran el ícono. */
  agentZoom: string | null;
  /** Centro de eco en el mundo: el sol de la vista 3D. */
  hub: { x: number; y: number };
  /** Al salir de la vista 3D: fija los giros como nuevas posiciones (proyectos y agentes). */
  onGlobeCommit?: (yawP: number, yawA: number) => void;
  /** La vista 3D terminó de volver a plano (con las posiciones ya aplicadas). */
  onGlobeFlat?: () => void;
  /** Salida de un proyecto hacia la vista 3D: el giro del proyecto ya quedó fijado. */
  onHandbackReady?: () => void;
};

type GlobeState = {
  state: 'off' | 'in' | 'on' | 'out' | 'handoff' | 'handback'; t0: number; from: number; e: number; p0: number; a0: number; yawP: number; yawA: number;
  /** Proyecto al que se pasa directo desde la vista 3D (sin bajar a plano). */
  handoffKey: string | null;
  handoffT0: number | null;
};

type Fade = { from: number; to: number; delay: number; dur: number };
type Anim = {
  t0: number | null; dir: 'in' | 'out'; from: Cam; to: Cam; camDelay: number; camDur: number; fades: Record<string, Fade>;
  /** Proyecto cuyo sistema de agentes orbita durante el viaje (al entrar o al salir). */
  sys: string | null;
  /** La órbita tiene su propio tiempo, más largo que la cámara, y frena al final. */
  orbitDur: number;
};

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const quart = (x: number) => (x < 0.5 ? 8 * x ** 4 : 1 - (-2 * x + 2) ** 4 / 2);
const smooth = (x: number) => x * x * (3 - 2 * x);
const easeOutCubic = (x: number) => 1 - (1 - x) ** 3;
/** Ángulo llevado a (−π, π]. */
const normAngle = (a: number) => {
  const t = a % (Math.PI * 2);
  return t > Math.PI ? t - Math.PI * 2 : t <= -Math.PI ? t + Math.PI * 2 : t;
};

function restOpacity(ctl: MotionControl, g: string): number {
  return ctl.focus === null || belongsTo(g, ctl.focus) ? 1 : 0;
}

function interpCam(a: Anim, el: number): { cam: Cam; done: boolean } {
  const cp = a.camDur <= 0 ? 1 : clamp01((el - a.camDelay) / a.camDur);
  const e = quart(cp);
  // Escala interpolada en espacio logarítmico: el acercamiento se siente parejo.
  const s = Math.exp(Math.log(a.from.s) + (Math.log(a.to.s) - Math.log(a.from.s)) * e);
  // La cámara va directo al destino: la sensación de órbita la da la perspectiva 3D.
  return {
    cam: { cx: a.from.cx + (a.to.cx - a.from.cx) * e, cy: a.from.cy + (a.to.cy - a.from.cy) * e, s },
    done: cp >= 1,
  };
}

export function useGraphMotion(worldRef: RefObject<HTMLDivElement | null>) {
  const ctlRef = useRef<MotionControl | null>(null);
  const camRef = useRef<Cam | null>(null);
  const animRef = useRef<Anim | null>(null);
  const opRef = useRef<Record<string, number>>({});
  const dirtyRef = useRef(true);
  /** Giro acumulado de la órbita dentro del proyecto (automático + arrastre del usuario). */
  const yawRef = useRef(0);
  /** Inclinación de la cámara 3D que elige el usuario arrastrando (rad). */
  const tiltTargetRef = useRef(CAM_TILT);
  const pendingRef = useRef<{ key: string; yaw: number } | null>(null);
  const globeRef = useRef<GlobeState>({ state: 'off', t0: 0, from: 0, e: 0, p0: 0, a0: 0, yawP: 0, yawA: 0, handoffKey: null, handoffT0: null });
  const globePendingRef = useRef<{ p: number; a: number } | null>(null);
  /** Salida de un proyecto hacia la vista 3D esperando que se fije el giro del proyecto. */
  const handbackPendingRef = useRef<{ key: string; yaw: number } | null>(null);
  /** Escala efectiva en pantalla, para convertir arrastres a coordenadas del grafo. */
  const scaleRef = useRef(1);

  useEffect(() => {
    let raf = 0;
    let last: number | null = null;
    let hubPhase = 0;
    let glow: { x: number; y: number } | null = null;
    /** Sistema que quedó armado en órbita 3D (el del proyecto en el que estás). */
    let restSys: string | null = null;
    // Mezcla 0→1 de la respiración profunda en el proyecto enfocado (sin saltos al entrar o salir).
    const deep = { key: null as string | null, blend: 0 };

    const frame = (t: number) => {
      raf = requestAnimationFrame(frame);
      const ctl = ctlRef.current;
      const world = worldRef.current;
      if (!ctl || !world) return;
      // La inclinación sigue al arrastre con un leve suavizado.
      viewTilt += (tiltTargetRef.current - viewTilt) * Math.min(1, (t - (lastFrameT ?? t)) / 90);
      lastFrameT = t;
      moonTilt = 0;
      spinMul = ctl.reducedMotion ? 0 : 1;
      // De cerca a un agente las órbitas se quedan quietas (si no, se escaparía del encuadre); las lunas siguen.
      orbitMul = ctl.agentZoom ? 0 : spinMul;
      if (ctl.agentZoom) zoomId = ctl.agentZoom;
      const dt = last === null ? 0 : Math.min(100, t - last);
      last = t;
      const zTarget = ctl.agentZoom ? 1 : 0;
      if (zoomBlend !== zTarget) {
        zoomBlend += (zTarget - zoomBlend) * Math.min(1, dt / 160);
        if (Math.abs(zTarget - zoomBlend) < 0.004) zoomBlend = zTarget;
        // Mientras dura el fundido el resto del grafo se re-pinta cada cuadro.
        dirtyRef.current = true;
      }

      const a = animRef.current;
      let cam = ctl.restCam;
      if (a) {
        if (a.t0 === null) a.t0 = t;
        const el = t - a.t0;
        const r = interpCam(a, el);
        cam = r.cam;
        let fadesDone = true;
        for (const [g, f] of Object.entries(a.fades)) {
          const q = f.dur <= 0 ? 1 : clamp01((el - f.delay) / f.dur);
          if (q < 1) fadesDone = false;
          opRef.current[g] = f.from + (f.to - f.from) * smooth(q);
        }
        dirtyRef.current = true;
        let orbitDone = true;
        if (a.sys && !ctl.reducedMotion) {
          const op = a.orbitDur <= 0 ? 1 : clamp01(el / a.orbitDur);
          orbitDone = op >= 1;
          // Entrar arma la órbita (0 → 1) y frena al final; salir la desarma (1 → 0).
          // Al entrar la órbita arranca y avanza (nunca retrocede); al salir conserva el giro que tenía.
          if (a.dir === 'in') {
            // En 2D la cámara no se inclina ni gira: el sistema queda plano.
            const tgt = ctl.project3d ? 1 : 0;
            const ramp = easeOutCubic(op);
            const e = ramp * tgt;
            // El arranque frena justo hasta la velocidad de reposo: el giro sigue sin pausa.
            yawRef.current = (CAM_YAW * Math.min(1, spinMul) * ramp + ORBIT_SPEED * spinMul * el) * tgt;
            projE = e;
            orbitSystem(world, a.sys, e, yawRef.current);
          } else {
            orbitSystem(world, a.sys, projE * (1 - smooth(op)), yawRef.current);
          }
          if (a.dir === 'out' && orbitDone) {
            // Los agentes se quedan donde los dejó la órbita: el giro pasa a ser su posición.
            const yaw = normAngle(yawRef.current);
            if (Math.abs(yaw) > 0.001 && ctl.onOrbitCommit) {
              pendingRef.current = { key: a.sys, yaw };
              ctl.onOrbitCommit(a.sys, yaw);
            } else {
              yawRef.current = 0;
            }
            restSys = null;
          }
        }
        if (r.done && fadesDone && orbitDone) animRef.current = null;
      }
      // En reposo dentro de un proyecto su sistema queda en órbita 3D; cualquier otro, plano.
      if (!animRef.current) {
        const rest = ctl.reducedMotion ? null : ctl.focus;
        // Hasta que React aplique las posiciones nuevas, el sistema se sostiene girado en plano.
        const pending = pendingRef.current;
        if (pending) orbitSystem(world, pending.key, 0, pending.yaw);
        const hbp = handbackPendingRef.current;
        if (hbp) orbitSystem(world, hbp.key, 1, hbp.yaw);
        // Durante los pasos entre vistas 3D la órbita del proyecto la maneja `stepGlobe`.
        const passing = globeRef.current.state === 'handoff' || globeRef.current.state === 'handback';
        if (restSys && restSys !== rest && !passing) { orbitSystem(world, restSys, 0, 0); yawRef.current = 0; }
        if (rest) {
          // Los agentes giran despacio alrededor del proyecto; se detienen bajo el mouse o al arrastrar.
          if (!handbackPendingRef.current && !passing) {
            // Pasar entre 2D y 3D dentro del proyecto inclina o endereza la cámara suavemente.
            projE += ((ctl.project3d ? 1 : 0) - projE) * Math.min(1, dt / 450);
            if (Math.abs(projE - (ctl.project3d ? 1 : 0)) < 0.001) projE = ctl.project3d ? 1 : 0;
            if (!world.querySelector('.eco-gorbit:hover')) yawRef.current += ORBIT_SPEED * orbitMul * projE * dt;
            orbitSystem(world, rest, projE, yawRef.current);
          }
        }
        restSys = rest;
      }
      stepGlobe(world, ctl, t, dt);
      moonPhase = (moonPhase + MOON_SPEED * spinMul * dt) % (Math.PI * 2);
      moonsAll(world, moonTilt, moonPhase);
      // Las partículas de datos corren siempre (2D y 3D) sobre las aristas del cuadro.
      if (!ctl.reducedMotion || pulsesLive) movePulses(world, !ctl.reducedMotion, ctl.focus, t);
      // De cerca, la cámara sigue al agente: al inclinar la vista cambia de lugar en pantalla.
      if (ctl.agentZoom && !animRef.current) {
        const zp = agentPos.get(ctl.agentZoom);
        if (zp) cam = { ...cam, cx: zp.x, cy: zp.y };
      }
      camRef.current = cam;
      const s = cam.s * ctl.viewScale;
      scaleRef.current = s;
      const tx = ctl.W / 2 - cam.cx * s + ctl.pan.x;
      const ty = ctl.H / 2 - cam.cy * s + ctl.pan.y;
      world.style.transform = `translate(${tx.toFixed(2)}px,${ty.toFixed(2)}px) scale(${s.toFixed(4)})`;
      glow = followGlow(world.parentElement, glow, tx + ctl.glowAnchor.x * s, ty + ctl.glowAnchor.y * s, dt);
      moveParticles(world.parentElement, ctl, glow, cam.s / (ctl.overviewScale || cam.s));

      if (dirtyRef.current) {
        dirtyRef.current = false;
        applyOpacities(world, ctl, animRef.current ? opRef.current : null);
      }

      const hub = world.querySelector<HTMLElement>('[data-breath="hub"]');
      const period = hub?.dataset.active === '1' ? 4500 : 7000;
      hubPhase = (hubPhase + dt / period) % 1;
      if (ctl.focus !== null && ctl.focus !== deep.key) { deep.key = ctl.focus; deep.blend = 0; }
      const target = ctl.focus !== null ? 1 : 0;
      deep.blend += (target - deep.blend) * Math.min(1, dt / DEEP_EASE_MS);
      if (target === 0 && deep.blend < 0.002) deep.key = null;
      breathe(world, ctl, hub, hubPhase, t, deep);
    };
    function stepGlobe(world: HTMLElement, ctl: MotionControl, t: number, dt: number) {
      const g = globeRef.current;
      if (g.state === 'handoff') {
        // Paso directo al 3D del proyecto: la cámara sigue inclinada mientras viaja; el proyecto
        // se desliza a su lugar y sus agentes cambian de órbita. Lo demás se desvanece (fundidos del viaje).
        if (g.handoffT0 === null) g.handoffT0 = t;
        const q = clamp01((t - g.handoffT0) / HANDOFF_MS);
        const key = g.handoffKey ?? '';
        // La órbita del proyecto ya gira durante el paso y sigue igual hasta que termina el viaje.
        if (q < 1 || animRef.current) yawRef.current += ORBIT_SPEED * spinMul * dt;
        projE = 1;
        if (q < 1) { orbitAll(world, ctl.hub, 1, 0, 0, { key, b: quart(q), yaw: yawRef.current, pe: 1 }); return; }
        if (g.e !== 0) { orbitAll(world, ctl.hub, 0, 0, 0); g.e = 0; }
        orbitSystem(world, key, 1, yawRef.current);
        restSys = key;
        if (!animRef.current) Object.assign(g, { state: 'off', handoffKey: null, handoffT0: null, yawP: 0, yawA: 0 });
        return;
      }
      if (g.state === 'handback') {
        // Vuelta del 3D del proyecto al 3D de eco: el paso de entrada al revés.
        if (g.handoffT0 === null) g.handoffT0 = t;
        const q = clamp01((t - g.handoffT0) / HANDOFF_MS);
        const key = g.handoffKey ?? '';
        // Todo sigue girando durante la vuelta: el proyecto a su ritmo y el sistema solar al suyo.
        yawRef.current += ORBIT_SPEED * spinMul * projE * dt;
        g.yawP += GLOBE_SPEED_P * spinMul * dt;
        g.yawA += GLOBE_SPEED_A * spinMul * dt;
        // Si el proyecto estaba en 2D, sus agentes salen de su lugar plano.
        orbitAll(world, ctl.hub, 1, g.yawP, g.yawA, { key, b: 1 - quart(q), yaw: yawRef.current, pe: projE });
        if (q >= 1) Object.assign(g, { state: 'on', e: 1, handoffKey: null, handoffT0: null });
        return;
      }
      const want = ctl.globe && !ctl.reducedMotion && ctl.focus === null && g.handoffKey === null;
      if (want && (g.state === 'off' || g.state === 'out')) Object.assign(g, { state: 'in', t0: t, from: g.e, p0: g.yawP, a0: g.yawA });
      if (!want && g.handoffKey === null && (g.state === 'in' || g.state === 'on')) Object.assign(g, { state: 'out', t0: t, from: g.e });
      if (g.state === 'in') {
        // Entrar: la cámara se inclina y las órbitas arrancan hacia adelante (nunca retroceden).
        const q = clamp01((t - g.t0) / GLOBE_IN_MS);
        const k = easeOutCubic(q);
        g.e = g.from + (1 - g.from) * k;
        // El arranque se suma al giro de reposo: al terminar ya va a esa velocidad, sin pausa.
        const el = t - g.t0;
        const kick = Math.min(1, spinMul);
        g.yawP = g.p0 + CAM_YAW * 0.5 * k * kick + GLOBE_SPEED_P * spinMul * el;
        g.yawA = g.a0 + CAM_YAW * k * kick + GLOBE_SPEED_A * spinMul * el;
        if (q >= 1) g.state = 'on';
      } else if (g.state === 'on') {
        g.e = 1;
        // Con un paso al proyecto pendiente, las órbitas se congelan hasta que empiece.
        if (g.handoffKey === null && !world.querySelector('.eco-gorbit:hover, .eco-gorbit-p:hover')) {
          g.yawP += GLOBE_SPEED_P * orbitMul * dt;
          g.yawA += GLOBE_SPEED_A * orbitMul * dt;
        }
      } else if (g.state === 'out') {
        // Salir: la cámara vuelve a mirar desde arriba; los giros se conservan.
        const q = clamp01((t - g.t0) / GLOBE_OUT_MS);
        g.e = g.from * (1 - smooth(q));
        if (q >= 1) {
          g.state = 'off';
          g.e = 0;
          const p = normAngle(g.yawP), a = normAngle(g.yawA);
          if ((Math.abs(p) > 0.001 || Math.abs(a) > 0.001) && ctl.onGlobeCommit) {
            globePendingRef.current = { p, a };
            ctl.onGlobeCommit(p, a);
          } else {
            g.yawP = 0; g.yawA = 0;
            orbitAll(world, ctl.hub, 0, 0, 0);
            ctl.onGlobeFlat?.();
          }
          return;
        }
      }
      if (g.state !== 'off') { orbitAll(world, ctl.hub, g.e, g.yawP, g.yawA); return; }
      // Hasta que React aplique las posiciones nuevas, el modelo se sostiene girado en plano.
      const pend = globePendingRef.current;
      if (pend) orbitAll(world, ctl.hub, 0, pend.p, pend.a);
    }

    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [worldRef]);

  function currentOpacity(ctl: MotionControl, g: string): number {
    return animRef.current ? (opRef.current[g] ?? restOpacity(ctl, g)) : restOpacity(ctl, g);
  }

  /** La cámara viaja a `to`; `next` es el proyecto destino (null = salir). */
  /** `orbit = false`: el sistema del proyecto no hace su propia entrada en órbita (la hace el paso desde 3D). */
  function travel(next: string | null, to: Cam, orbit = true) {
    const ctl = ctlRef.current;
    if (!ctl) return;
    const cam = camRef.current ?? ctl.restCam;
    const s = cam.s * ctl.viewScale;
    // El pan se pliega en la cámara: el viaje sale de lo que se ve ahora.
    const from: Cam = { cx: cam.cx - ctl.pan.x / s, cy: cam.cy - ctl.pan.y / s, s: cam.s };
    ctl.pan = { x: 0, y: 0 };
    const reduced = ctl.reducedMotion;
    const fades: Record<string, Fade> = {};
    let idx = 0;
    for (const g of ctl.groups) {
      const target = next === null || g === next ? 1 : 0;
      const f0 = currentOpacity(ctl, g);
      opRef.current[g] = f0;
      if (Math.abs(f0 - target) < 0.001) continue;
      if (reduced) fades[g] = { from: f0, to: target, delay: 0, dur: 150 };
      else if (target === 0) fades[g] = { from: f0, to: 0, delay: 0, dur: 360 };
      else fades[g] = { from: f0, to: 1, delay: (next ? 520 : 430) + idx++ * 110, dur: 480 };
    }
    // Si otro viaje quedó a medias, su sistema vuelve a su lugar antes de empezar este.
    const prev = animRef.current;
    const world = worldRef.current;
    if (prev?.sys && world && prev.sys !== next) orbitSystem(world, prev.sys, 0, 0);
    animRef.current = {
      t0: null, dir: next ? 'in' : 'out', from, to, fades, sys: orbit ? (next ?? ctl.focus) : null,
      orbitDur: reduced ? 0 : next ? ORBIT_IN_MS : ORBIT_OUT_MS,
      camDelay: 0,
      camDur: reduced ? 0 : next ? 1150 : 1050,
    };
  }

  return {
    ctlRef, scaleRef, travel,
    /** Llamar en un layout effect cuando las posiciones nuevas ya están en el DOM. */
    orbitCommitted: () => {
      const world = worldRef.current;
      const hbp = handbackPendingRef.current;
      if (hbp) {
        // El giro del proyecto ya es posición: se sostiene inclinado y arranca la vuelta al 3D de eco.
        handbackPendingRef.current = null;
        yawRef.current = 0;
        if (world) orbitSystem(world, hbp.key, 1, 0);
        ctlRef.current?.onHandbackReady?.();
        return;
      }
      const p = pendingRef.current;
      if (!p) return;
      pendingRef.current = null;
      yawRef.current = 0;
      if (world) orbitSystem(world, p.key, 0, 0);
    },
    /** Llamar en un layout effect cuando las posiciones de la vista 3D ya están en el DOM. */
    globeCommitted: () => {
      const g = globeRef.current;
      const world = worldRef.current;
      const ctl = ctlRef.current;
      if (!globePendingRef.current) return;
      globePendingRef.current = null;
      g.yawP = 0; g.yawA = 0;
      // Paso directo a un proyecto: el modelo sigue en 3D (ya con las posiciones giradas).
      if (world && ctl) orbitAll(world, ctl.hub, g.handoffKey ? g.e : 0, 0, 0);
      ctl?.onGlobeFlat?.();
    },
    /**
     * Desde la vista 3D, entrar a un proyecto sin bajar a plano. Fija los giros como
     * posiciones y, cuando están en el DOM, llama a `onGlobeFlat` para que se arranque
     * el viaje de cámara con `startHandoff`.
     */
    globeHandoff: (key: string): boolean => {
      const g = globeRef.current;
      const ctl = ctlRef.current;
      if (!ctl || (g.state !== 'on' && g.state !== 'in')) return false;
      Object.assign(g, { state: 'on', e: 1, handoffKey: key });
      const p = normAngle(g.yawP), a = normAngle(g.yawA);
      if ((Math.abs(p) > 0.001 || Math.abs(a) > 0.001) && ctl.onGlobeCommit) {
        globePendingRef.current = { p, a };
        ctl.onGlobeCommit(p, a);
      } else {
        g.yawP = 0; g.yawA = 0;
        ctl.onGlobeFlat?.();
      }
      return true;
    },
    /**
     * Salir de un proyecto hacia la vista 3D de eco (si se había entrado desde ahí).
     * Fija el giro del proyecto y llama a `onHandbackReady` para arrancar el viaje.
     */
    projectHandback: (key: string) => {
      const ctl = ctlRef.current;
      if (!ctl) return;
      const yaw = normAngle(yawRef.current);
      if (Math.abs(yaw) > 0.001 && ctl.onOrbitCommit) {
        handbackPendingRef.current = { key, yaw };
        ctl.onOrbitCommit(key, yaw);
      } else {
        yawRef.current = 0;
        ctl.onHandbackReady?.();
      }
    },
    /** Arranca la vuelta del 3D del proyecto al 3D de eco (junto con `travel(null, overview, false)`). */
    startHandback: (key: string) => {
      Object.assign(globeRef.current, { state: 'handback', e: 1, handoffKey: key, handoffT0: null, yawP: 0, yawA: 0 });
      yawRef.current = 0;
    },
    /** Arranca el paso de la vista 3D al proyecto (junto con `travel(key, to, false)`). */
    startHandoff: (key: string) => {
      const g = globeRef.current;
      Object.assign(g, { state: 'handoff', handoffKey: key, handoffT0: null });
      yawRef.current = 0;
    },
    /** Arrastre en las vistas 3D: cambia la inclinación de la cámara (no el giro). */
    tiltBy: (rad: number) => {
      tiltTargetRef.current = Math.max(TILT_MIN, Math.min(TILT_MAX, tiltTargetRef.current + rad));
    },
    /** Llamar tras cada render: los nodos nuevos toman la opacidad vigente. */
    markDirty: () => { dirtyRef.current = true; },
    /** Dónde se ve un agente ahora (con la órbita y la perspectiva aplicadas), en coordenadas del mundo. */
    agentPos: (id: string) => agentPos.get(id) ?? null,
  };
}

// Cámara 3D al entrar a un proyecto. En la vista general la cámara mira desde arriba;
// adentro se inclina sobre el plano del sistema, como mirar la Tierra con sus planetas
// alrededor: lo que está debajo del proyecto queda adelante (más grande) y lo de arriba
// queda atrás (más chico y detrás del proyecto). Los agentes no cambian de lugar en el
// plano; cambia la perspectiva. `e` va de 0 (desde arriba) a 1 (inclinada).
const CAM_TILT = (62 * Math.PI) / 180;
/** Rango de inclinación que el usuario puede elegir arrastrando. */
const TILT_MIN = (18 * Math.PI) / 180;
const TILT_MAX = (80 * Math.PI) / 180;
// Inclinación vigente: la escribe el bucle de animación (único lector) al inicio de cada cuadro.
let viewTilt = CAM_TILT;
// Multiplicador de velocidad de giro y cuánto está inclinada la órbita del proyecto (0 = 2D, 1 = 3D).
let spinMul = 1;
let orbitMul = 1;
// Agente visto de cerca y cuánto (0..1, suavizado): agranda sus lunas y muestra los íconos.
let zoomId: string | null = null;
let zoomBlend = 0;
/** Posición en el mundo (ya proyectada) de cada agente en el último cuadro, para encuadrarlo. */
const agentPos = new Map<string, { x: number; y: number; k: number; px: number; py: number }>();
let projE = 1;
let lastFrameT: number | null = null;
/** Diferencia de tamaño por profundidad: adelante hasta 1 + DEPTH, atrás hasta 1 − DEPTH. */
const CAM_DEPTH = 0.42;
/** Cuánto avanza la órbita durante la entrada; después sigue girando desde ahí. */
const CAM_YAW = (40 * Math.PI) / 180;
/** Inclinación de la grilla del fondo cuando la cámara está inclinada. */
const GRID_TILT_DEG = 58;
const ORBIT_IN_MS = 2400;
/** Una vuelta completa de la órbita en reposo. */
const ORBIT_PERIOD_MS = 45000;
const ORBIT_SPEED = (Math.PI * 2) / ORBIT_PERIOD_MS;
const ORBIT_OUT_MS = 1500;

function orbitSystem(world: HTMLElement, key: string, e: number, baseYaw: number) {
  const sel = CSS.escape(key);
  moonTilt = Math.max(moonTilt, e);
  const tilt = viewTilt * Math.max(0, e);
  const yaw = baseYaw;
  const flat = e <= 0 && yaw === 0;
  const ct = Math.cos(tilt), st = Math.sin(tilt);
  const place = (el: HTMLElement | SVGElement) => {
    const x = Number(el.dataset.x), y = Number(el.dataset.y), px = Number(el.dataset.px), py = Number(el.dataset.py);
    const ox = x - px, oy = y - py;
    const r = Math.hypot(ox, oy);
    const ang = Math.atan2(oy, ox) + yaw;
    const z = Math.sin(ang) * st; // -1 atrás … 1 adelante
    return { x, y, px, py, nx: px + Math.cos(ang) * r, ny: py + Math.sin(ang) * r * ct, k: 1 + CAM_DEPTH * z, z };
  };
  const fadeOf = (z: number) => (1 - 0.5 * (1 - z) / 2).toFixed(3);
  // Los grupos del proyecto y sus agentes giran con él como un cuerpo rígido, alrededor del proyecto.
  const root = world.querySelector<HTMLElement>(`div.eco-gorbit-p[data-key="${sel}"]`);
  const cx = Number(root?.dataset.x), cy = Number(root?.dataset.y);
  const about = (X: number, Y: number) => {
    const ox = X - cx, oy = Y - cy;
    const r = Math.hypot(ox, oy);
    if (!root || r < 0.5) return { nx: X, ny: Y, k: 1, z: 0 };
    const ang = Math.atan2(oy, ox) + yaw;
    const z = Math.sin(ang) * st;
    return { nx: cx + Math.cos(ang) * r, ny: cy + Math.sin(ang) * r * ct, k: 1 + CAM_DEPTH * z, z };
  };
  const nested = (k: string | undefined) => !!k && k !== key && belongsTo(k, key);
  for (const w of world.querySelectorAll<HTMLElement>('div.eco-gorbit-p')) {
    if (!nested(w.dataset.key)) continue;
    if (flat) { w.style.transform = ''; w.style.opacity = ''; w.style.zIndex = ''; continue; }
    const x = Number(w.dataset.x), y = Number(w.dataset.y);
    const o = about(x, y);
    w.style.transform = `translate(${(o.nx - x).toFixed(2)}px,${(o.ny - y).toFixed(2)}px) scale(${o.k.toFixed(4)})`;
    w.style.opacity = fadeOf(o.z);
    w.style.zIndex = String(Math.round(100 + o.z * 50));
  }
  for (const el of world.querySelectorAll<SVGPathElement>('[data-orbit-gedge]')) {
    if (!nested(el.dataset.orbitGedge)) continue;
    const x = Number(el.dataset.x), y = Number(el.dataset.y);
    const o = about(x, y);
    el.setAttribute('d', flat ? hubCurve(cx, cy, PROJECT_R, x, y, GROUP_R) : hubCurve(cx, cy, PROJECT_R, o.nx, o.ny, GROUP_R * o.k));
  }
  for (const el of world.querySelectorAll<HTMLElement | SVGElement>('[data-orbit], [data-orbit-edge]')) {
    const g = el.dataset.orbit ?? el.dataset.orbitEdge;
    if (!nested(g)) continue;
    const x = Number(el.dataset.x), y = Number(el.dataset.y), px = Number(el.dataset.px), py = Number(el.dataset.py);
    const pr = Number(el.dataset.pr);
    if (el instanceof SVGPathElement) {
      if (flat) { el.setAttribute('d', hubCurve(px, py, pr, x, y, AGENT_R, agentBend(pr, PROJECT_R, 0))); el.style.opacity = ''; continue; }
      const o = about(x, y), P = about(px, py);
      el.setAttribute('d', hubCurve(P.nx, P.ny, pr * P.k, o.nx, o.ny, AGENT_R * o.k, agentBend(pr, PROJECT_R, e)));
      el.style.opacity = fadeOf(o.z);
      continue;
    }
    const aid = (el as HTMLElement).dataset.aid;
    if (flat) {
      el.style.transform = ''; el.style.opacity = ''; el.style.zIndex = '';
      if (aid) agentPos.set(aid, { x, y, k: 1, px, py });
      continue;
    }
    const o = about(x, y), P = about(px, py);
    if (aid) agentPos.set(aid, { x: o.nx, y: o.ny, k: o.k, px: P.nx, py: P.ny });
    el.style.transform = `translate(${(o.nx - x).toFixed(2)}px,${(o.ny - y).toFixed(2)}px) scale(${o.k.toFixed(4)})`;
    el.style.opacity = fadeOf(o.z);
    el.style.zIndex = String(Math.round(100 + o.z * 50));
  }
  for (const el of world.querySelectorAll<HTMLElement | SVGElement>(`[data-orbit="${sel}"]`)) {
    const aid = el instanceof HTMLElement ? el.dataset.aid : undefined;
    if (flat) {
      el.style.transform = ''; el.style.opacity = ''; el.style.zIndex = '';
      if (aid) agentPos.set(aid, { x: Number(el.dataset.x), y: Number(el.dataset.y), k: 1, px: Number(el.dataset.px), py: Number(el.dataset.py) });
      continue;
    }
    const o = place(el);
    if (aid) agentPos.set(aid, { x: o.nx, y: o.ny, k: o.k, px: o.px, py: o.py });
    el.style.transform = `translate(${(o.nx - o.x).toFixed(2)}px,${(o.ny - o.y).toFixed(2)}px) scale(${o.k.toFixed(4)})`;
    el.style.opacity = fadeOf(o.z);
    el.style.zIndex = String(Math.round(100 + o.z * 50));
  }
  for (const el of world.querySelectorAll<SVGPathElement>(`[data-orbit-edge="${sel}"]`)) {
    const o = place(el);
    const pr = Number(el.dataset.pr);
    el.setAttribute('d', flat
      ? hubCurve(o.px, o.py, pr, o.x, o.y, AGENT_R, agentBend(pr, PROJECT_R, 0))
      : hubCurve(o.px, o.py, pr, o.nx, o.ny, AGENT_R * o.k, agentBend(pr, PROJECT_R, e)));
    el.style.opacity = flat ? '' : fadeOf(o.z);
  }
  // La grilla del fondo se inclina como un piso en perspectiva.
  world.parentElement?.style.setProperty('--g-tilt', `${Math.min(84, GRID_TILT_DEG * (viewTilt / CAM_TILT) * Math.max(0, e)).toFixed(2)}deg`);
}

// Lunas: las herramientas de cada agente (terminal, navegador, …) giran en un anillo fino
// alrededor de su burbuja. En 3D el anillo se inclina con la cámara y las lunas pasan por
// detrás de la burbuja. Solo visual: los botones siguen funcionando donde estén.
const MOON_PERIOD_MS = 16000;
const MOON_SPEED = (Math.PI * 2) / MOON_PERIOD_MS;
const MOON_DEPTH = 0.3;
// Cuánto está inclinada la cámara en este cuadro (lo suben orbitSystem/orbitAll) y fase de las lunas.
let moonTilt = 0;
let moonPhase = 0;

function moonsAll(world: HTMLElement, e: number, phase: number) {
  const tilt = viewTilt * Math.max(0, e);
  const ct = Math.cos(tilt), st = Math.sin(tilt);
  const tilted = e > 0;
  for (const el of world.querySelectorAll<HTMLElement>('[data-moon]')) {
    const ax = Number(el.dataset.ax), ay = Number(el.dataset.ay), th = Number(el.dataset.th);
    const x0 = ax + Math.cos(th) * MOON_ORBIT, y0 = ay + Math.sin(th) * MOON_ORBIT;
    const ang = th + phase;
    const z = Math.sin(ang) * st;
    const nx = ax + Math.cos(ang) * MOON_ORBIT, ny = ay + Math.sin(ang) * MOON_ORBIT * ct;
    if (phase === 0 && !tilted) { el.style.transform = ''; el.style.zIndex = ''; continue; }
    const zb = el.dataset.mid === zoomId ? zoomBlend : 0;
    const k = (1 + MOON_DEPTH * z) * (1 + (MOON_ZOOM - 1) * zb);
    el.style.transform = `translate(${(nx - x0).toFixed(2)}px,${(ny - y0).toFixed(2)}px) scale(${k.toFixed(3)})`;
    if (zb > 0.001) el.style.setProperty('--mz', zb.toFixed(3)); else el.style.removeProperty('--mz');
    // Detrás de la burbuja cuando está del lado lejano.
    el.style.zIndex = tilted ? (z < 0 ? '-1' : '1') : '';
  }
  for (const el of world.querySelectorAll<HTMLElement>('[data-moonring]')) {
    el.style.transform = tilted ? `scaleY(${ct.toFixed(4)})` : '';
  }
}

// Pulsos de datos: partículas que recorren eco → proyecto → agente sobre los `d` de las aristas
// tal como quedaron en este cuadro (planas en 2D, movidas por la órbita en 3D).
let pulsesLive = false;
/** Avance anterior de cada partícula, para detectar cuándo llega a su agente. */
const pulseQ = new WeakMap<Element, number>();

function movePulses(world: HTMLElement, live: boolean, focus: string | null, t: number) {
  pulsesLive = live;
  for (const el of world.querySelectorAll<SVGCircleElement>('[data-pulse3d]')) {
    if (!live) { el.setAttribute('opacity', '0'); continue; }
    const id = el.dataset.pulse3d ?? '';
    const group = el.dataset.group ?? '';
    // Dentro de un proyecto solo se ven los suyos (los demás están desvanecidos).
    const agentEdge = world.querySelector<SVGPathElement>(`[data-orbit-edge][data-aid="${CSS.escape(id)}"]`);
    if (!agentEdge || (focus !== null && !belongsTo(group, focus))) { el.setAttribute('opacity', '0'); continue; }
    // Tramos del recorrido que se ven: eco → proyecto, proyecto → grupo (si el agente es de un grupo) y el del agente.
    const parent = groupParentKey(group);
    const path: SVGPathElement[] = [];
    if (focus === null) {
      const pe = world.querySelector<SVGPathElement>(`[data-orbit-pedge="${CSS.escape(parent ?? group)}"]`);
      if (pe) path.push(pe);
    }
    if (parent !== null && focus !== group) {
      const ge = world.querySelector<SVGPathElement>(`[data-orbit-gedge="${CSS.escape(group)}"]`);
      if (ge) path.push(ge);
    }
    path.push(agentEdge);
    const dur = Number(el.dataset.dur) * 1000;
    const q = ((t + Number(el.dataset.phase) * 1000) % dur) / dur;
    const lens = path.map((s) => s.getTotalLength());
    let at = q * lens.reduce((a, b) => a + b, 0);
    let seg = 0;
    while (seg < path.length - 1 && at > lens[seg]!) { at -= lens[seg]!; seg++; }
    const pt = path[seg]!.getPointAtLength(at);
    el.setAttribute('cx', pt.x.toFixed(1));
    el.setAttribute('cy', pt.y.toFixed(1));
    // Igual que el pulso plano: aparece al salir y se apaga al llegar.
    const o = q < 0.08 ? q / 0.08 : q > 0.9 ? (1 - q) / 0.1 : 1;
    el.setAttribute('opacity', o.toFixed(2));
    // La partícula llegó (el recorrido vuelve a empezar): la burbuja destella con su color.
    const prev = pulseQ.get(el);
    pulseQ.set(el, q);
    if (prev !== undefined && q < prev) {
      const node = world.querySelector<HTMLElement>(`.eco-gorbit[data-aid="${CSS.escape(id)}"] > .eco-gnode`);
      node?.animate([
        { boxShadow: '0 0 18px 4px color-mix(in srgb, var(--c) 60%, transparent)' },
        { boxShadow: '0 0 0 0 color-mix(in srgb, var(--c) 0%, transparent)' },
      ], { duration: 650, easing: 'ease-out' });
    }
  }
}

// Vista 3D de todo el modelo (doble clic en eco): la cámara se inclina sobre el plano
// entero; los proyectos orbitan eco y los agentes de cada proyecto orbitan su proyecto
// mientras este se mueve. El tamaño y la opacidad siguen la profundidad respecto de eco.
// Con e = 0 y giros en 0 todo vuelve exactamente a su lugar.
const GLOBE_DEPTH = 0.4;
/** En 3D los proyectos se alejan de eco hasta este factor, para que se lea la profundidad. */
const GLOBE_SPREAD = 1.4;
const GLOBE_IN_MS = 2600;
/** Paso directo de la vista 3D de eco a la de un proyecto (igual que el viaje de la cámara). */
const HANDOFF_MS = 1150;
const GLOBE_OUT_MS = 1600;
/** Una vuelta de los proyectos alrededor de eco, y de los agentes alrededor de su proyecto. */
const GLOBE_PERIOD_P_MS = 240000;
const GLOBE_PERIOD_A_MS = 45000;
/** Velocidades de reposo (rad/ms). */
const GLOBE_SPEED_P = (Math.PI * 2) / GLOBE_PERIOD_P_MS;
const GLOBE_SPEED_A = (Math.PI * 2) / GLOBE_PERIOD_A_MS;

type Pt = { sx: number; sy: number; k: number; z: number };

/** Paso directo de la vista 3D de eco a la de un proyecto: `b` mezcla 0 (sistema solar) → 1 (órbita del proyecto). */
/** `pe`: cuánto está inclinada la órbita del proyecto (0 = 2D, 1 = 3D). */
type Handoff = { key: string; b: number; yaw: number; pe: number };

const lerpPt = (a: Pt, t: Pt, b: number): Pt => ({
  sx: a.sx + (t.sx - a.sx) * b, sy: a.sy + (t.sy - a.sy) * b, k: a.k + (t.k - a.k) * b, z: a.z + (t.z - a.z) * b,
});

/** Lugar de un agente en la órbita de su proyecto (vista 3D de un proyecto, mismo cálculo que `orbitSystem`). */
function projectOrbitPt(x: number, y: number, px: number, py: number, yaw: number, pe: number): Pt {
  const ox = x - px, oy = y - py;
  const r = Math.hypot(ox, oy), ang = Math.atan2(oy, ox) + yaw;
  const tilt = viewTilt * pe;
  const z = Math.sin(ang) * Math.sin(tilt);
  return { sx: px + Math.cos(ang) * r, sy: py + Math.sin(ang) * r * Math.cos(tilt), k: 1 + CAM_DEPTH * z, z };
}

function orbitAll(world: HTMLElement, hub: { x: number; y: number }, e: number, yawP: number, yawA: number, handoff?: Handoff) {
  moonTilt = Math.max(moonTilt, e);
  const flat = e <= 0 && yawP === 0 && yawA === 0;
  const tilt = viewTilt * Math.max(0, e);
  const ct = Math.cos(tilt), st = Math.sin(tilt);
  const spread = 1 + (GLOBE_SPREAD - 1) * Math.max(0, e);
  const projects = [...world.querySelectorAll<HTMLElement>('div.eco-gorbit-p')];
  const agents = [...world.querySelectorAll<HTMLElement | SVGElement>('[data-orbit]')];
  // Radio de referencia para la profundidad: el elemento más lejano de eco.
  let rref = 1;
  for (const w of projects) rref = Math.max(rref, Math.hypot(Number(w.dataset.x) - hub.x, Number(w.dataset.y) - hub.y));
  if (projects.length === 0) {
    for (const w of agents) rref = Math.max(rref, Math.hypot(Number(w.dataset.x) - hub.x, Number(w.dataset.y) - hub.y));
  }
  rref *= spread;
  const proj = (X: number, Y: number): Pt => {
    const dy = Y - hub.y;
    const z = Math.max(-1, Math.min(1, dy / rref)) * st;
    return { sx: X, sy: hub.y + dy * ct, k: 1 + GLOBE_DEPTH * z, z };
  };
  const rot = (ox: number, oy: number, a: number) => {
    const c = Math.cos(a), s = Math.sin(a);
    return { x: ox * c - oy * s, y: ox * s + oy * c };
  };
  const fadeOf = (z: number) => (1 - 0.45 * (1 - z) / 2).toFixed(3);
  const zIndexOf = (p: Pt) => String(Math.round(1000 + p.z * 600 + (p.sy - hub.y) * 0.01));
  const apply = (el: HTMLElement | SVGElement, x: number, y: number, p: Pt, zIndex?: string) => {
    if (flat) { el.style.transform = ''; el.style.opacity = ''; el.style.zIndex = ''; return; }
    el.style.transform = `translate(${(p.sx - x).toFixed(2)}px,${(p.sy - y).toFixed(2)}px) scale(${p.k.toFixed(4)})`;
    el.style.opacity = fadeOf(p.z);
    el.style.zIndex = zIndex ?? zIndexOf(p);
  };
  // El sistema que recibe la cámara queda encima de todo mientras dura el paso.
  const hb = handoff && handoff.b > 0 ? handoff : null;

  const hbRoot = hb ? projects.find((w) => w.dataset.key === hb.key) : undefined;
  const hbX = Number(hbRoot?.dataset.x), hbY = Number(hbRoot?.dataset.y);
  // Proyectos (y sus grupos): orbitan eco.
  const plane = new Map<string, { X: number; Y: number; p: Pt }>();
  for (const w of projects) {
    const x = Number(w.dataset.x), y = Number(w.dataset.y);
    const r = rot(x - hub.x, y - hub.y, yawP);
    const X = hub.x + r.x * spread, Y = hub.y + r.y * spread;
    const key = w.dataset.key ?? '';
    let p = proj(X, Y);
    // El proyecto que recibe la cámara se desliza a su lugar (sin profundidad).
    if (hb && key === hb.key) p = lerpPt(p, { sx: x, sy: y, k: 1, z: 0 }, hb.b);
    // Sus grupos lo acompañan a la órbita del proyecto.
    else if (hb && hbRoot && belongsTo(key, hb.key)) p = lerpPt(p, projectOrbitPt(x, y, hbX, hbY, hb.yaw, hb.pe), hb.b);
    plane.set(key, { X, Y, p });
    apply(w, x, y, p, hb && belongsTo(key, hb.key) ? '2000' : undefined);
  }
  for (const el of world.querySelectorAll<SVGPathElement>('[data-orbit-gedge]')) {
    const x = Number(el.dataset.x), y = Number(el.dataset.y);
    const G = plane.get(el.dataset.orbitGedge ?? ''), P = plane.get(el.dataset.parent ?? '');
    el.setAttribute('d', flat || !G || !P
      ? hubCurve(Number(el.dataset.px), Number(el.dataset.py), PROJECT_R, x, y, GROUP_R)
      : hubCurve(P.p.sx, P.p.sy, PROJECT_R * P.p.k, G.p.sx, G.p.sy, GROUP_R * G.p.k));
  }
  for (const el of world.querySelectorAll<SVGPathElement>('[data-orbit-pedge]')) {
    const x = Number(el.dataset.x), y = Number(el.dataset.y);
    const P = plane.get(el.dataset.orbitPedge ?? '');
    el.setAttribute('d', flat || !P
      ? hubCurve(hub.x, hub.y, HUB_R, x, y, PROJECT_R)
      : hubCurve(hub.x, hub.y, HUB_R, P.p.sx, P.p.sy, PROJECT_R * P.p.k));
  }

  // Agentes: orbitan su proyecto (que a su vez se movió); sin proyecto, orbitan eco.
  const place = (el: HTMLElement | SVGElement, group: string) => {
    const x = Number(el.dataset.x), y = Number(el.dataset.y), px = Number(el.dataset.px), py = Number(el.dataset.py);
    const P = plane.get(group);
    if (P) {
      const r = rot(x - px, y - py, yawA);
      let p = proj(P.X + r.x, P.Y + r.y);
      // Sus agentes pasan de la órbita alrededor de eco a la órbita propia del proyecto.
      if (hb && group === hb.key) p = lerpPt(p, projectOrbitPt(x, y, px, py, hb.yaw, hb.pe), hb.b);
      else if (hb && hbRoot && belongsTo(group, hb.key)) p = lerpPt(p, projectOrbitPt(x, y, hbX, hbY, hb.yaw, hb.pe), hb.b);
      return { x, y, p, parent: P.p };
    }
    const r = rot(x - px, y - py, yawP);
    return { x, y, p: proj(px + r.x * spread, py + r.y * spread), parent: { sx: px, sy: py, k: 1, z: 0 } as Pt };
  };
  for (const el of agents) {
    const group = el.dataset.orbit ?? '';
    const o = place(el, group);
    if (el instanceof HTMLElement && el.dataset.aid) agentPos.set(el.dataset.aid, flat
      ? { x: o.x, y: o.y, k: 1, px: o.parent.sx, py: o.parent.sy }
      : { x: o.p.sx, y: o.p.sy, k: o.p.k, px: o.parent.sx, py: o.parent.sy });
    apply(el, o.x, o.y, o.p, hb && belongsTo(group, hb.key) ? String(Math.round(2000 + o.p.z * 50)) : undefined);
  }
  for (const el of world.querySelectorAll<SVGPathElement>('[data-orbit-edge]')) {
    const o = place(el, el.dataset.orbitEdge ?? '');
    const pr = Number(el.dataset.pr);
    el.setAttribute('d', flat
      ? hubCurve(Number(el.dataset.px), Number(el.dataset.py), pr, o.x, o.y, AGENT_R, agentBend(pr, PROJECT_R, 0))
      : hubCurve(o.parent.sx, o.parent.sy, pr * o.parent.k, o.p.sx, o.p.sy, AGENT_R * o.p.k, agentBend(pr, PROJECT_R, e)));
    el.style.opacity = flat ? '' : fadeOf(o.p.z);
  }
  // eco es el sol: queda en el medio de la profundidad (los de atrás pasan detrás, los de adelante delante).
  const hubEl = world.querySelector<HTMLElement>('[data-breath="hub"]');
  if (hubEl) hubEl.style.zIndex = flat ? '' : '1000';
  world.parentElement?.style.setProperty('--g-tilt', `${Math.min(84, GRID_TILT_DEG * (viewTilt / CAM_TILT) * Math.max(0, e)).toFixed(2)}deg`);
}

// Cada capa de partículas sigue a eco con paralaje según su profundidad y crece
// cuando la cámara se acerca: al viajar, las cercanas pasan más rápido que las lejanas.
function moveParticles(root: HTMLElement | null, ctl: MotionControl, glow: { x: number; y: number }, zoom: number) {
  if (!root) return;
  const layers = root.querySelectorAll<HTMLElement>('.eco-gparticles-layer');
  const ox = glow.x - ctl.W / 2, oy = glow.y - ctl.H / 2;
  const lz = Math.log(Math.max(0.05, zoom));
  for (const el of layers) {
    const d = Number(el.dataset.depth ?? 1);
    const sc = Math.exp(lz * 0.45 * d);
    el.style.transform = `translate(${(ox * d).toFixed(1)}px,${(oy * d).toFixed(1)}px) scale(${sc.toFixed(4)})`;
  }
}

// El brillo persigue a su ancla con suavizado: cambiar de ancla no da un salto.
function followGlow(root: HTMLElement | null, cur: { x: number; y: number } | null, x: number, y: number, dt: number) {
  const k = cur === null ? 1 : Math.min(1, dt / 140);
  const next = cur === null ? { x, y } : { x: cur.x + (x - cur.x) * k, y: cur.y + (y - cur.y) * k };
  if (root && (cur === null || Math.abs(next.x - cur.x) > 0.3 || Math.abs(next.y - cur.y) > 0.3)) {
    root.style.setProperty('--g-glow-x', `${next.x.toFixed(1)}px`);
    root.style.setProperty('--g-glow-y', `${next.y.toFixed(1)}px`);
  }
  return next;
}

function applyOpacities(world: HTMLElement, ctl: MotionControl, live: Record<string, number> | null) {
  const els = world.querySelectorAll<HTMLElement | SVGElement>('[data-g]');
  for (const el of els) {
    const g = el.getAttribute('data-g') ?? HUB_GROUP;
    let op = live?.[g] ?? restOpacity(ctl, g);
    // Agente visto de cerca: todo lo que no es él se apaga.
    if (zoomBlend > 0 && !el.hasAttribute('data-zkeep')) op *= 1 - zoomBlend;
    el.style.opacity = op >= 0.999 ? '' : op.toFixed(3);
    el.style.pointerEvents = op < 0.05 ? 'none' : '';
  }
}

// Amplitudes de la respiración: eco marca el pulso de todo el grafo.
const DEEP_EASE_MS = 420;
const HUB_BREATH = 0.14;
const ICON_BREATH = 0.1;
const ICON_PERIOD = 3600;

function breathe(
  world: HTMLElement, ctl: MotionControl, hub: HTMLElement | null, hubPhase: number, t: number,
  deepFocus: { key: string | null; blend: number },
) {
  const scaleOn = !ctl.reducedMotion;
  const deep = (1 - Math.cos(hubPhase * Math.PI * 2)) / 2;
  if (hub) breatheDeep(hub, mixHex(ctl.breath.from, ctl.breath.to, deep), deep, scaleOn, 1);
  const projects = world.querySelectorAll<HTMLElement>('[data-breath="proj"]');
  for (const el of projects) {
    const color = el.dataset.color ?? ctl.breath.to;
    const idx = Number(el.dataset.idx ?? 0);
    const icon = el.querySelector<SVGElement>('.eco-gicon');
    const ki = (1 - Math.cos((t / ICON_PERIOD + idx / 3) * Math.PI * 2)) / 2;
    const k = (1 - Math.cos((t / 5000 + idx / 3) * Math.PI * 2)) / 2;
    const active = el.dataset.active === '1';
    // Respiración propia del proyecto: borde y escala solo con agentes activos.
    const ownScale = active ? 1 + 0.03 * k : 1;
    const ownMix = active ? 0.25 + 0.6 * k : 0;
    const b = deepFocus.key !== null && el.dataset.key === deepFocus.key ? deepFocus.blend : 0;
    if (b > 0) {
      // El proyecto enfocado toma el pulso de eco, mezclado con el propio mientras entra o sale.
      const mix = ownMix + (0.25 + 0.75 * deep - ownMix) * b;
      el.style.borderColor = mixHex(ctl.breath.nodeBorder, color, mix);
      el.style.scale = scaleOn ? (ownScale + (1 + HUB_BREATH * deep - ownScale) * b).toFixed(4) : '';
      setGlow(el, deep, scaleOn, b);
      if (icon) icon.style.scale = scaleOn ? (1 + ICON_BREATH * ki * (1 - b)).toFixed(4) : '';
      continue;
    }
    setGlow(el, deep, scaleOn, 0);
    if (icon && scaleOn) icon.style.scale = (1 + ICON_BREATH * ki).toFixed(4);
    if (!active) {
      if (el.style.scale || el.style.borderColor) { el.style.scale = ''; el.style.borderColor = ''; }
      continue;
    }
    el.style.borderColor = mixHex(ctl.breath.nodeBorder, color, ownMix);
    el.style.scale = scaleOn ? ownScale.toFixed(4) : '';
  }
}

/** Respiración profunda (eco, o el proyecto enfocado): borde, escala y brillo central. */
function breatheDeep(el: HTMLElement, border: string, k: number, scaleOn: boolean, weight: number) {
  el.style.borderColor = border;
  el.style.scale = scaleOn ? (1 + HUB_BREATH * k).toFixed(4) : '';
  setGlow(el, k, scaleOn, weight);
}

function setGlow(el: HTMLElement, k: number, scaleOn: boolean, weight: number) {
  const glow = el.querySelector<HTMLElement>('.eco-ghub-glow');
  if (!glow) return;
  glow.style.opacity = ((0.1 + 0.45 * k) * weight).toFixed(3);
  glow.style.scale = scaleOn ? (0.8 + 0.3 * k).toFixed(4) : '';
}
