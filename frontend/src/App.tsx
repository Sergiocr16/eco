import { hideSplash, showSplash } from './lib/splash';
import { vw } from '@/lib/ui-zoom';
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { cssZoom } from './lib/ui-zoom';
import { ThemeProvider, useTokens } from './design/theme';
import { useClaudeThemeSync } from '@/hooks/useClaudeThemeSync';
import { useWatchPublisher } from '@/hooks/useWatchPublisher';
import { useWatchRelay } from '@/hooks/useWatchRelay';
import { useWatchSpeech } from '@/hooks/useWatchSpeech';
import { AppSidebar, MOBILE_NAV_HEIGHT, SIDEBAR_WIDTH, SIDEBAR_WIDTH_MAX, SIDEBAR_WIDTH_MIN, SIDEBAR_WIDTH_MINI, type Screen } from './components/AppSidebar';
import { IconChevL, IconChevR } from './design/icons';
import { BubbleDock } from './components/BubbleDock';
import { Dashboard } from './screens/Dashboard';
import { AgentDetail } from './screens/AgentDetail';
import { Settings, FoldersManager } from './screens/Settings';
import { AdminScreen } from './screens/AdminScreen';
import { FileExplorer } from './screens/FileExplorer';
import { ArchivedScreen } from './screens/ArchivedScreen';
import { useBubbles } from './hooks/useBubbles';
import { useDashboardFocus } from './hooks/useDashboardFocus';
import { getPtyActivity, useBusyBubbleIds } from './hooks/usePtyBusyNotifier';
import { useEcoSocket, type ClientAction } from './hooks/useEcoSocket';
import { useWorkspaces } from './hooks/useWorkspaces';
import { emit as ecoEmit, on as ecoOn } from './lib/eco-bus';
import { queueFileOpen } from './lib/pending-file';
import { queueBrowserOpen, noteBrowserActivity } from './lib/browser-pending';
import { hydrateDocs, startUserDocListeners } from './lib/user-sync';
import { archivedWithCategory, getArchivedCategoryById, getCategoryById, hydrateCategories, setCategoryArchived, setCategoryOps } from './hooks/useCategories';
import {
  getBubbleGroupById, hydrateBubbleGroups, removeBubbleGroup, setBubbleGroupArchived, setGroupOps, upsertBubbleGroup,
} from './hooks/useBubbleGroups';
import { hydratePrefs } from './lib/prefs-sync';
import { hydrateReviewAll } from './hooks/useReviewState';
import { hydrateNotesAll } from './components/NotesPanel/types';
import { replyNotesRequest } from './lib/remote-notes';
import { hydrateWorkspaceConfig, getWorkspaceConfig } from './lib/workspace-config';
import { setRole } from './lib/auth-role';
import { WorkspacePicker } from './components/WorkspacePicker';
import { AuthScreen } from './screens/AuthScreen';
import { LockScreen } from './screens/LockScreen';
import { OnboardingWizard, hasOnboarded } from './screens/OnboardingWizard';
import { useAuth } from './hooks/useAuth';
import { I18nProvider, useI18n, useT } from './hooks/useI18n';
import type { Bubble } from './lib/types';

import { ecoBackend, ecoToken } from './lib/eco-config';
import { getTopInset, SAFE_TOP } from './lib/platform';
import { DOCK_RESERVED_BOTTOM } from './components/BubbleDock';
import { DockBubbleStatus } from './components/DockStatusBar';
import { useIsPhone, useIsTablet, useIsMiniTablet } from './hooks/useMediaQuery';
import { useKeyboardInset } from './hooks/useKeyboardInset';
import { useSideInsets } from './hooks/useSideInsets';
import { getSoloBubbleId } from './lib/solo';
import { IconLock, IconArchive } from './design/icons';
import { WindowZoomController } from './components/WindowZoomController';
import { UpdateBanner } from './components/UpdateBanner';
import { bubbleStreamHandlers } from './lib/bubble-socket';
import { SoloBubbleShell } from './screens/SoloBubbleShell';
const BACKEND = ecoBackend();
const TOKEN = ecoToken();

export function App() {
  // Toggle clase global cuando la ventana se oculta. El CSS asociado en
  // index.css pausa todas las @keyframes con `animation-play-state: paused`
  // — evita gastar GPU/batería en aurora, partículas, shimmer cuando el user
  // no nos ve.
  useEffect(() => {
    const apply = () => {
      const hidden = document.visibilityState !== 'visible';
      document.body.classList.toggle('eco-hidden', hidden);
    };
    apply();
    document.addEventListener('visibilitychange', apply);
    return () => document.removeEventListener('visibilitychange', apply);
  }, []);

  return (
    <ThemeProvider>
      <I18nProvider>
        <WindowZoomController/>
        <NativeMenuLabels/>
        <AuthGate/>
      </I18nProvider>
    </ThemeProvider>
  );
}

// Envía las etiquetas traducidas del menú nativo al main process al montar y en
// cada cambio de idioma. El menú es global de la app (uno solo en macOS), así
// que con que la ventana principal lo sincronice alcanza. No-op fuera de Electron.
function NativeMenuLabels() {
  const tr = useT();
  const { lang } = useI18n();
  useEffect(() => {
    void window.electronAPI?.setMenuLabels?.({
      edit: tr('menu.edit'),
      view: tr('menu.view'),
      window: tr('menu.window'),
      zoomIn: tr('menu.zoom_in'),
      zoomOut: tr('menu.zoom_out'),
      zoomActual: tr('menu.zoom_actual'),
    });
  }, [lang, tr]);
  return null;
}

function AuthGate() {
  const auth = useAuth();
  // ?solo=<bubbleId> → ventana aparte que corre un solo bubble (abierta desde
  // Electron para tirarla a otro monitor). Comparte sesión via localStorage,
  // así que el gate de auth es el mismo.
  const soloBubbleId = getSoloBubbleId();
  const authLoading = auth.state.status === 'loading';
  // Si lo que sigue es el shell, el logo lo retira Shell cuando ya cargó los datos.
  const opensShell = !soloBubbleId && auth.state.status === 'authenticated' && auth.lockState === 'unlocked';
  useEffect(() => {
    if (!authLoading && !opensShell) hideSplash();
  }, [authLoading, opensShell]);
  if (authLoading) {
    return null; // sigue a la vista la pantalla de arranque de index.html
  }
  // Ventana "solo bubble" de otro monitor: no pide PIN propio. Refleja el
  // bloqueo de la principal — muestra una pantalla de "bloqueado" y espera a
  // que la principal desbloquee (que repone `eco.session` → re-autentica acá).
  if (soloBubbleId) {
    if (auth.state.status !== 'authenticated') return <SoloLockedScreen/>;
    return <SoloBubbleShell bubbleId={soloBubbleId}/>;
  }
  if (auth.state.status !== 'authenticated') {
    return <AuthScreen authState={auth.state} authActions={auth}/>;
  }
  // Lock screen local con PIN: la sesión de Firebase sigue viva; solo gatea la UI.
  if (auth.lockState !== 'unlocked') {
    return (
      <LockScreen
        mode={auth.lockState === 'setup' ? 'setup' : 'locked'}
        username={auth.state.username}
        onUnlock={auth.unlock}
        onCreate={auth.createPin}
        onSkip={auth.skipPinSetup}
        onSignOut={auth.signOut}
      />
    );
  }
  return <Shell auth={auth}/>;
}

