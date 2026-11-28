import { memo, useId } from 'react';

// Fondo de galaxia: un campo de estrellas con su banda y partículas que flotan,
// titilan y migran despacio por curvas amplias del lienzo. Cada capa sigue a eco con su propia profundidad (paralaje).

type Seed = { fx: number; fy: number; r: number; dur: number; tone: 0 | 1 | 2 };

const SEEDS: Seed[] = [
  { fx: 0.08, fy: 0.12, r: 2.5, dur: 7, tone: 0 },
  { fx: 0.25, fy: 0.78, r: 2, dur: 8, tone: 1 },
  { fx: 0.42, fy: 0.9, r: 2.5, dur: 7, tone: 2 },
  { fx: 0.55, fy: 0.08, r: 2, dur: 9, tone: 0 },
  { fx: 0.74, fy: 0.22, r: 2.5, dur: 10, tone: 2 },
  { fx: 0.92, fy: 0.14, r: 2, dur: 9, tone: 1 },
  { fx: 0.05, fy: 0.55, r: 2, dur: 10, tone: 2 },
  { fx: 0.18, fy: 0.3, r: 1.5, dur: 8, tone: 0 },
  { fx: 0.33, fy: 0.52, r: 1.5, dur: 11, tone: 2 },
  { fx: 0.48, fy: 0.28, r: 2, dur: 9, tone: 1 },
  { fx: 0.62, fy: 0.66, r: 1.5, dur: 8, tone: 0 },
  { fx: 0.8, fy: 0.84, r: 2, dur: 10, tone: 1 },
  { fx: 0.88, fy: 0.48, r: 1.5, dur: 7, tone: 2 },
  { fx: 0.96, fy: 0.72, r: 2, dur: 11, tone: 0 },
  { fx: 0.14, fy: 0.94, r: 1.5, dur: 9, tone: 0 },
  { fx: 0.68, fy: 0.4, r: 1.5, dur: 12, tone: 2 },
];

// Recorrido cerrado en forma de 8 por dos puntos del lienzo: vuelve al origen sin acumular deriva.
function wanderPath(i: number, x: number, y: number, W: number, H: number): string {
  const c = (seed: number, size: number) => (((i * seed) % 100) / 100 * 0.7 + 0.15) * size;
  const ax = c(73, W), ay = c(41, H), bx = c(89, W), by = c(67, H);
  return `M ${x},${y} C ${ax},${ay} ${bx},${by} ${ax},${by} S ${bx},${ay} ${x},${y}`;
}

// Campo de estrellas: muchas, diminutas y casi quietas; parte se agrupa en una banda
// diagonal (la vía láctea). Determinista: el mismo cielo en cada render.
type Star = { fx: number; fy: number; r: number; o: number; tw: number; delay: number; tone: 0 | 1 | 2 | 3 };

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STAR_COUNT = 220;
const BAND_SHARE = 0.45;
// Banda que cruza el lienzo en diagonal (de abajo a la izquierda a arriba a la derecha).
const BAND_ANGLE = (-24 * Math.PI) / 180;

const STARS: Star[] = (() => {
  const rand = rng(7);
  const gauss = () => (rand() + rand() + rand() - 1.5) / 1.5;
  const out: Star[] = [];
  for (let i = 0; i < STAR_COUNT; i++) {
    let fx: number, fy: number;
    if (rand() < BAND_SHARE) {
      const along = (rand() - 0.5) * 1.5, across = gauss() * 0.11;
      fx = 0.5 + along * Math.cos(BAND_ANGLE) - across * Math.sin(BAND_ANGLE);
      fy = 0.5 + along * Math.sin(BAND_ANGLE) + across * Math.cos(BAND_ANGLE);
    } else {
      fx = rand() * 1.4 - 0.2;
      fy = rand() * 1.4 - 0.2;
    }
    const big = rand() < 0.08;
    out.push({
      fx, fy,
      r: big ? 1.1 + rand() * 0.6 : 0.35 + rand() * 0.6,
      o: big ? 0.75 : 0.25 + rand() * 0.45,
      tw: 3 + rand() * 6,
      delay: -rand() * 9,
      tone: rand() < 0.7 ? 3 : (Math.floor(rand() * 3) as 0 | 1 | 2),
    });
  }
  return out;
})();

// Tres profundidades: el bucle de animación mueve y escala cada capa según su
// profundidad, así al viajar las cercanas pasan más rápido que las lejanas.
export const PARTICLE_DEPTHS = [0.35, 0.65, 1] as const;

export const GraphParticles = memo(function GraphParticles({ W, H, colors }: {
  W: number; H: number; colors: readonly [string, string, string];
}) {
  const bandId = `eco-gband-${useId().replace(/:/g, '')}`;
  return (
    <>
      {PARTICLE_DEPTHS.map((depth, layer) => (
        <div key={layer} className="eco-gparticles-layer" data-depth={depth}>
          <svg className="eco-gparticles" aria-hidden="true" width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
            {layer === 0 && (
              <>
                <defs>
                  <radialGradient id={bandId}>
                    <stop offset="0%" style={{ stopColor: 'var(--g-accent)', stopOpacity: 0.07 }}/>
                    <stop offset="55%" style={{ stopColor: 'var(--g-accent)', stopOpacity: 0.03 }}/>
                    <stop offset="100%" style={{ stopColor: 'var(--g-accent)', stopOpacity: 0 }}/>
                  </radialGradient>
                </defs>
                <ellipse cx={W / 2} cy={H / 2} rx={W * 0.8} ry={H * 0.2} fill={`url(#${bandId})`}
                  transform={`rotate(${(BAND_ANGLE * 180) / Math.PI} ${W / 2} ${H / 2})`}/>
              </>
            )}
            {STARS.map((st, i) => (i % PARTICLE_DEPTHS.length !== layer ? null : (
              <circle key={`s${i}`} className="eco-gstar" cx={st.fx * W} cy={st.fy * H} r={st.r * (0.7 + 0.3 * depth)}
                fill={st.tone === 3 ? 'var(--g-text)' : colors[st.tone]}
                style={{ ['--o' as string]: (st.o * (0.6 + 0.4 * depth)).toFixed(2), animationDuration: `${st.tw.toFixed(1)}s`, animationDelay: `${st.delay.toFixed(1)}s` }}/>
            )))}
            {SEEDS.map((p, i) => {
              if (i % PARTICLE_DEPTHS.length !== layer) return null;
              const x = p.fx * W, y = p.fy * H;
              const blink = `-${((i * 0.71) % p.dur).toFixed(2)}s`;
              const wanderDur = 50 + (i % 7) * 8;
              // Las lejanas, más chicas y tenues.
              const r = p.r * (0.6 + 0.4 * depth);
              return (
                <circle key={i} cx={0} cy={0} r={r} fill={colors[p.tone]} opacity={0.4}>
                  <animate attributeName="opacity" values={`0.1;${(0.3 + 0.3 * depth).toFixed(2)};0.1`} dur={`${p.dur}s`} begin={blink} repeatCount="indefinite"/>
                  <animate attributeName="r" values={`${r * 0.7};${r * 1.3};${r * 0.7}`} dur={`${p.dur}s`} begin={blink} repeatCount="indefinite"/>
                  <animateMotion path={wanderPath(i, x, y, W, H)} dur={`${wanderDur}s`}
                    begin={`-${((i * 3.7) % wanderDur).toFixed(2)}s`} repeatCount="indefinite"/>
                </circle>
              );
            })}
          </svg>
        </div>
      ))}
    </>
  );
});
