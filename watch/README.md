# Eco para Apple Watch

App nativa de watchOS (SwiftUI, solo reloj, sin app de iPhone) que muestra el
estado de los agentes de Eco navegando por niveles como el grafo del
escritorio, y permite dictarle a un agente que espera tu turno.

## Pantallas

- **Niveles** (`TreeGraph.swift`): Eco → proyectos → grupos → agentes en un árbol vertical (tronco central, dos columnas) que se recorre con la corona. Mismos íconos que el grafo del escritorio (`GraphGlyphs.swift`): capas con el color de cada proyecto (`tone`, mismo hash que `AgentGraph/palette.ts`), rombos para grupos, iniciales del agente con el color de su primera categoría. En cada nivel va arriba lo último que abriste en Eco (proyectos, grupos y agentes, como la versión móvil: `lastOpenedAt`, que viaja en `/bubbles/sync`); lo que te espera brilla en azul.
- **Agente** (`AgentViews.swift`): estado, botones Escuchar y Dictar arriba, y debajo los dos últimos mensajes del agente (el más nuevo primero, con su hora) para leerlos con la corona. Mientras estás en esa pantalla el reloj consulta cada 3 s, así el mensaje se actualiza solo. Aparecen también si el agente no tiene la terminal abierta (el backend los lee del worktree propio de la burbuja).
- **Confirmar**: el texto dictado se revisa antes de enviarse; el reloj espera la confirmación de entrega.
- **Opciones** (al final de la pantalla principal): leer respuestas en voz alta, voz por idioma y cerrar sesión.
- La opción de Eco que publica para el reloj solo existe en Mac.

## Cómo llega la información

El reloj no puede hablar con el backend local (watchOS no tiene Tailscale), así
que todo pasa por Firestore con la cuenta de Eco:

```
backend local ──GET /watch/summary──▶ app de escritorio ──setDoc──▶ watch/{uid}           ──REST──▶ reloj
reloj ──REST create──▶ watch/{uid}/commands/{id} (pending) ──onSnapshot──▶ app de escritorio ──POST /bubble/send──▶ PTY del agente
```

- **Publicar** (Eco → Ajustes → General → "Apple Watch", solo en Mac): `hooks/useWatchPublisher.ts` cada 10 s, al cambiar el PTY de una burbuja y cada 60 s como latido.
- **Recibir dictados** (interruptor aparte, "Permitir enviar desde el reloj", apagado por defecto): `hooks/useWatchRelay.ts`. Toma cada pedido con una transacción (dos Macs no lo duplican), descarta pedidos de más de 1 minuto, solo tipea si el agente está en `waiting_input`/`idle`/`offline` (un Enter en un diálogo de permiso lo aprobaría), usa `/bubble/send` (bracketed paste + confirmación contra el transcript) y deja `delivered`/`failed` + un evento `watch.send` en la bitácora.
- Reglas: `firestore.rules` → `match /watch/{uid}` (solo el dueño) y `commands` (el reloj solo crea en `pending`, texto ≤ 4000).

## Conversación por voz

`/watch/summary` manda, además del recorte `last`, el último mensaje completo del agente (`reply`, ≤ 2000, la cola del texto) y su hora (`lastAt`), también mientras trabaja (narración del turno en curso), y el mensaje del turno anterior (`prev`, ≤ 1200, y `prevAt`). El reloj solo toma `reply` como respuesta nueva cuando el agente dejó de trabajar.

En el reloj (`Speaker.swift`, `AVSpeechSynthesizer`): botón Escuchar en el detalle del agente, y modo conversación — después de un dictado entregado, el reloj consulta cada 3 s y cuando el agente deja de trabajar con un mensaje posterior al envío, vibra y, si está activado "Leer respuestas" en Opciones (apagado por defecto), lo lee solo. El Markdown se limpia antes de leer (bloques de código, enlaces, tablas, viñetas). Suena por el parlante o por los AirPods. En Opciones → Voz se elige una voz por idioma (español / inglés) entre las instaladas en el reloj; se guarda en el reloj (`voice.es` / `voice.en`).

**Voz del servidor (español).** Por defecto el español se lee con una voz de Piper que corre en un servidor de la tailnet (API compatible con `/v1/audio/speech` de OpenAI). El reloj no llega a la tailnet, así que:

```
reloj ──REST create──▶ watch/{uid}/speech/{id} (pending: texto ya limpio, voz)
app de escritorio (hooks/useWatchSpeech.ts) ──POST /watch/tts──▶ backend (local-tts.ts: Piper en la Mac)
app de escritorio ──▶ speech/{id}/parts/{n} (AAC en base64) + speech/{id}.parts ──REST──▶ reloj (AVAudioPlayer, en cola)
```