// Pantalla de bloqueo de la ventana "solo bubble". No tiene PIN: el desbloqueo
// vive en la ventana principal. Cuando esa repone `eco.session`, el storage
// listener de useAuth re-autentica y esta pantalla desaparece sola.
function SoloLockedScreen() {
  const t = useTokens();
  const tr = useT();
  // Fondo basado en el tema (igual que el PIN). `eco-keep-animating` exime esta
  // pantalla de la pausa global de animaciones. Para que TODAS las ventanas de
  // bloqueo animen —no solo la enfocada— las ventanas satélite se crean con
  // backgroundThrottling off (ver createBubbleWindow en main.cjs); si no,
  // Chromium congela el render de las que están en segundo plano.
  return (
    <div
      className="eco-keep-animating"
      style={{
        position: 'fixed', inset: 0, zIndex: 1, overflow: 'hidden',
        background: t.bg, color: t.text0, fontFamily: t.fontSans,
      }}>

      <div style={{
        position: 'absolute', top: '50%', left: '50%',
        transform: 'translate(-50%, -50%)', zIndex: 2,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        flexDirection: 'column', gap: 16, padding: 24,
        width: `min(380px, calc(${vw(100)} - 48px))`, textAlign: 'center',
      }}>
        <div style={{
          width: 52, height: 52, borderRadius: '50%',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: t.card, color: t.text2,
        }}>
          <IconLock size={22} strokeWidth={2}/>
        </div>
        <div style={{ fontSize: 16, fontWeight: 500, color: t.text0 }}>{tr('solo.locked.title')}</div>
        <div style={{ fontSize: 13, color: t.text2, lineHeight: 1.5 }}>
          {tr('solo.locked.sub')}
        </div>
      </div>

      {/* eco · version — abajo a la derecha, igual que en el PIN. */}
      <div style={{
        position: 'absolute', bottom: 14, right: 18, zIndex: 2,
        color: t.text3, fontSize: 11, fontFamily: t.fontMono,
        pointerEvents: 'none', display: 'flex', alignItems: 'baseline', gap: 6,
      }}>
        <span style={{ color: t.text2, fontWeight: 500 }}>eco</span>
        <span>v1.0.0</span>
      </div>
    </div>
  );
}

