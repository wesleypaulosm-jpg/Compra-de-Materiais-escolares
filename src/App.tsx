import { useEffect, useMemo, useRef, useState } from 'react';
import {
  User,
  onAuthStateChanged,
  sendEmailVerification,
  signOut,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocsFromServer,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { Check, LogOut, Moon, RefreshCw, Sun } from 'lucide-react';
import { AuthPage } from './components/AuthPage';
import { ConsolidatedOrderView } from './components/ConsolidatedOrderView';
import { DatabaseSpreadsheetView } from './components/DatabaseSpreadsheetView';
import { DiscountRulesView } from './components/DiscountRulesView';
import { GroupControlsBar } from './components/GroupControlsBar';
import { ActiveTab, Header } from './components/Header';
import { QuoteView } from './components/QuoteView';
import { ReportView } from './components/ReportView';
import { StationeryTable } from './components/StationeryTable';
import {
  buildItemsForLevel,
  compareItemNamesAlpha,
  DEFAULT_DISCOUNT_TIERS,
  GRADE_LEVEL_META,
} from './data/catalog';
import {
  auth,
  db,
  emailToSafeId,
  handleFirestoreError,
  OperationType,
  SUPER_ADMIN_EMAIL,
} from './lib/firebase';
import {
  DiscountConfig,
  GradeLevelKey,
  GradeList,
  SpreadsheetOrder,
  StationeryItem,
  UserAccount,
  UserInvite,
  UserRole,
} from './types/stationery';
import {
  buildShareableText,
  getEffectiveDiscountPercent,
} from './utils/calculations';
import {
  formatFirestoreActionError,
  sendListToOrdersDatabase,
  SendOrderResult,
} from './lib/orderSync';

const STORAGE_KEY = 'lista_coletiva_state_v2';
const THEME_KEY = 'lista_coletiva_theme';

interface PersistedState {
  lists: GradeList[];
  activeListId: string;
  discountConfig: DiscountConfig;
}

const ROLE_LABELS: Record<UserRole, string> = {
  admin_pleno: 'Administrador Pleno',
  admin_secundario: 'Administrador Secundário',
  usuario: 'Usuário',
};

function createInitialList(levelKey: GradeLevelKey, peopleCount = 10): GradeList {
  return {
    id: `list-${levelKey}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    levelKey,
    levelLabel: GRADE_LEVEL_META[levelKey].shortName,
    peopleCount,
    items: [],
  };
}

function getDefaultState(): PersistedState {
  const initialList = createInitialList('fund1', 10);
  return {
    lists: [initialList],
    activeListId: initialList.id,
    discountConfig: {
      mode: 'tiers',
      manualPercent: 15,
      tiers: DEFAULT_DISCOUNT_TIERS,
    },
  };
}

function loadLocalState(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return getDefaultState();
    const parsed = JSON.parse(raw) as PersistedState;
    if (!Array.isArray(parsed.lists) || parsed.lists.length === 0) {
      return getDefaultState();
    }
    return parsed;
  } catch {
    return getDefaultState();
  }
}

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [userAccount, setUserAccount] = useState<UserAccount | null>(null);
  const [orders, setOrders] = useState<SpreadsheetOrder[]>([]);
  const [allUsers, setAllUsers] = useState<UserAccount[]>([]);
  const [invites, setInvites] = useState<UserInvite[]>([]);

  const [state, setState] = useState<PersistedState>(() => loadLocalState());
  const [activeTab, setActiveTab] = useState<ActiveTab>('lists');
  const [copied, setCopied] = useState(false);
  const [verificationSent, setVerificationSent] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [syncDone, setSyncDone] = useState(false);
  const [appSyncError, setAppSyncError] = useState('');

  const workspaceLoadedRef = useRef(false);
  const lastSyncedWorkspaceJsonRef = useRef<string>('');
  const syncTimerRef = useRef<number | null>(null);
  const pendingLocalSyncRef = useRef(false);

  // Apply Light / Dark theme class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // Ignore
    }
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  // Auth listener & User profile bootstrap
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      if (!user) {
        setUserAccount(null);
        setOrders([]);
        setAllUsers([]);
        setInvites([]);
        setActiveTab('lists');
        setState(getDefaultState());
        workspaceLoadedRef.current = false;
        lastSyncedWorkspaceJsonRef.current = '';
        pendingLocalSyncRef.current = false;
        setAppSyncError('');
        if (window.location.pathname !== '/' || window.location.search || window.location.hash) {
          window.history.replaceState(null, '', '/');
        }
        setAuthReady(true);
        return;
      }

      const userRef = doc(db, 'users', user.uid);
      const isSuperAdmin =
        user.email?.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase() &&
        user.emailVerified;

      let pendingName = '';
      try {
        pendingName = sessionStorage.getItem('pending_signup_name') || '';
        sessionStorage.removeItem('pending_signup_name');
      } catch {
        // Ignore
      }

      try {
        const snap = await getDoc(userRef);
        if (!snap.exists()) {
          let assignedRole: UserRole = isSuperAdmin ? 'admin_pleno' : 'usuario';
          let assignedName =
            pendingName ||
            user.displayName ||
            user.email?.split('@')[0] ||
            'Usuário';

          // Check if pre-registered via /invites/{emailSafeId}
          if (!isSuperAdmin && user.email && user.emailVerified) {
            try {
              const inviteRef = doc(db, 'invites', emailToSafeId(user.email));
              const inviteSnap = await getDoc(inviteRef);
              if (inviteSnap.exists()) {
                const inv = inviteSnap.data() as UserInvite;
                if (inv.role === 'admin_secundario' || inv.role === 'usuario') {
                  assignedRole = inv.role;
                }
                if (inv.displayName) {
                  assignedName = inv.displayName;
                }
                await deleteDoc(inviteRef).catch(() => {});
              }
            } catch {
              // Non-blocking invite check
            }
          }

          const newAccount = {
            uid: user.uid,
            displayName: assignedName.slice(0, 100),
            email: (user.email || 'sem-email@local.com').slice(0, 150),
            role: assignedRole,
            active: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          await setDoc(userRef, newAccount);
        } else if (isSuperAdmin && snap.data()?.role !== 'admin_pleno') {
          await updateDoc(userRef, {
            role: 'admin_pleno',
            updatedAt: serverTimestamp(),
          });
        }
      } catch (err) {
        console.error('Erro ao inicializar perfil:', err);
        setAppSyncError(formatFirestoreActionError(err));
      }

      setAuthReady(true);
    });

    return () => unsubscribe();
  }, []);

  // Real-time listener for current user's profile
  useEffect(() => {
    if (!firebaseUser) return;
    const path = `users/${firebaseUser.uid}`;
    const unsub = onSnapshot(
      doc(db, 'users', firebaseUser.uid),
      (snap) => {
        if (snap.exists()) {
          setUserAccount(snap.data() as UserAccount);
        }
      },
      (err) => {
        handleFirestoreError(err, OperationType.GET, path);
      }
    );
    return () => unsub();
  }, [firebaseUser]);

  // Real-time listener for Spreadsheet Orders (role-scoped)
  useEffect(() => {
    if (!firebaseUser || !userAccount) return;

    const isAdmin =
      userAccount.role === 'admin_pleno' ||
      userAccount.role === 'admin_secundario';

    const ordersQuery = isAdmin
      ? query(collection(db, 'orders'), orderBy('createdAt', 'desc'))
      : query(
          collection(db, 'orders'),
          where('ownerId', '==', firebaseUser.uid)
        );

    const unsub = onSnapshot(
      ordersQuery,
      (snapshot) => {
        const rows = snapshot.docs
          .map((d) => d.data() as SpreadsheetOrder)
          .sort((a, b) => {
            const getMs = (ts: unknown): number => {
              if (ts && typeof ts === 'object' && 'toMillis' in ts && typeof (ts as { toMillis: () => number }).toMillis === 'function') {
                return (ts as { toMillis: () => number }).toMillis();
              }
              return 0;
            };
            return getMs(b.createdAt) - getMs(a.createdAt);
          });
        setOrders(rows);
      },
      (err) => {
        console.error('Erro ao carregar pedidos:', err);
        setAppSyncError(formatFirestoreActionError(err));
      }
    );

    return () => unsub();
  }, [firebaseUser, userAccount]);

  // Real-time listener for Users & Invites list (only when Admin)
  useEffect(() => {
    if (!firebaseUser || !userAccount) return;
    const isAdmin =
      userAccount.role === 'admin_pleno' ||
      userAccount.role === 'admin_secundario';

    if (!isAdmin) {
      setAllUsers([]);
      setInvites([]);
      return;
    }

    const usersQuery = query(collection(db, 'users'), orderBy('displayName', 'asc'));
    const unsubUsers = onSnapshot(
      usersQuery,
      (snapshot) => {
        const list = snapshot.docs.map((d) => d.data() as UserAccount);
        setAllUsers(list);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'users');
      }
    );

    const invitesQuery = query(collection(db, 'invites'), orderBy('displayName', 'asc'));
    const unsubInvites = onSnapshot(
      invitesQuery,
      (snapshot) => {
        const list = snapshot.docs.map((d) => d.data() as UserInvite);
        setInvites(list);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'invites');
      }
    );

    return () => {
      unsubUsers();
      unsubInvites();
    };
  }, [firebaseUser, userAccount]);

  const isSharedAdminWorkspace = Boolean(
    userAccount &&
      userAccount.active &&
      (userAccount.role === 'admin_pleno' ||
        userAccount.role === 'admin_secundario')
  );

  // Real-time listener for shared admin workspace OR user's personal workspace
  useEffect(() => {
    if (!firebaseUser || !userAccount) return;

    const wsPath = isSharedAdminWorkspace
      ? 'shared_workspaces/coletiva'
      : `workspaces/${firebaseUser.uid}`;
    const wsRef = isSharedAdminWorkspace
      ? doc(db, 'shared_workspaces', 'coletiva')
      : doc(db, 'workspaces', firebaseUser.uid);

    const unsub = onSnapshot(
      wsRef,
      async (wsSnap) => {
        if (wsSnap.exists()) {
          const data = wsSnap.data();
          if (Array.isArray(data.lists) && data.lists.length > 0 && data.discountConfig) {
            const incomingState: PersistedState = {
              lists: data.lists as GradeList[],
              activeListId: String(data.activeListId || data.lists[0].id),
              discountConfig: data.discountConfig as DiscountConfig,
            };
            const incomingJson = JSON.stringify(incomingState);
            if (
              !wsSnap.metadata.hasPendingWrites &&
              !pendingLocalSyncRef.current &&
              incomingJson !== lastSyncedWorkspaceJsonRef.current
            ) {
              lastSyncedWorkspaceJsonRef.current = incomingJson;
              setState(incomingState);
            }
          }
          workspaceLoadedRef.current = true;
          return;
        }

        // If shared admin workspace does not exist yet, seed once from personal workspace if present
        if (isSharedAdminWorkspace) {
          try {
            const personalSnap = await getDoc(doc(db, 'workspaces', firebaseUser.uid));
            if (personalSnap.exists()) {
              const pData = personalSnap.data();
              if (Array.isArray(pData.lists) && pData.lists.length > 0 && pData.discountConfig) {
                const seededState: PersistedState = {
                  lists: pData.lists as GradeList[],
                  activeListId: String(pData.activeListId || pData.lists[0].id),
                  discountConfig: pData.discountConfig as DiscountConfig,
                };
                lastSyncedWorkspaceJsonRef.current = JSON.stringify(seededState);
                setState(seededState);
                await setDoc(wsRef, {
                  id: 'coletiva',
                  updatedBy: firebaseUser.uid,
                  ...seededState,
                  updatedAt: serverTimestamp(),
                });
              }
            }
          } catch {
            // Non-blocking seed fallback
          }
        }

        workspaceLoadedRef.current = true;
      },
      (err) => {
        workspaceLoadedRef.current = true;
        console.error('Erro ao sincronizar workspace:', err);
        handleFirestoreError(err, OperationType.GET, wsPath);
      }
    );

    return () => unsub();
  }, [firebaseUser, userAccount, isSharedAdminWorkspace]);

  // Persist state locally + immediate real-time sync to Firestore workspace
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota errors
    }

    if (!firebaseUser || !userAccount || !workspaceLoadedRef.current) return;

    const boundedLists = state.lists.slice(0, 12).map((l) => ({
      ...l,
      levelLabel: l.levelLabel.trim().slice(0, 120) || GRADE_LEVEL_META[l.levelKey]?.shortName || 'Lista Escolar',
      items: l.items.slice(0, 100),
    }));

    const payloadState: PersistedState = {
      activeListId: state.activeListId || boundedLists[0]?.id || 'default',
      lists: boundedLists,
      discountConfig: state.discountConfig,
    };
    const payloadJson = JSON.stringify(payloadState);

    if (payloadJson === lastSyncedWorkspaceJsonRef.current) {
      return;
    }

    pendingLocalSyncRef.current = true;

    if (syncTimerRef.current) {
      window.clearTimeout(syncTimerRef.current);
    }

    syncTimerRef.current = window.setTimeout(() => {
      lastSyncedWorkspaceJsonRef.current = payloadJson;
      const writePromise = isSharedAdminWorkspace
        ? setDoc(doc(db, 'shared_workspaces', 'coletiva'), {
            id: 'coletiva',
            updatedBy: firebaseUser.uid,
            ...payloadState,
            updatedAt: serverTimestamp(),
          })
        : setDoc(doc(db, 'workspaces', firebaseUser.uid), {
            ownerId: firebaseUser.uid,
            ...payloadState,
            updatedAt: serverTimestamp(),
          });

      writePromise
        .catch((err) => {
          console.error('Erro ao sincronizar workspace:', err);
          setAppSyncError(formatFirestoreActionError(err));
        })
        .finally(() => {
          pendingLocalSyncRef.current = false;
        });
    }, 150);

    return () => {
      if (syncTimerRef.current) {
        window.clearTimeout(syncTimerRef.current);
      }
    };
  }, [state, firebaseUser, userAccount, isSharedAdminWorkspace]);

  const activeList = useMemo(
    () =>
      state.lists.find((l) => l.id === state.activeListId) ?? state.lists[0],
    [state.lists, state.activeListId]
  );

  const totalPeople = useMemo(
    () => state.lists.reduce((acc, l) => acc + l.peopleCount, 0),
    [state.lists]
  );

  const discountPercent = useMemo(
    () => getEffectiveDiscountPercent(totalPeople, state.discountConfig),
    [totalPeople, state.discountConfig]
  );

  const handleCopySummary = async () => {
    const text = buildShareableText(state.lists, discountPercent);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    }
  };

  const handleAddList = (levelKey: GradeLevelKey) => {
    const newList = createInitialList(levelKey, 5);
    setState((prev) => ({
      ...prev,
      lists: [...prev.lists, newList],
      activeListId: newList.id,
    }));
  };

  const handleRemoveList = (listId: string) => {
    setState((prev) => {
      if (prev.lists.length <= 1) return prev;
      const nextLists = prev.lists.filter((l) => l.id !== listId);
      const nextActive =
        prev.activeListId === listId ? nextLists[0].id : prev.activeListId;
      return {
        ...prev,
        lists: nextLists,
        activeListId: nextActive,
      };
    });
  };

  const handleChangeLevelKey = (
    listId: string,
    levelKey: GradeLevelKey
  ) => {
    setState((prev) => ({
      ...prev,
      lists: prev.lists.map((list) => {
        if (list.id !== listId) return list;
        const nextLabel = GRADE_LEVEL_META[levelKey].shortName;
        return {
          ...list,
          levelKey,
          levelLabel: nextLabel,
        };
      }),
    }));
  };

  const handleChangeLevelLabel = (listId: string, label: string) => {
    setState((prev) => ({
      ...prev,
      lists: prev.lists.map((l) =>
        l.id === listId ? { ...l, levelLabel: label } : l
      ),
    }));
  };

  const handleChangePeopleCount = (listId: string, count: number) => {
    setState((prev) => ({
      ...prev,
      lists: prev.lists.map((l) =>
        l.id === listId ? { ...l, peopleCount: count } : l
      ),
    }));
  };

  const handleUpdateItem = (
    listId: string,
    itemId: string,
    patch: Partial<StationeryItem>
  ) => {
    setState((prev) => ({
      ...prev,
      lists: prev.lists.map((list) => {
        if (list.id !== listId) return list;
        return {
          ...list,
          items: list.items.map((item) =>
            item.id === itemId ? { ...item, ...patch } : item
          ),
        };
      }),
    }));
  };

  const handleAddCustomItem = (
    listId: string,
    item: Omit<StationeryItem, 'id' | 'custom'>
  ) => {
    const newItem: StationeryItem = {
      ...item,
      id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      custom: true,
    };
    setState((prev) => ({
      ...prev,
      lists: prev.lists.map((list) => {
        if (list.id !== listId) return list;
        const nextItems = [...list.items, newItem].sort((a, b) =>
          compareItemNamesAlpha(a.name, b.name)
        );
        return { ...list, items: nextItems };
      }),
    }));
  };

  const handleDeleteItem = (listId: string, itemId: string) => {
    setState((prev) => ({
      ...prev,
      lists: prev.lists.map((list) =>
        list.id === listId
          ? { ...list, items: list.items.filter((i) => i.id !== itemId) }
          : list
      ),
    }));
  };

  const handleLoadLevelSuggestions = (listId: string) => {
    setState((prev) => ({
      ...prev,
      lists: prev.lists.map((list) => {
        if (list.id !== listId) return list;
        const suggested = buildItemsForLevel(list.levelKey).filter(
          (i) => i.quantityPerChild > 0
        );
        const existingNames = new Set(
          list.items.map((i) => i.name.trim().toLowerCase())
        );
        const toAppend = suggested.filter(
          (i) => !existingNames.has(i.name.trim().toLowerCase())
        );
        const merged = [...list.items, ...toAppend].sort((a, b) =>
          compareItemNamesAlpha(a.name, b.name)
        );
        return {
          ...list,
          items: merged,
        };
      }),
    }));
  };

  const handleClearList = (listId: string) => {
    setState((prev) => ({
      ...prev,
      lists: prev.lists.map((list) =>
        list.id === listId ? { ...list, items: [] } : list
      ),
    }));
  };

  const handleResetAllApp = () => {
    const fresh = getDefaultState();
    setState(fresh);
    setActiveTab('lists');
  };

  const handleRefreshVerification = async () => {
    if (!firebaseUser) return;
    await firebaseUser.reload();
    await firebaseUser.getIdToken(true);
    if (
      firebaseUser.email?.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase() &&
      firebaseUser.emailVerified
    ) {
      window.location.reload();
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 text-sm">
        Carregando ambiente...
      </div>
    );
  }

  if (!firebaseUser) {
    return <AuthPage theme={theme} onToggleTheme={toggleTheme} />;
  }

  const effectiveAccount: UserAccount = userAccount ?? {
    uid: firebaseUser.uid,
    displayName: firebaseUser.displayName || firebaseUser.email?.split('@')[0] || 'Usuário',
    email: firebaseUser.email || '',
    role:
      firebaseUser.email?.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase() &&
      firebaseUser.emailVerified
        ? 'admin_pleno'
        : 'usuario',
    active: true,
  };

  const needsAdminVerification =
    firebaseUser.email?.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase() &&
    !firebaseUser.emailVerified;

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <Header
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onCopySummary={handleCopySummary}
        copied={copied}
      />

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-8 space-y-6">
        {/* Workspace Utility Bar: Account Info, Role, Light/Dark Toggle, Logout */}
        <div className="flex flex-col gap-3 border-b border-slate-200 dark:border-slate-800 pb-4 sm:flex-row sm:items-center sm:justify-between no-print">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              {effectiveAccount.displayName}
            </span>
            <span aria-hidden="true">·</span>
            <span>{effectiveAccount.email}</span>
            <span aria-hidden="true">·</span>
            <span className="font-semibold text-blue-700 dark:text-blue-400">
              {ROLE_LABELS[effectiveAccount.role]}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              disabled={syncingNow}
              onClick={async () => {
                if (!firebaseUser || !userAccount) return;
                setSyncingNow(true);
                setSyncDone(false);
                try {
                  const wsRef = isSharedAdminWorkspace
                    ? doc(db, 'shared_workspaces', 'coletiva')
                    : doc(db, 'workspaces', firebaseUser.uid);
                  const wsSnap = await getDocFromServer(wsRef);
                  if (wsSnap.exists()) {
                    const data = wsSnap.data();
                    if (Array.isArray(data.lists) && data.lists.length > 0 && data.discountConfig) {
                      const incomingState: PersistedState = {
                        lists: data.lists as GradeList[],
                        activeListId: String(data.activeListId || data.lists[0].id),
                        discountConfig: data.discountConfig as DiscountConfig,
                      };
                      lastSyncedWorkspaceJsonRef.current = JSON.stringify(incomingState);
                      setState(incomingState);
                    }
                  }

                  const isAdmin =
                    userAccount.role === 'admin_pleno' ||
                    userAccount.role === 'admin_secundario';
                  const ordersQuery = isAdmin
                    ? query(collection(db, 'orders'), orderBy('createdAt', 'desc'))
                    : query(
                        collection(db, 'orders'),
                        where('ownerId', '==', firebaseUser.uid)
                      );
                  const ordersSnap = await getDocsFromServer(ordersQuery);
                  const rows = ordersSnap.docs
                    .map((d) => d.data() as SpreadsheetOrder)
                    .sort((a, b) => {
                      const getMs = (ts: unknown): number => {
                        if (ts && typeof ts === 'object' && 'toMillis' in ts && typeof (ts as { toMillis: () => number }).toMillis === 'function') {
                          return (ts as { toMillis: () => number }).toMillis();
                        }
                        return 0;
                      };
                      return getMs(b.createdAt) - getMs(a.createdAt);
                    });
                  setOrders(rows);
                  setSyncDone(true);
                  setTimeout(() => setSyncDone(false), 2500);
                } catch (err) {
                  console.error('Erro ao sincronizar manualmente:', err);
                } finally {
                  setSyncingNow(false);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 transition-colors hover:bg-emerald-100 dark:hover:bg-emerald-900/50 disabled:opacity-60 whitespace-nowrap"
            >
              {syncDone ? (
                <>
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sincronizado</span>
                </>
              ) : (
                <>
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${syncingNow ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{syncingNow ? 'Sincronizando...' : 'Sincronizar agora'}</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={
                theme === 'dark' ? 'Mudar para modo claro' : 'Mudar para modo escuro'
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                  <span>Tema Claro</span>
                </>
              ) : (
                <>
                  <Moon className="h-3.5 w-3.5 text-slate-600" aria-hidden="true" />
                  <span>Tema Escuro</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => signOut(auth)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors hover:border-red-200 dark:hover:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-600 dark:hover:text-red-400 whitespace-nowrap"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Sair</span>
            </button>
          </div>
        </div>

        {/* Sync/Database Alert Banner */}
        {appSyncError && (
          <div
            role="alert"
            className="flex flex-col gap-2 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-3.5 text-xs text-red-800 dark:text-red-300 sm:flex-row sm:items-center sm:justify-between"
          >
            <span>{appSyncError}</span>
            <button
              type="button"
              onClick={() => setAppSyncError('')}
              className="self-start sm:self-auto font-semibold underline hover:no-underline shrink-0"
            >
              Fechar aviso
            </button>
          </div>
        )}

        {/* Super Admin Email Verification Helper Banner */}
        {needsAdminVerification && (
          <div className="flex flex-col gap-3 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 p-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs sm:text-sm text-amber-900 dark:text-amber-200">
              Confirme o e-mail <strong>{SUPER_ADMIN_EMAIL}</strong> (ou entre com Google) para ativar todas as permissões de <strong>Administrador Pleno</strong> na planilha.
            </p>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={async () => {
                  try {
                    await sendEmailVerification(firebaseUser);
                    setVerificationSent(true);
                  } catch {
                    // Ignore rate limit
                  }
                }}
                className="rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                {verificationSent ? 'Link reenviado' : 'Reenviar verificação'}
              </button>
              <button
                type="button"
                onClick={handleRefreshVerification}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800 whitespace-nowrap"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Já confirmei</span>
              </button>
            </div>
          </div>
        )}

        {activeTab === 'lists' && (
          <>
            <div className="max-w-3xl">
              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100 text-balance">
                Organizador de Compras Coletivas Escolares
              </h1>
              <p className="mt-1.5 text-sm sm:text-base text-slate-600 dark:text-slate-400">
                Defina o nível escolar da criança, edite quantidades, marcas e preços unitários, e agrupe famílias para calcular o desconto em volume.
              </p>
            </div>

            <GroupControlsBar
              lists={state.lists}
              activeListId={activeList.id}
              discountPercent={discountPercent}
              discountConfig={state.discountConfig}
              onSelectList={(id) =>
                setState((prev) => ({ ...prev, activeListId: id }))
              }
              onAddList={handleAddList}
              onRemoveList={handleRemoveList}
              onChangeLevelKey={handleChangeLevelKey}
              onChangeLevelLabel={handleChangeLevelLabel}
              onChangePeopleCount={handleChangePeopleCount}
              onOpenDiscounts={() => setActiveTab('discounts')}
            />

            <StationeryTable
              list={activeList}
              discountPercent={discountPercent}
              onUpdateItem={handleUpdateItem}
              onAddCustomItem={handleAddCustomItem}
              onDeleteItem={handleDeleteItem}
              onLoadLevelSuggestions={handleLoadLevelSuggestions}
              onClearList={handleClearList}
              onSendOrderToSpreadsheet={(): Promise<SendOrderResult> =>
                sendListToOrdersDatabase({
                  currentUser: effectiveAccount,
                  activeList,
                  discountPercent,
                  orders,
                })
              }
              onOpenSpreadsheet={() => setActiveTab('database')}
            />
          </>
        )}

        {activeTab === 'consolidated' && (
          <ConsolidatedOrderView
            lists={state.lists}
            discountPercent={discountPercent}
            onCopySummary={handleCopySummary}
            copied={copied}
            onBackToLists={() => setActiveTab('lists')}
          />
        )}

        {activeTab === 'report' && (
          <ReportView
            lists={state.lists}
            discountPercent={discountPercent}
          />
        )}

        {activeTab === 'quote' && (
          <QuoteView
            orders={orders}
            lists={state.lists}
            discountPercent={discountPercent}
          />
        )}

        {activeTab === 'database' && (
          <DatabaseSpreadsheetView
            currentUser={effectiveAccount}
            orders={orders}
            users={allUsers}
            invites={invites}
            activeList={activeList}
            discountPercent={discountPercent}
          />
        )}

        {activeTab === 'discounts' && (
          <DiscountRulesView
            discountConfig={state.discountConfig}
            totalPeople={totalPeople}
            activeList={activeList}
            onChangeDiscountConfig={(next) =>
              setState((prev) => ({ ...prev, discountConfig: next }))
            }
          />
        )}
      </main>

      <footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 no-print">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-5 text-xs text-slate-500 dark:text-slate-400 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <p>
            Lista Coletiva · Dados sincronizados em nuvem e salvos automaticamente.
          </p>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setActiveTab('database')}
              className="font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100"
            >
              Abrir planilha do banco de dados
            </button>
            <button
              type="button"
              onClick={handleResetAllApp}
              className="font-medium text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400"
            >
              Reiniciar listas padrão
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