- **Piper en la Mac** (`backend/src/local-tts.ts`): venv + voces `.onnx` en `~/.eco/piper`, instalado con `scripts/install-local-tts.sh` (México `es_MX-claude-high`, Argentina `es_AR-daniela-high`, España `es_ES-davefx-medium`). Un proceso de Python queda vivo con las voces cargadas (se cierra tras 10 min sin uso). Medido en un M5 Pro: ~60 ms una frase, ~1,4 s 2000 caracteres. El WAV se pasa a AAC con `afconvert` (`audio/mp4`, ~8 KB por segundo de audio). Sin Piper instalado, `/watch/tts` responde `tts.not_installed` y el reloj lee con su propia voz. Antes se usaba un servidor TTS en una Raspberry de la tailnet (~63 s 2000 caracteres); se quitó.
- El texto se parte en frases (primer tramo ≤ 200 caracteres, después ≤ 600). Generar ya no es lo que tarda: cada tramo es un viaje por Firestore, así que el primero es chico para empezar a sonar y los demás grandes para hacer menos viajes.
- Si no llega el primer tramo en 15 s (Mac cerrada, Piper sin instalar), el reloj lo lee con su propia voz. Al dejar de escuchar marca el pedido `cancelled` y la Mac no genera el resto. Los últimos 4 audios quedan en memoria para volver a escucharlos sin pedirlos de nuevo.
- La Mac borra los pedidos de más de 10 minutos.
- **Audio pregenerado** (`frontend/src/lib/watch-audio-prefetch.ts`): apenas un agente termina una respuesta (de los últimos 30 min, en español), el publicador la manda a generar con la voz predeterminada (Aditum · México) y la deja en `watch/{uid}/audio/{bubbleId}` + `parts/{n}`, con su `lastAt`. Un audio por agente: la respuesta nueva pisa a la anterior; se borran a las 24 h. Lo que pide el reloj en el momento tiene prioridad sobre lo pregenerado (`lib/watch-tts.ts`, fila por tramo). En el reloj, al abrir un agente se baja ese audio a memoria (últimos 3) y Escuchar suena al instante, sin el viaje de ida y vuelta por Firestore; si no hay o es de otra voz, se pide como antes.
- Eco → Ajustes → Integraciones → "Voz para leer las respuestas" (admin, solo Mac) muestra si Piper está instalado y qué voces hay; "Probar" genera una frase y la reproduce en la Mac.
- **Con la muñeca abajo sigue leyendo**: mientras habla, `Speaker` abre una `WKExtendedRuntimeSession` (modo `mindfulness` en `WKBackgroundModes` del `Info.plist`); sin ella watchOS suspendía la app y el audio quedaba cortado con la pantalla en "Leyendo". Tapar el reloj sí corta: watchOS no distingue tapar de bajar la muñeca, así que al apagarse la pantalla se mira la gravedad (`CMMotionManager`); con la pantalla todavía de frente (`gravity.z < -0.5`) es la mano encima, con el brazo abajo o la muñeca volteada sigue. Al volver a la app o terminar una interrupción del audio, retoma (`resumeIfStalled`).
- **Volumen con la corona** en la pantalla de lectura (`eco.voice.volume`, sobre el volumen del reloj): se aplica al instante con las voces de Aditum; con la voz del reloj, desde la próxima lectura.
- Mientras lee (al tocar Escuchar o cuando lee sola la respuesta a un dictado) se abre `SpeakingView.swift`: círculo con una onda que sigue el volumen real del audio (`AVAudioPlayer` con medición; con la voz del reloj se simula), "Preparando la voz" hasta que suena; tocar el círculo pausa (queda un play en el centro) y vuelve a darle play, lo que también destraba una lectura que se quedó sin sonido (`Speaker.togglePause`; en pausa nada la reanuda sola); micrófono para responderle al agente y X para cortar. Para capturas: `-EcoDemo -EcoSpeaking`.
- En el reloj, Opciones → Voz: en español aparecen primero las voces de Aditum (México, Argentina, España; las tres instaladas por `scripts/install-local-tts.sh`), después la del sistema y las instaladas. El inglés siempre usa voces del reloj.

Límite: watchOS suspende la app al bajar la muñeca después de un rato. Para conversaciones largas: Ajustes del reloj → General → Volver al reloj → Eco → "Después de 1 hora".

En el reloj, Firebase va por REST (`FirebaseClient.swift`: `signInWithPassword`, refresh por `securetoken`, documentos de Firestore). La sesión se guarda en el Keychain.

## Compilar

```sh
watch/scripts/configure.sh [TEAM_ID]   # genera watch/Local.xcconfig desde frontend/.env.local
open watch/EcoWatch.xcodeproj
```

Para el simulador sin cuenta: argumento de arranque `-EcoDemo` (solo Debug, datos de `DemoData.swift`).

```sh
xcodebuild -project watch/EcoWatch.xcodeproj -scheme EcoWatch -sdk watchsimulator \
  -derivedDataPath watch/build CODE_SIGNING_ALLOWED=NO build
xcrun simctl install <udid> watch/build/Build/Products/Debug-watchsimulator/Eco.app
xcrun simctl launch <udid> com.aditum.eco.watch -EcoDemo
```

Para abrir una pantalla directo (capturas): `-EcoPath "p:aditum-jh,g:g1@aditum-jh,a:b1,c:b1=texto"` (proyecto, grupo, agente, confirmar; `v:x` = voces) y `-EcoSending` para ver el estado "Enviando". Solo Debug.

Instalar en un reloj real sin depurador (más rápido que ⌘R la primera vez, que copia los símbolos del reloj):

```sh
xcodebuild -project watch/EcoWatch.xcodeproj -scheme EcoWatch -configuration Debug \
  -destination "id=<udid del reloj>" -derivedDataPath watch/build -allowProvisioningUpdates build
xcrun devicectl device install app --device <udid del reloj> watch/build/Build/Products/Debug-watchos/Eco.app
xcrun devicectl device process launch --device <udid del reloj> com.aditum.eco.watch
```

El reloj aparece en Xcode recién cuando está en la misma red Wi-Fi que la Mac, desbloqueado y con el iPhone emparejado conectado; después se activa en el reloj Settings → Privacy & Security → Developer Mode.

El proyecto usa carpetas sincronizadas (Xcode 16+): un `.swift` nuevo en `EcoWatch/` entra solo al target.