export function Shell({ auth }: { auth: ReturnType<typeof useAuth> }) {
  const t = useTokens();
  const tr = useT();
  useClaudeThemeSync();
  useWatchPublisher();
  useWatchRelay();
  useWatchSpeech();

  const [screen, setScreen] = useState<Screen>('dashboard');
  const [openRevision, setOpenRevision] = useState(0);
  const [detailBubbleId, setDetailBubbleId] = useState<string | null>(null);
  // IDs de bubbles "visitadas" — mantenemos un AgentDetail montado por cada
  // una para que al volver entre ellas el webview, PTY, chat, etc. NO se
  // recreen. Solo el detailBubbleId es visible; las demás van a display:none.
  const [visitedBubbleIds, setVisitedBubbleIds] = useState<string[]>([]);
  // Bubbles que ahora corren en una ventana aparte (Electron). Mientras estén
  // acá, esta ventana NO renderiza su AgentDetail — su click va a enfocar la
  // ventana. La verdad la tiene el main process (sabe qué ventanas existen).
  const [detachedIds, setDetachedIds] = useState<Set<string>>(() => new Set());
  // Bubbles cuyo navegador maneja un agente sin que el usuario las tenga abiertas: quedan
  // montadas y con tamaño real, pero invisibles. Con display:none el webview mide 0 y no se
  // puede clickear ni capturar.
  const [agentBrowserIds, setAgentBrowserIds] = useState<Set<string>>(() => new Set());
  // Cada operación del agente la mantiene operable aunque el usuario se vaya a otra bubble.
  useEffect(() => {
    if (!window.electronAPI) return;
    return ecoOn('eco:browser_activity', ({ bubbleId }) => {
      setAgentBrowserIds((prev) => prev.has(bubbleId) ? prev : new Set(prev).add(bubbleId));
    });
  }, []);
  const [wsPickerForBubble, setWsPickerForBubble] = useState<string | null>(null);
  const [confirmCloseId, setConfirmCloseId] = useState<string | null>(null);
  // Razón por la cual pedimos confirmación antes de cerrar — afecta el mensaje
  // del modal. 'busy' = Claude trabajando; 'dirty' = worktree con cambios sin
  // commitear. Puede ser ambas a la vez (priorizamos 'dirty' en el mensaje
  // porque tiene más impacto: perder código vs. interrumpir un prompt).
  const [confirmCloseReason, setConfirmCloseReason] = useState<'busy' | 'dirty' | 'both'>('busy');
  const [showOnboarding, setShowOnboarding] = useState<boolean>(() => !hasOnboarded());

  const workspacesHook = useWorkspaces();
  const defaultWs = workspacesHook.list.workspaces[0] ?? '';
  const bubbles = useBubbles(defaultWs, auth.state.userId);
  // El logo tapa el shell hasta que llegan los agentes: sin esto el Dashboard se
  // pinta vacío y se rearma a saltos. Tope de 8 s por si la carga no vuelve.
  const [loadTimedOut, setLoadTimedOut] = useState(false);
  useEffect(() => {
    const h = window.setTimeout(() => setLoadTimedOut(true), 8000);
    return () => window.clearTimeout(h);
  }, []);
  const dataReady = bubbles.hydrated || loadTimedOut;
  useLayoutEffect(() => {
    if (dataReady) hideSplash(); else showSplash();
  }, [dataReady]);
  const busyIds = useBusyBubbleIds();

  // Hidratación cross-device de prefs personales (categorías + tema/idioma) al
  // loguear. Las bubbles las hidrata useBubbles; notas/review por-bubble se
  // cargan al montar su panel.
  useEffect(() => {
    const u = auth.state.userId;
    if (!u) return;
    let cancelled = false;
    void hydrateDocs().then((docs) => {
      if (cancelled) return;
      // Categorías: SIEMPRE reflejan Firestore (si no hay doc, se limpian las
      // locales viejas — Firestore es la única fuente de verdad).
      const cat = docs['categories'];
      hydrateCategories(cat?.value ?? [], cat?.updatedAt ?? Date.now());
      const grp = docs['groups'];
      hydrateBubbleGroups(grp?.value ?? [], grp?.updatedAt ?? Date.now());
      const prefs = docs['prefs'];
      if (prefs) hydratePrefs(prefs.value, prefs.updatedAt);
      hydrateReviewAll(docs);
      hydrateNotesAll(docs);
    });
    // Listeners en vivo de Firestore → push cross-device (reemplaza el WS doc_*).
    const stopListeners = startUserDocListeners(u);
    // Config por workspace (admin define server + base branches; todos leen).
    void hydrateWorkspaceConfig();
    return () => { cancelled = true; stopListeners(); };
  }, [auth.state.userId]);

  // Rol del usuario como singleton de módulo → ServerPanel/NameAgentDialog
  // saben si es admin sin prop-drilling.
  useEffect(() => { setRole(auth.state.role); }, [auth.state.role]);

  // Click en una notificación nativa del .dmg → abrir el agente que terminó.
  useEffect(() => {
    const off = window.electronAPI?.onNotificationClicked?.((payload) => {
      if (payload?.bubbleId) handleOpenAgent(payload.bubbleId);
    });
    return () => { if (off) off(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Estado "detached": qué bubbles corren en ventana aparte. Seed inicial +
  // suscripción a aperturas/cierres. Cuando una ventana de bubble se cierra,
  // el main process avisa y re-adoptamos el bubble acá.
  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.onBubbleWindowChange) return;
    api.listBubbleWindows?.().then((ids) => {
      if (Array.isArray(ids)) setDetachedIds(new Set(ids));
    }).catch(() => { /* noop */ });
    const off = api.onBubbleWindowChange(({ bubbleId, open }) => {
      setDetachedIds((prev) => {
        const next = new Set(prev);
        if (open) next.add(bubbleId); else next.delete(bubbleId);
        return next;
      });
    });
    return () => { if (off) off(); };
  }, []);
  const socket = useEcoSocket({
    url: BACKEND,
    token: TOKEN,
    handlers: {
      ...bubbleStreamHandlers(bubbles),
      onClientAction: (action) => {
        // Vienen del MCP server externo (endpoints /bubble/*). El backend ya
        // validó id y dueño; acá solo se aplica con los mismos hooks que usa
        // la UI, y el próximo /bubbles/sync le confirma el cambio al backend.
        switch (action.kind) {
          case 'open_bubble':
            // Si omite baseBranch caemos al default del usuario.
            bubbles.createBubble({
              id: action.id,
              title: action.title,
              focus: action.focus,
              agent: action.agent,
              workspace: action.workspace,
              baseBranch: action.baseBranch ?? defaultBaseBranchForWorkspace(),
              groupId: action.groupId,
            });
            return;
          case 'archive_bubble':
            // Sin diálogo de confirmación: el caller remoto ya decidió.
            bubbles.archiveBubble(action.id);
            finishCloseUi(action.id);
            return;
          case 'delete_bubble':
            bubbles.deletePermanently(action.id);
            finishCloseUi(action.id);
            return;
          case 'rename_bubble':
            bubbles.renameBubble(action.id, action.title);
            return;
          case 'focus_bubble':
            focusFromRemote(action);
            return;
          case 'navigate':
            if (action.view) {
              try { window.localStorage.setItem('eco.dashboard.view', action.view); } catch { /* noop */ }
              ecoEmit('eco:dashboard_view', { view: action.view });
            }
            handleScreenChange(action.screen);
            return;
          case 'browser_tab':
            // Las pestañas que maneja el agente son las del escritorio.
            if (!window.electronAPI || detachedIds.has(action.id)) return;
            ecoEmit('eco:browser_tab', { bubbleId: action.id, op: action.op, tabId: action.tabId, url: action.url, isolated: action.isolated });
            return;
          case 'open_browser':
            // Solo Electron tiene webviews que el main pueda controlar. Los
            // demás clientes muestran esa misma pestaña por el espejo.
            // Nunca se trae la bubble al frente: el usuario puede estar en otra.
            if (!window.electronAPI) {
              queueBrowserOpen(action.id);
              noteBrowserActivity(action.id);
              ecoEmit('eco:switch_tab', { tab: 'browser', bubbleId: action.id });
              return;
            }
            // Si vive en otra ventana, esa lo resuelve (SoloBubbleShell).
            if (detachedIds.has(action.id)) return;
            setVisitedBubbleIds((prev) => prev.includes(action.id) ? prev : [...prev, action.id]);
            setAgentBrowserIds((prev) => prev.has(action.id) ? prev : new Set(prev).add(action.id));
            queueBrowserOpen(action.id, action.url);
            ecoEmit('eco:switch_tab', { tab: 'browser', bubbleId: action.id });
            if (action.url) ecoEmit('eco:browser_navigate', { bubbleId: action.id, url: action.url });
            return;
          case 'set_bubble_categories':
            bubbles.setBubbleCategories(action.id, action.categoryIds);
            return;
          case 'upsert_group':
            upsertBubbleGroup(action.group);
            return;
          case 'delete_group':
            groupOpsRef.current.dissolve(action.groupId);
            return;
          case 'archive_group':
            if (action.archived) groupOpsRef.current.archive(action.groupId);
            else groupOpsRef.current.restore(action.groupId);
            return;
          case 'set_bubble_group':
            bubbles.setBubbleGroup(action.id, action.groupId ?? undefined);
            return;
          case 'unarchive_bubble':
            bubbles.unarchiveBubble(action.id);
            return;
          case 'notes_request':
            replyNotesRequest(action);
            return;
        }
      },
    },
  });

  // ─── Auto-lock por inactividad ──────────────────────────────────────────
  // Lee `eco.security.lockAfterMin` (default '15'; 'never' = deshabilitado).
  // Cualquier actividad del user (mouse/teclado/touch) re-arma el timer.
  // Al cumplirse el tiempo sin actividad, `auth.lock()` pide el PIN de nuevo.
  // El cambio de preferencia desde Settings emite `eco:security-pref-change`.
  const authRef = useRef(auth);
  useEffect(() => { authRef.current = auth; }, [auth]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastArm = 0;

    const readMinutes = (): number => {
      try {
        const v = window.localStorage.getItem('eco.security.lockAfterMin') ?? '15';
        if (v === 'never') return 0;
        const n = Number(v);
        return Number.isFinite(n) && n > 0 ? n : 0;
      } catch { return 0; }
    };

    const arm = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      const mins = readMinutes();
      if (mins <= 0) return;  // deshabilitado
      timer = setTimeout(() => { authRef.current.lock(); }, mins * 60_000);
    };

    // Throttle: re-armar como máximo 1x/segundo — mousemove dispara cientos
    // de eventos por segundo y no necesitamos resetear el timer en cada uno.
    const onActivity = () => {
      const now = Date.now();
      if (now - lastArm < 1000) return;
      lastArm = now;
      arm();
    };
    const events: (keyof WindowEventMap)[] = [
      'mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart',
    ];
    for (const ev of events) window.addEventListener(ev, onActivity, { passive: true });
    // Cambio de preferencia en Settings → re-armar con el nuevo valor.
    const onPrefChange = () => { lastArm = Date.now(); arm(); };
    window.addEventListener('eco:security-pref-change', onPrefChange);
    // "Bloquear ahora" desde Settings → lock con PIN (no logout).
    const onLockNow = () => { authRef.current.lock(); };
    window.addEventListener('eco:lock-now', onLockNow);

    arm();  // armado inicial

    return () => {
      if (timer) clearTimeout(timer);
      for (const ev of events) window.removeEventListener(ev, onActivity);
      window.removeEventListener('eco:security-pref-change', onPrefChange);
      window.removeEventListener('eco:lock-now', onLockNow);
    };
  }, []);

  function handleScreenChange(s: Screen) {
    // NO limpiamos detailBubbleId al cambiar de screen — la AgentDetail se
    // mantiene montada con display:none para que la terminal y los
    // demás paneles no se reseteen al ir al dashboard y volver. Solo se
    // limpia cuando se cierra la burbuja (`confirmCloseNow`).
    setScreen(s);
  }

  function handleOpenAgent(id: string) {
    // Si el bubble está corriendo en una ventana aparte, no lo abrimos acá:
    // traemos esa ventana al frente.
    if (detachedIds.has(id)) {
      void window.electronAPI?.openBubbleWindow?.(id);
      return;
    }
    setOpenRevision(n => n + 1);
    setDetailBubbleId(id);
    // Mantenemos esta bubble en el set de "visitadas" para que su
    // AgentDetail viva más allá del bubble switch.
    setVisitedBubbleIds((prev) => prev.includes(id) ? prev : [...prev, id]);
    bubbles.focusBubble(id);
    setScreen('detail');
  }

  // focus_bubble del MCP: abre la bubble y, si vino, el tab / vista de Git /
  // archivo / URL. El navegador va por la cola de browser-pending porque su
  // panel puede montarse después del doble rAF.
  function focusFromRemote(action: Extract<ClientAction, { kind: 'focus_bubble' }>) {
    const { id, tab, gitView, file, url } = action;
    if (!detachedIds.has(id)) {
      if (tab === 'browser') queueBrowserOpen(id, url);
      if (tab === 'files' && file) queueFileOpen(id, file);
      // El GitPanel lee la sub-pestaña de acá al montar; el evento cubre el ya montado.
      if (tab === 'git' && gitView) {
        try { window.localStorage.setItem(`eco.git.subtab.${id}`, gitView); } catch { /* noop */ }
      }
    }
    handleOpenAgent(id);
    if (!tab || detachedIds.has(id)) return;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      ecoEmit('eco:switch_tab', { tab, bubbleId: id });
      if (tab === 'git' && gitView) ecoEmit('eco:switch_git_subtab', { sub: gitView, bubbleId: id });
      if (tab === 'files' && file) ecoEmit('eco:files:open_path', { bubbleId: id, path: file });
      if (tab === 'browser' && url) ecoEmit('eco:browser_navigate', { bubbleId: id, url });
    }));
  }

  // Deep-link desde la pantalla Archivos: abre la burbuja dueña del cambio y
  // navega al diff (Git → Cambios) o al archivo en el editor (Files). El
  // doble rAF espera a que el AgentDetail monte sus listeners de tab antes de
  // emitir los eventos del bus.
  function openBubbleChange(bubbleId: string, path: string, mode: 'diff' | 'files') {
    if (mode === 'files' && !detachedIds.has(bubbleId)) queueFileOpen(bubbleId, path);
    handleOpenAgent(bubbleId);
    if (detachedIds.has(bubbleId)) return;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (mode === 'diff') {
        ecoEmit('eco:switch_tab', { tab: 'git', bubbleId });
        ecoEmit('eco:switch_git_subtab', { sub: 'changes', bubbleId });
      } else {
        ecoEmit('eco:switch_tab', { tab: 'files', bubbleId });
        ecoEmit('eco:files:open_path', { bubbleId, path });
      }
    }));
  }

  function handleBackFromDetail() {
    // Volvemos al dashboard pero dejamos detailBubbleId apuntando a la
    // burbuja para que la AgentDetail sobreviva oculta y conserve su PTY,
    // chat y demás state.
    setScreen('dashboard');
  }

  // Abre el bubble en una ventana/pestaña aparte mostrando SOLO esa
  // conversación (?solo=<id> → SoloBubbleShell).
  //  - Electron: ventana nativa aparte. El bubble "se mueve": esta ventana lo
  //    desmonta para soltar PTY/webview/dev servers y la nueva queda como único
  //    cliente. Al cerrarla, se re-adopta acá.
  //  - Web: abre una pestaña nueva del navegador en el mismo origen con
  //    ?solo=<id>. No desmontamos el bubble acá — la pestaña nueva es un cliente
  //    adicional (mismo localStorage + sesión); PTY/WS soportan multi-cliente.
  function handleOpenInNewWindow(id: string) {
    const api = window.electronAPI;
    if (api?.openBubbleWindow) {
      void api.openBubbleWindow(id).then((r) => {
        if (!r?.ok) return;
        setDetachedIds((prev) => new Set(prev).add(id));
        setVisitedBubbleIds((prev) => prev.filter((x) => x !== id));
        if (detailBubbleId === id) { setDetailBubbleId(null); setScreen('dashboard'); }
      }).catch(() => { /* noop */ });
      return;
    }
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('solo', id);
      window.open(url.toString(), '_blank', 'noopener');
    } catch { /* noop */ }
  }

  function bubbleIsBusy(id: string): boolean {
    const b = bubbles.bubbles.find((x) => x.id === id);
    if (!b) return false;
    // Un PTY abierto puede estar en reposo. Consultar el estado actual al archivar.
    return getPtyActivity(id).busy || b.status === 'thinking' || b.status === 'executing' || b.status === 'running' || b.status === 'pending';
  }

  function requestCloseBubble(id: string, opts?: { afterClose?: () => void }) {
    const busy = bubbleIsBusy(id);
    // Archivar es seguro (no borra worktree ni pierde cambios) así que solo
    // confirmamos cuando hay procesos en curso para evitar interrumpir trabajo.
    // El estado "dirty" del worktree ya no es problema porque archivar lo
    // conserva intacto.
    if (busy) {
      setConfirmCloseReason('busy');
      setConfirmCloseId(id);
      return;
    }
    bubbles.removeBubble(id);
    setVisitedBubbleIds((prev) => prev.filter((x) => x !== id));
    if (detailBubbleId === id) setDetailBubbleId(null);
    opts?.afterClose?.();
  }

  // Limpieza de UI tras cerrar una burbuja (desde el diálogo o desde el MCP):
  // la saca de las visitadas y, si era la abierta, vuelve al dashboard.
  function finishCloseUi(id: string) {
    setVisitedBubbleIds((prev) => prev.filter((x) => x !== id));
    if (detailBubbleId === id) {
      setDetailBubbleId(null);
      handleBackFromDetail();
    }
  }

  // Operaciones de grupo que tocan agentes; el resto de la UI las toma del
  // registro de useBubbleGroups. Sin diálogo: quien las llama ya confirmó.
  const groupOpsRef = useRef({
    assign: (_bubbleId: string, _groupId: string | undefined) => {},
    archive: (_groupId: string) => {},
    restore: (_groupId: string) => {},
    dissolve: (_groupId: string) => {},
  });
  groupOpsRef.current = {
    assign: (bubbleId, groupId) => bubbles.setBubbleGroup(bubbleId, groupId),
    archive: (groupId) => {
      if (!getBubbleGroupById(groupId)) return;
      setBubbleGroupArchived(groupId, true);
      for (const b of bubbles.bubbles) {
        if (b.groupId !== groupId || b.archived) continue;
        bubbles.archiveBubble(b.id);
        finishCloseUi(b.id);
      }
    },
    restore: (groupId) => {
      setBubbleGroupArchived(groupId, false);
      for (const b of bubbles.bubbles) {
        if (b.groupId === groupId && b.archived) bubbles.unarchiveBubble(b.id);
      }
    },
    dissolve: (groupId) => {
      for (const b of bubbles.bubbles) {
        if (b.groupId === groupId) bubbles.setBubbleGroup(b.id, undefined);
      }
      removeBubbleGroup(groupId);
    },
  };
  useEffect(() => {
    setGroupOps({
      assign: (b, g) => groupOpsRef.current.assign(b, g),
      archive: (g) => groupOpsRef.current.archive(g),
      restore: (g) => groupOpsRef.current.restore(g),
      dissolve: (g) => groupOpsRef.current.dissolve(g),
    });
    return () => setGroupOps(null);
  }, []);

  const categoryOpsRef = useRef({
    archive: (_id: string) => {},
    restore: (_id: string) => {},
    activeCount: (_id: string): number => 0,
  });
  categoryOpsRef.current = {
    archive: (id) => {
      if (!getCategoryById(id)) return;
      // Antes que los agentes: restaurar usa esta marca para saber cuáles se archivaron con ella.
      setCategoryArchived(id, true);
      for (const b of bubbles.bubbles) {
        if (b.archived || !(b.categoryIds ?? []).includes(id)) continue;
        bubbles.archiveBubble(b.id);
        finishCloseUi(b.id);
      }
    },
    restore: (id) => {
      const cat = getArchivedCategoryById(id);
      if (!cat) return;
      for (const b of archivedWithCategory(cat, bubbles.bubbles)) bubbles.unarchiveBubble(b.id);
      setCategoryArchived(id, false);
    },
    activeCount: (id) => bubbles.bubbles.filter((b) => !b.archived && (b.categoryIds ?? []).includes(id)).length,
  };
  useEffect(() => {
    setCategoryOps({
      archive: (id) => categoryOpsRef.current.archive(id),
      restore: (id) => categoryOpsRef.current.restore(id),
      activeCount: (id) => categoryOpsRef.current.activeCount(id),
    });
    return () => setCategoryOps(null);
  }, []);

  function confirmCloseNow() {
    if (!confirmCloseId) return;
    const id = confirmCloseId;
    setConfirmCloseId(null);
    bubbles.removeBubble(id);
    finishCloseUi(id);
  }

  // Helper compartido: devuelve la rama base por defecto para crear un
  // worktree, basada en el workspace default + favoritos del user. Sin
  // workspace default o sin favoritos → undefined (backend cae a HEAD).
  function defaultBaseBranchForWorkspace(): string | undefined {
    try {
      const ws = window.localStorage.getItem('eco.workspace.default') || '';
      if (!ws) return undefined;
      const last = window.localStorage.getItem(`eco.worktree.last_branch.${ws}`);
      if (last) return last;
      const favRaw = getWorkspaceConfig(ws).baseBranches;
      const first = favRaw.split(',').map((s) => s.trim()).filter(Boolean)[0];
      return first || undefined;
    } catch { return undefined; }
  }

  function handleCreateAgent(title?: string, workspace?: string, baseBranch?: string) {
    // El dialog ahora pasa workspace explícito (selector de carpeta).
    // Si no se pasó (ej. flujo de voz), caemos al default del usuario.
    const ws = workspace
      || (typeof window !== 'undefined' && window.localStorage?.getItem('eco.workspace.default'))
      || '';
    // Si el dialog no pasó baseBranch, caemos al default del workspace
    // (última elegida o primer favorito).
    const finalBase = baseBranch ?? defaultBaseBranchForWorkspace();
    const fresh = bubbles.createBubble({
      title,
      workspace: ws,
      focus: true,
      baseBranch: finalBase,
    });
    handleOpenAgent(fresh.id);
    // Si no hay workspace todavía, abrir picker para elegir
    if (!ws) setWsPickerForBubble(fresh.id);
  }

  const activeCount = bubbles.bubbles.filter((b) =>
    busyIds.has(b.id) || ['running', 'thinking', 'executing', 'waiting'].includes(b.status as string),
  ).length;

  // Inset superior para reservar el área de los traffic lights de macOS
  // cuando corremos como app empaquetada (titleBarStyle: hiddenInset). En
  // fullscreen los traffic lights desaparecen, así que reset a 0.
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.onFullscreenChange) return;
    const unsub = api.onFullscreenChange((v) => setIsFullscreen(v));
    return () => { try { unsub(); } catch { /* noop */ } };
  }, []);
  const topInset = isFullscreen ? 0 : getTopInset();

  // Este useIsPhone() es el que hace reactivo a TODO el árbol: al cruzar el
  // breakpoint re-renderiza el Shell entero, así los helpers que no son hooks
  // (fieldStyle, glassEffect y demás de design/primitives.tsx) recalculan con
  // isPhoneNow() actualizado.
  const isPhone = useIsPhone();
  const keyboardInset = useKeyboardInset();
  // Acostado, la Dynamic Island tapa el borde del shell; fuera de iOS da 0.
  const sideInsets = useSideInsets();

  // Con el dock activo y agentes, el shell reserva DOCK_RESERVED_BOTTOM (alto
  // del dock + margen + su inset de safe area) para que el contenido no quede
  // tapado. Sin el inset, en el iPad instalado el dock flotaba encima de la
  // barra de teclas del terminal.
  // En móvil el dock no se dibuja: `left:64` hardcodeado, resize solo-mouse y
  // tooltips por hover son affordances de escritorio. El cambio de agente en
  // el teléfono es el Dashboard, a un toque en la barra inferior.
  const dockEnabled = useDockPref();
  const dockVisible = dockEnabled && bubbles.bubbles.some((b) => !b.archived) && !isPhone;

  // Patrón iOS: entrar al detalle de un agente esconde la barra inferior. En
  // el terminal cada píxel vertical cuenta y el header ya tiene "volver".
  const showMobileNav = isPhone && screen !== 'detail';

  // La barra lateral se queda también dentro del detalle. En tablet arranca
  // colapsada, pero el usuario la abre igual con el botón del borde.
  const isTablet = useIsTablet();
  const miniTablet = useIsMiniTablet();
  const [sidebarPref, setSidebarPref] = useState<boolean | null>(() => {
    try {
      const v = window.localStorage.getItem('eco.sidebar.collapsed');
      return v === null ? null : v === '1';
    } catch { return null; }
  });
  const sidebarCollapsed = sidebarPref ?? isTablet;
  const toggleSidebar = () => {
    const next = !sidebarCollapsed;
    try { window.localStorage.setItem('eco.sidebar.collapsed', next ? '1' : '0'); } catch { /* noop */ }
    setSidebarPref(next);
  };
  // Ancho de la barra expandida: se arrastra desde el borde de la hoja.
  const [sidebarFullWidth, setSidebarFullWidth] = useState<number>(() => {
    try {
      const v = Number(window.localStorage.getItem('eco.sidebar.width'));
      return v >= SIDEBAR_WIDTH_MIN && v <= SIDEBAR_WIDTH_MAX ? v : SIDEBAR_WIDTH;
    } catch { return SIDEBAR_WIDTH; }
  });
  const [sidebarResizing, setSidebarResizing] = useState(false);
  const saveSidebarWidth = (w: number) => {
    setSidebarFullWidth(w);
    try { window.localStorage.setItem('eco.sidebar.width', String(w)); } catch { /* noop */ }
  };
  const startSidebarResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sidebarFullWidth;
    const z = cssZoom();
    let last = startW;
    setSidebarResizing(true);
    const onMove = (ev: PointerEvent) => {
      last = Math.round(Math.min(SIDEBAR_WIDTH_MAX,
        Math.max(SIDEBAR_WIDTH_MIN, startW + (ev.clientX - startX) / z)));
      setSidebarFullWidth(last);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setSidebarResizing(false);
      saveSidebarWidth(last);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };
  const sidebarWidth = isPhone ? 0 : sidebarCollapsed ? SIDEBAR_WIDTH_MINI : sidebarFullWidth;
  const sidebarProps = {
    onScreenChange: handleScreenChange,
    agentCount: activeCount,
    username: auth.state.username,
    role: auth.state.role,
    onLock: auth.lock,
    onSignOut: auth.signOut,
    onChangePassword: auth.changePassword,
    bubbles: bubbles.bubbles,
    activeBubbleId: screen === 'detail' ? detailBubbleId : null,
    onOpenAgent: handleOpenAgent,
    onRenameAgent: (id: string, title: string) => bubbles.renameBubble(id, title),
    onRemoveAgent: (id: string) => requestCloseBubble(id),
    onToggleCategory: (id: string, catId: string | undefined) => bubbles.toggleBubbleCategory(id, catId),
    collapsed: sidebarCollapsed,
    showTiles: !dockEnabled,
  };

  return (
    <>
      <div style={{
        position: 'fixed', inset: 0, zIndex: 0,
        background: isPhone ? t.sheet : t.bg,
      }}/>
      {/* Región arrastrable invisible que cubre los traffic lights y el resto
          de la titlebar. -webkit-app-region: drag permite mover la ventana
          de Electron arrastrando desde acá. Va por arriba del shell para
          asegurar que no se "tape" — pero pointerEvents:auto solo en su área. */}
      {topInset > 0 && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, height: topInset,
          zIndex: 9999,
          background: 'transparent',
          // @ts-expect-error — propiedad no-estándar de Electron/Chromium
          WebkitAppRegion: 'drag',
        }}/>
      )}
      {/* Shell del UI: top=topInset empuja TODO 36px abajo, así los traffic
          lights de mac y el frame del sistema viven en el área superior libre.
          SAFE_TOP suma la barra de estado en táctil — también en el iPad, que
          no es "phone" pero desde iPadOS 26 pone un blur sobre lo que quede
          debajo de la barra. Fuera de iOS resuelve a 0px. */}
      <div className="eco-fade-in" data-sidebar-resizing={sidebarResizing ? '' : undefined} style={{
        position: 'fixed',
        top: `calc(${topInset}px + ${SAFE_TOP})`,
        left: sideInsets.left, right: sideInsets.right,
        bottom: dockVisible ? `calc(${keyboardInset}px + ${DOCK_RESERVED_BOTTOM})` : keyboardInset,
        zIndex: 1,
        display: 'flex',
        // En móvil la barra de navegación NO va en el flujo: se dibuja
        // `position: fixed` contra el borde de la pantalla (ver AppSidebar), y
        // acá solo se reserva su alto como padding del contenido.
        flexDirection: 'row',
        transition: 'bottom 200ms ease',
        ['--sidebar-w' as string]: `${sidebarFullWidth}px`,
      }}>
        {!isPhone && <AppSidebar screen={screen} {...sidebarProps}/>}
        <div className="eco-app eco-sheet" style={isPhone ? undefined : { margin: miniTablet ? '6px 6px 6px 0' : '10px 10px 10px 0' }}>
          {!isPhone && (
            <button type="button" className="eco-edge-btn" onClick={toggleSidebar}
              title={tr(sidebarCollapsed ? 'nav.sidebar.expand' : 'nav.sidebar.collapse')}
              aria-label={tr(sidebarCollapsed ? 'nav.sidebar.expand' : 'nav.sidebar.collapse')}
              style={{ position: 'absolute', left: -14, top: 28, zIndex: 45 }}>
              {sidebarCollapsed ? <IconChevR size={14}/> : <IconChevL size={14}/>}
            </button>
          )}
          {!isPhone && !sidebarCollapsed && (
            <div className="eco-sidebar-resize" role="separator" aria-orientation="vertical"
              title={tr('nav.sidebar.resize')}
              onPointerDown={startSidebarResize}
              onDoubleClick={() => saveSidebarWidth(SIDEBAR_WIDTH)}/>
          )}
          {/* Un iframe o webview bajo el cursor se traga los eventos del arrastre. */}
          {sidebarResizing && (
            <div style={{ position: 'fixed', inset: 0, zIndex: 9998, cursor: 'col-resize' }}/>
          )}
        <div style={{
          flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden', position: 'relative',
          // Columna flex: sin esto las páginas crecen a su contenido y no hacen scroll.
          display: 'flex', flexDirection: 'column',
          borderRadius: 'inherit',
          ...(showMobileNav ? { paddingBottom: MOBILE_NAV_HEIGHT } : null),
        }}>
          <ScreenError error={socket.error}/>
                {/* Una AgentDetail por bubble visitada. Cada una mantiene
                    su propio state (webview, PTY, chat, server, files, etc.)
                    porque tienen `key={bubble.id}` única y nunca se
                    desmontan al cambiar entre bubbles — solo la activa
                    aparece con display:flex; las demás quedan vivas con
                    display:none.

                    Esto resuelve dos problemas a la vez:
                    1. Cambiar de bubble A → B → A NO recarga el browser
                       ni reconecta el PTY de A (su tree sigue vivo).
                    2. State de panels no se cruza entre bubbles (cada
                       AgentDetail tiene su propio mount/useState).

                    Se desmontan solo cuando la bubble se cierra
                    (requestCloseBubble / confirmCloseNow limpian
                    `visitedBubbleIds`). */}
                {visitedBubbleIds.map((id) => {
                  const b = bubbles.bubbles.find((x) => x.id === id);
                  if (!b) return null;
                  // Bubble corriendo en ventana aparte → no lo renderizamos acá
                  // (su AgentDetail vive en la otra ventana, único cliente del PTY).
                  if (detachedIds.has(id)) return null;
                  const isActive = id === detailBubbleId && screen === 'detail';
                  const background = !isActive && agentBrowserIds.has(id);
                  return (
                    <div key={id} className={background ? undefined : 'eco-screen-in'} inert={background}
                      aria-hidden={background || undefined} style={{
                      position: 'absolute', inset: 0,
                      display: isActive || background ? 'flex' : 'none',
                      flexDirection: 'column',
                      ...(background ? { opacity: 0, pointerEvents: 'none', zIndex: -1 } : null),
                    }}>
                      <AgentDetail
                        bubble={b}
                        visible={isActive}
                        openRevision={isActive ? openRevision : 0}
                        workspaces={workspacesHook.list.workspaces}
                        onBack={handleBackFromDetail}
                        onRename={(title) => bubbles.renameBubble(b.id, title)}
                        onClose={() => {
                          requestCloseBubble(b.id, { afterClose: handleBackFromDetail });
                        }}
                        onChangeWorkspace={(ws) => bubbles.setBubbleWorkspace(b.id, ws)}
                        onToggleCategory={(catId) => bubbles.toggleBubbleCategory(b.id, catId)}
                        onOpenInNewWindow={() => handleOpenInNewWindow(b.id)}
                      />
                    </div>
                  );
                })}
                {screen === 'files' ? (
                  <FileExplorer bubbles={bubbles.bubbles} onOpenChange={openBubbleChange}/>
                ) : screen === 'folders' ? (
                  <FoldersManager/>
                ) : screen === 'settings' ? (
                  <Settings role={auth.state.role}/>
                ) : screen === 'admin' ? (
                  <AdminScreen currentUserId={auth.state.userId}/>
                ) : screen === 'archived' ? (
                  <ArchivedScreen
                    bubbles={bubbles.bubbles}
                    onUnarchive={(id) => { bubbles.unarchiveBubble(id); }}
                    onDelete={(id) => { bubbles.deletePermanently(id); }}
                    onOpen={(id) => { bubbles.unarchiveBubble(id); handleOpenAgent(id); }}
                  />
                ) : screen === 'dashboard' ? (
                  <Dashboard
                    bubbles={bubbles.bubbles}
                    activeBubbleId={bubbles.activeBubbleId}
                    role={auth.state.role}
                    userId={auth.state.userId}
                    onOpenAgent={handleOpenAgent}
                    onCreateAgent={handleCreateAgent}
                    onFocus={(id) => bubbles.focusBubble(id)}
                    onRename={(id, title) => bubbles.renameBubble(id, title)}
                    onRemove={(id) => requestCloseBubble(id)}
                    onChangeWorkspace={(id, ws) => bubbles.setBubbleWorkspace(id, ws)}
                    onToggleCategory={(id, catId) => bubbles.toggleBubbleCategory(id, catId)}
                    onSetCategories={(id, ids) => bubbles.setBubbleCategories(id, ids)}
                    availableWorkspaces={workspacesHook.list.workspaces}
                  />
                ) : null}
        </div>
        </div>
      </div>

      <ConfirmCloseBubble
        bubble={confirmCloseId ? bubbles.bubbles.find((b) => b.id === confirmCloseId) ?? null : null}
        reason={confirmCloseReason}
        onCancel={() => setConfirmCloseId(null)}
        onConfirm={confirmCloseNow}
      />
      <WorkspacePicker
        open={wsPickerForBubble !== null}
        bubbleTitle={wsPickerForBubble ? (bubbles.bubbles.find((b) => b.id === wsPickerForBubble)?.title ?? '') : ''}
        onPick={(ws) => {
          if (wsPickerForBubble) bubbles.setBubbleWorkspace(wsPickerForBubble, ws);
          setWsPickerForBubble(null);
        }}
        onSkip={() => setWsPickerForBubble(null)}
        onClose={() => setWsPickerForBubble(null)}
        canAddFolders
      />
      {/* Barra de navegación móvil: fuera del shell a propósito, anclada al
          borde real del viewport. Ver el comentario en AppSidebar. */}
      {showMobileNav && (
        <AppSidebar
          // showMobileNav ya excluye 'detail', así que no hace falta mapearlo.
          screen={screen}
          {...sidebarProps}
        />
      )}
      <FloatingBubbleDock
        bubbles={bubbles.bubbles}
        // Solo dentro del detalle de un agente se marca esa burbuja.
        activeBubbleId={screen === 'detail' ? detailBubbleId : null}
        onOpenAgent={handleOpenAgent}
        railWidth={sidebarWidth}
        onGoHome={handleBackFromDetail}
        detailBubble={screen === 'detail' ? bubbles.bubbles.find((b) => b.id === detailBubbleId) ?? null : null}
      />
      {showOnboarding && (
        <OnboardingWizard
          username={auth.state.username}
          onClose={() => setShowOnboarding(false)}
        />
      )}
      <UpdateBanner/>
    </>
  );
}

// Pref del dock — escuchamos cambios del toggle de Ajustes vía custom event
// y storage event (cross-tab). Compartido entre App.tsx (para el inset) y
// FloatingBubbleDock (para renderizar o no).
// Los agentes viven siempre en la barra lateral: el dock de abajo ya no es
// una opción.
function useDockPref(): boolean {
  return false;
}

// Dock flotante en bottom-center, controlado por la pref `eco.dock.enabled`.
function FloatingBubbleDock({
  bubbles, activeBubbleId, onOpenAgent, railWidth, detailBubble, onGoHome,
}: {
  bubbles: ReturnType<typeof useBubbles>['bubbles'];
  activeBubbleId: string | null;
  onOpenAgent: (id: string) => void;
  railWidth?: number;
  detailBubble: ReturnType<typeof useBubbles>['bubbles'][number] | null;
  onGoHome: () => void;
}) {
  const enabled = useDockPref();
  const isPhone = useIsPhone();
  // El modo focus del Dashboard también filtra el dock.
  const { applyFocus } = useDashboardFocus();
  // El dock es un affordance de escritorio: `left: 64` asume el rail lateral,
  // el resize es solo-mouse y los tooltips son por hover. En el teléfono el
  // cambio de agente es el Dashboard, a un toque en la barra inferior.
  if (!enabled || isPhone) return null;
  const visible = applyFocus(bubbles.filter((b) => !b.archived));
  // Sin agentes no hay dock. Se decide acá y no dentro de BubbleDock: un
  // return temprano allá queda antes de sus hooks.
  if (visible.length === 0) return null;
  return (
    <BubbleDock
      bubbles={visible} activeBubbleId={activeBubbleId}
      onOpenAgent={onOpenAgent}
      railWidth={railWidth}
      left={detailBubble ? <DockBubbleStatus bubble={detailBubble}/> : null}
      onGoHome={detailBubble ? onGoHome : undefined}
    />
  );
}


function ScreenError({ error }: { error: string | null }) {
  const t = useTokens();
  if (!error) return null;
  return (
    <div style={{
      position: 'absolute', top: 12, right: 24, zIndex: 30,
      background: `color-mix(in oklch, ${t.err} 14%, ${t.sheet})`,
      border: `1px solid color-mix(in oklch, ${t.err} 30%, transparent)`,
      color: t.err, padding: '8px 12px', borderRadius: 10,
      fontSize: 12, fontFamily: t.fontSans,
    }}>{error}</div>
  );
}

function ConfirmCloseBubble({
  bubble, reason, onCancel, onConfirm,
}: {
  bubble: Bubble | null;
  reason: 'busy' | 'dirty' | 'both';
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const tr = useT();
  // Doble confirmación: el primer click pide la confirmación EXTRA — el user
  // tiene que volver a clickear para perder de verdad. Reset cuando el
  // bubble/reason cambia.
  const [reConfirm, setReConfirm] = useState(false);
  useEffect(() => { setReConfirm(false); }, [bubble?.id, reason]);
  useEffect(() => {
    if (!bubble) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
      // Enter ya no auto-confirma: el user debe clickear el botón
      // expresamente, dos veces si hay reason dirty/both.
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [bubble, onCancel]);
  if (!bubble) return null;
  const busyLabel = getPtyActivity(bubble.id).busy ? tr('detail.agent.state.working').toLowerCase()
    : bubble.status === 'thinking' ? 'pensando'
    : bubble.status === 'executing' ? 'ejecutando'
    : bubble.status === 'running' ? 'corriendo'
    : 'con shell abierta';
  const heading = `¿Archivar «${bubble.title}»?`;
  const body = reason === 'dirty'
    ? 'El worktree de esta burbuja tiene archivos modificados sin commitear. Se archiva tal cual; podés restaurarla desde Archivados con todo el state.'
    : reason === 'both'
      ? `La burbuja está ${busyLabel} y tiene cambios sin commitear. Al archivar se interrumpe el trabajo en curso; el worktree y todos los cambios se conservan.`
      : `La burbuja está ${busyLabel}. Al archivar se interrumpe el trabajo en curso; el worktree y todos los cambios se conservan.`;
  return (
    <div className="eco-scrim" onClick={onCancel} style={{ zIndex: 230 }}>
      <div className="eco-dialog eco-dialog--sm eco-dialog--danger" role="alertdialog" aria-modal="true"
        onClick={(e) => e.stopPropagation()}>
        <div className="eco-dialog__head">
          <span className="eco-dialog__tile eco-dialog__tile--danger"><IconArchive size={20}/></span>
          <h2 className="eco-dialog__title">{heading}</h2>
        </div>
        <p className="eco-dialog__body">{body}</p>
        <div className="eco-dialog__actions">
          <button
            type="button"
            onClick={onCancel}
            className="eco-btn eco-btn--soft">Cancelar</button>
          <button
            type="button"
            onClick={() => {
              if (!reConfirm) { setReConfirm(true); return; }
              onConfirm();
            }}
            className="eco-btn eco-btn--danger-solid">{reConfirm ? 'Clic otra vez para confirmar' : 'Cerrar igual'}</button>
        </div>
      </div>
    </div>
  );
}
