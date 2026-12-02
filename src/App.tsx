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
  sendAllFilledListsToOrdersDatabase,
  sendListToOrdersDatabase,
  SendOrderResult,
  withTimeout,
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

function mergeAdminTemplateWithUserWorkspace(
  adminTemplate: PersistedState,
  userWorkspace: PersistedState | null
): PersistedState {
  const userListById = new Map<string, GradeList>();
  if (userWorkspace && Array.isArray(userWorkspace.lists)) {
    for (const ul of userWorkspace.lists) {
      userListById.set(ul.id, ul);
    }
  }

  const mergedLists: GradeList[] = adminTemplate.lists.map((adminList) => {
    const userList = userListById.get(adminList.id);
    if (!userList) {
      return {
        ...adminList,
        items: Array.isArray(adminList.items) ? adminList.items : [],
      };
    }

    return {
      id: adminList.id,
      levelKey: adminList.levelKey,
      levelLabel: adminList.levelLabel,
      peopleCount:
        typeof userList.peopleCount === 'number' &&
        Number.isFinite(userList.peopleCount) &&
        userList.peopleCount >= 1
          ? Math.min(999, Math.round(userList.peopleCount))
          : adminList.peopleCount,
      items: Array.isArray(userList.items)
        ? userList.items
        : Array.isArray(adminList.items)
        ? adminList.items
        : [],
    };
  });

  const candidateActiveId =
    userWorkspace?.activeListId || adminTemplate.activeListId;
  const activeListId = mergedLists.some((l) => l.id === candidateActiveId)
    ? candidateActiveId
    : mergedLists[0]?.id || 'default';

  return {
    lists: mergedLists,
    activeListId,
    discountConfig: adminTemplate.discountConfig,
  };
}

function sortOrdersByCreatedDesc(rows: SpreadsheetOrder[]): SpreadsheetOrder[] {
  const getMs = (ts: unknown): number => {
    if (
      ts &&
      typeof ts === 'object' &&
      'toMillis' in ts &&
      typeof (ts as { toMillis: () => number }).toMillis === 'function'
    ) {
      return (ts as { toMillis: () => number }).toMillis();
    }
    return 0;
  };
  return [...rows].sort((a, b) => getMs(b.createdAt) - getMs(a.createdAt));
}

function getOrdersSignature(rows: SpreadsheetOrder[]): string {
  const getMs = (ts: unknown): number => {
    if (
      ts &&
      typeof ts === 'object' &&
      'toMillis' in ts &&
      typeof (ts as { toMillis: () => number }).toMillis === 'function'
    ) {
      return (ts as { toMillis: () => number }).toMillis();
    }
    return 0;
  };
  return rows
    .map((o) =>
      [
        o.id,
        o.ownerId,
        o.ownerName,
        o.levelKey,
        o.levelLabel,
        o.peopleCount,
        o.itemsCount,
        o.unitsCount,
        o.finalTotalPrice,
        o.status,
        o.notes,
        o.itemsSummary.length,
        getMs(o.updatedAt),
        Array.isArray(o.levels) ? o.levels.length : 0,
      ].join(':')
    )
    .join('|');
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
  const adminTemplateRef = useRef<PersistedState | null>(null);
  const userWorkspaceRef = useRef<PersistedState | null>(null);
  const lastOrdersSignatureRef = useRef<string>('');
  const stateRef = useRef<PersistedState>(state);
  stateRef.current = state;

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
        adminTemplateRef.current = null;
        userWorkspaceRef.current = null;
        lastOrdersSignatureRef.current = '';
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
        const snap = await withTimeout(getDocFromServer(userRef), 4000).catch(() =>
          withTimeout(getDoc(userRef), 3000)
        );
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

          const cleanName = assignedName.trim().slice(0, 100) || 'Usuário';

          const newAccount = {
            uid: user.uid,
            displayName: cleanName,
            email: (user.email || 'sem-email@local.com').slice(0, 150),
            role: assignedRole,
            active: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          await setDoc(userRef, newAccount);
          setUserAccount({
            uid: user.uid,
            displayName: cleanName,
            email: newAccount.email,
            role: assignedRole,
            active: true,
          });
        } else {
          const existingAccount = snap.data() as UserAccount;
          if (isSuperAdmin && existingAccount.role !== 'admin_pleno') {
            await updateDoc(userRef, {
              role: 'admin_pleno',
              updatedAt: serverTimestamp(),
            });
            setUserAccount({ ...existingAccount, role: 'admin_pleno' });
          } else {
            setUserAccount(existingAccount);
          }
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
          const incoming = snap.data() as UserAccount;
          setUserAccount((prev) => {
            if (
              prev &&
              prev.uid === incoming.uid &&
              prev.displayName === incoming.displayName &&
              prev.email === incoming.email &&
              prev.role === incoming.role &&
              prev.active === incoming.active
            ) {
              return prev;
            }
            return incoming;
          });
        }
      },
      (err) => {
        handleFirestoreError(err, OperationType.GET, path);
      }
    );
    return () => unsub();
  }, [firebaseUser]);

  // Real-time listener for Spreadsheet Orders (role-scoped + active server refresh)
  const accountRole = userAccount?.role;
  const accountActive = userAccount?.active;

  useEffect(() => {
    if (!firebaseUser || !accountRole) return;

    const isAdmin =
      accountActive !== false &&
      (accountRole === 'admin_pleno' || accountRole === 'admin_secundario');

    const ordersQuery = isAdmin
      ? query(collection(db, 'orders'))
      : query(
          collection(db, 'orders'),
          where('ownerId', '==', firebaseUser.uid)
        );

    const applyOrderRows = (rawRows: SpreadsheetOrder[]) => {
      const sorted = sortOrdersByCreatedDesc(rawRows);
      const sig = getOrdersSignature(sorted);
      if (sig !== lastOrdersSignatureRef.current) {
        lastOrdersSignatureRef.current = sig;
        setOrders(sorted);
      }
    };

    const unsub = onSnapshot(
      ordersQuery,
      (snapshot) => {
        applyOrderRows(snapshot.docs.map((d) => d.data() as SpreadsheetOrder));
      },
      (err) => {
        console.error('Erro ao carregar pedidos:', err);
        setAppSyncError(formatFirestoreActionError(err));
      }
    );

    let refreshingOrders = false;
    const refreshOrdersFromServer = () => {
      if (document.visibilityState === 'hidden' || refreshingOrders) return;
      refreshingOrders = true;
      getDocsFromServer(ordersQuery)
        .then((snapshot) => {
          applyOrderRows(snapshot.docs.map((d) => d.data() as SpreadsheetOrder));
        })
        .catch(() => {
          // Non-blocking background refresh
        })
        .finally(() => {
          refreshingOrders = false;
        });
    };

    const intervalId = window.setInterval(refreshOrdersFromServer, 10000);
    window.addEventListener('online', refreshOrdersFromServer);
    window.addEventListener('focus', refreshOrdersFromServer);
    document.addEventListener('visibilitychange', refreshOrdersFromServer);

    return () => {
      unsub();
      window.clearInterval(intervalId);
      window.removeEventListener('online', refreshOrdersFromServer);
      window.removeEventListener('focus', refreshOrdersFromServer);
      document.removeEventListener('visibilitychange', refreshOrdersFromServer);
    };
  }, [firebaseUser?.uid, accountRole, accountActive]);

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
  }, [firebaseUser?.uid, accountRole, accountActive]);

  const isSharedAdminWorkspace = Boolean(
    accountActive &&
      (accountRole === 'admin_pleno' ||
        accountRole === 'admin_secundario')
  );

  // Real-time listener for shared admin workspace (admin read/write) OR admin-template + user personal workspace (regular user)
  useEffect(() => {
    if (!firebaseUser || !accountRole) return;

    const sharedRef = doc(db, 'shared_workspaces', 'coletiva');

    if (isSharedAdminWorkspace) {
      const wsPath = 'shared_workspaces/coletiva';
      const unsub = onSnapshot(
        sharedRef,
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
                await setDoc(sharedRef, {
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

          workspaceLoadedRef.current = true;
        },
        (err) => {
          workspaceLoadedRef.current = true;
          console.error('Erro ao sincronizar workspace:', err);
          handleFirestoreError(err, OperationType.GET, wsPath);
        }
      );

      let refreshingShared = false;
      const refreshSharedFromServer = () => {
        if (document.visibilityState === 'hidden' || pendingLocalSyncRef.current || refreshingShared) return;
        refreshingShared = true;
        getDocFromServer(sharedRef)
          .then((wsSnap) => {
            if (!wsSnap.exists() || pendingLocalSyncRef.current) return;
            const data = wsSnap.data();
            if (Array.isArray(data.lists) && data.lists.length > 0 && data.discountConfig) {
              const incomingState: PersistedState = {
                lists: data.lists as GradeList[],
                activeListId: String(data.activeListId || data.lists[0].id),
                discountConfig: data.discountConfig as DiscountConfig,
              };
              const incomingJson = JSON.stringify(incomingState);
              if (incomingJson !== lastSyncedWorkspaceJsonRef.current) {
                lastSyncedWorkspaceJsonRef.current = incomingJson;
                setState(incomingState);
              }
            }
          })
          .catch(() => {
            // Non-blocking background refresh
          })
          .finally(() => {
            refreshingShared = false;
          });
      };

      const sharedInterval = window.setInterval(refreshSharedFromServer, 15000);
      window.addEventListener('online', refreshSharedFromServer);
      window.addEventListener('focus', refreshSharedFromServer);
      document.addEventListener('visibilitychange', refreshSharedFromServer);

      return () => {
        unsub();
        window.clearInterval(sharedInterval);
        window.removeEventListener('online', refreshSharedFromServer);
        window.removeEventListener('focus', refreshSharedFromServer);
        document.removeEventListener('visibilitychange', refreshSharedFromServer);
      };
    }

    // Regular user: subscribe read-only to shared_workspaces/coletiva (admin-defined classes)
    // AND to personal workspaces/{uid} (their own item quantities & peopleCount per admin class).
    let adminLoaded = false;
    let userWsLoaded = false;
    workspaceLoadedRef.current = false;
    adminTemplateRef.current = null;
    userWorkspaceRef.current = null;

    const applyMergedState = () => {
      if (!adminLoaded || !userWsLoaded) return;

      const baseAdmin = adminTemplateRef.current ?? getDefaultState();
      const overlayUser = pendingLocalSyncRef.current
        ? stateRef.current
        : userWorkspaceRef.current;
      const merged = mergeAdminTemplateWithUserWorkspace(baseAdmin, overlayUser);
      const mergedJson = JSON.stringify(merged);

      if (mergedJson !== lastSyncedWorkspaceJsonRef.current) {
        if (!pendingLocalSyncRef.current) {
          lastSyncedWorkspaceJsonRef.current = mergedJson;
        }
        setState(merged);
      }
      workspaceLoadedRef.current = true;
    };

    const unsubShared = onSnapshot(
      sharedRef,
      (sharedSnap) => {
        if (sharedSnap.exists()) {
          const data = sharedSnap.data();
          if (Array.isArray(data.lists) && data.lists.length > 0 && data.discountConfig) {
            adminTemplateRef.current = {
              lists: data.lists as GradeList[],
              activeListId: String(data.activeListId || data.lists[0].id),
              discountConfig: data.discountConfig as DiscountConfig,
            };
          } else {
            adminTemplateRef.current = null;
          }
        } else {
          adminTemplateRef.current = null;
        }
        adminLoaded = true;
        applyMergedState();
      },
      (err) => {
        console.error('Erro ao carregar níveis definidos pelo administrador:', err);
        setAppSyncError(formatFirestoreActionError(err));
        adminLoaded = true;
        applyMergedState();
      }
    );

    const personalPath = `workspaces/${firebaseUser.uid}`;
    const personalRef = doc(db, 'workspaces', firebaseUser.uid);
    const unsubPersonal = onSnapshot(
      personalRef,
      (wsSnap) => {
        if (!wsSnap.metadata.hasPendingWrites && !pendingLocalSyncRef.current) {
          if (wsSnap.exists()) {
            const data = wsSnap.data();
            if (Array.isArray(data.lists) && data.lists.length > 0 && data.discountConfig) {
              userWorkspaceRef.current = {
                lists: data.lists as GradeList[],
                activeListId: String(data.activeListId || data.lists[0].id),
                discountConfig: data.discountConfig as DiscountConfig,
              };
            } else {
              userWorkspaceRef.current = null;
            }
          } else {
            userWorkspaceRef.current = null;
          }
        }
        userWsLoaded = true;
        applyMergedState();
      },
      (err) => {
        userWsLoaded = true;
        console.error('Erro ao sincronizar workspace pessoal:', err);
        handleFirestoreError(err, OperationType.GET, personalPath);
      }
    );

    let refreshingTemplate = false;
    const refreshAdminTemplateFromServer = () => {
      if (document.visibilityState === 'hidden' || refreshingTemplate) return;
      refreshingTemplate = true;
      getDocFromServer(sharedRef)
        .then((sharedSnap) => {
          if (sharedSnap.exists()) {
            const data = sharedSnap.data();
            if (Array.isArray(data.lists) && data.lists.length > 0 && data.discountConfig) {
              adminTemplateRef.current = {
                lists: data.lists as GradeList[],
                activeListId: String(data.activeListId || data.lists[0].id),
                discountConfig: data.discountConfig as DiscountConfig,
              };
              applyMergedState();
            }
          }
        })
        .catch(() => {
          // Non-blocking background refresh
        })
        .finally(() => {
          refreshingTemplate = false;
        });
    };

    const templateInterval = window.setInterval(refreshAdminTemplateFromServer, 15000);
    window.addEventListener('online', refreshAdminTemplateFromServer);
    window.addEventListener('focus', refreshAdminTemplateFromServer);
    document.addEventListener('visibilitychange', refreshAdminTemplateFromServer);

    return () => {
      unsubShared();
      unsubPersonal();
      window.clearInterval(templateInterval);
      window.removeEventListener('online', refreshAdminTemplateFromServer);
      window.removeEventListener('focus', refreshAdminTemplateFromServer);
      document.removeEventListener('visibilitychange', refreshAdminTemplateFromServer);
    };
  }, [firebaseUser?.uid, accountRole, isSharedAdminWorkspace]);

  // Persist state locally + immediate real-time sync to Firestore workspace
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota errors
    }

    if (!firebaseUser || !userAccount || !workspaceLoadedRef.current) return;

    const boundedLists = state.lists.slice(0, 25).map((l) => ({
      ...l,
      levelLabel:
        l.levelLabel.trim().slice(0, 120) ||
        GRADE_LEVEL_META[l.levelKey]?.shortName ||
        'Lista Escolar',
      items: l.items.slice(0, 500),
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
    if (!isSharedAdminWorkspace) {
      userWorkspaceRef.current = payloadState;
    }

    if (syncTimerRef.current) {
      window.clearTimeout(syncTimerRef.current);
    }

    syncTimerRef.current = window.setTimeout(() => {
      lastSyncedWorkspaceJsonRef.current = payloadJson;
      if (!isSharedAdminWorkspace) {
        userWorkspaceRef.current = payloadState;
      }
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
    if (!isSharedAdminWorkspace) return;
    const newList = createInitialList(levelKey, 5);
    setState((prev) => ({
      ...prev,
      lists: [...prev.lists, newList],
      activeListId: newList.id,
    }));
  };

  const handleRemoveList = (listId: string) => {
    if (!isSharedAdminWorkspace) return;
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
    if (!isSharedAdminWorkspace) return;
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
    if (!isSharedAdminWorkspace) return;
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

  const handleAddMultipleItems = (
    listId: string,
    items: Omit<StationeryItem, 'id' | 'custom'>[]
  ) => {
    if (items.length === 0) return;
    const baseTs = Date.now();
    const created: StationeryItem[] = items.map((item, idx) => ({
      ...item,
      id: `custom-${baseTs}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      custom: true,
    }));
    setState((prev) => ({
      ...prev,
      lists: prev.lists.map((list) => {
        if (list.id !== listId) return list;
        const nextItems = [...list.items, ...created].sort((a, b) =>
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
    if (!isSharedAdminWorkspace) return;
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

  const isAdminUser =
    effectiveAccount.active &&
    (effectiveAccount.role === 'admin_pleno' ||
      effectiveAccount.role === 'admin_secundario');

  const resolvedTab: ActiveTab =
    !isAdminUser &&
    activeTab !== 'lists' &&
    activeTab !== 'database'
      ? 'lists'
      : activeTab;

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <Header
        activeTab={resolvedTab}
        onTabChange={setActiveTab}
        onCopySummary={handleCopySummary}
        copied={copied}
        isAdmin={isAdminUser}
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
                if (!firebaseUser) return;
                setSyncingNow(true);
                setSyncDone(false);
                try {
                  const userSnap = await withTimeout(
                    getDocFromServer(doc(db, 'users', firebaseUser.uid)),
                    8000
                  ).catch(() => null);
                  const latestAccount = userSnap?.exists()
                    ? (userSnap.data() as UserAccount)
                    : effectiveAccount;
                  if (userSnap?.exists()) {
                    setUserAccount(latestAccount);
                  }

                  const adminScope =
                    latestAccount.active &&
                    (latestAccount.role === 'admin_pleno' ||
                      latestAccount.role === 'admin_secundario');

                  if (adminScope) {
                    const wsSnap = await withTimeout(
                      getDocFromServer(doc(db, 'shared_workspaces', 'coletiva')),
                      8000,
                      'Tempo esgotado ao sincronizar a lista compartilhada.'
                    );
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
                  } else {
                    const [sharedSnap, personalSnap] = await withTimeout(
                      Promise.all([
                        getDocFromServer(doc(db, 'shared_workspaces', 'coletiva')),
                        getDocFromServer(doc(db, 'workspaces', firebaseUser.uid)),
                      ]),
                      8000,
                      'Tempo esgotado ao sincronizar suas listas com o servidor.'
                    );

                    let adminTemplate: PersistedState | null = null;
                    if (sharedSnap.exists()) {
                      const sData = sharedSnap.data();
                      if (Array.isArray(sData.lists) && sData.lists.length > 0 && sData.discountConfig) {
                        adminTemplate = {
                          lists: sData.lists as GradeList[],
                          activeListId: String(sData.activeListId || sData.lists[0].id),
                          discountConfig: sData.discountConfig as DiscountConfig,
                        };
                      }
                    }

                    let personalWs: PersistedState | null = null;
                    if (personalSnap.exists()) {
                      const pData = personalSnap.data();
                      if (Array.isArray(pData.lists) && pData.lists.length > 0 && pData.discountConfig) {
                        personalWs = {
                          lists: pData.lists as GradeList[],
                          activeListId: String(pData.activeListId || pData.lists[0].id),
                          discountConfig: pData.discountConfig as DiscountConfig,
                        };
                      }
                    }

                    adminTemplateRef.current = adminTemplate;
                    userWorkspaceRef.current = personalWs;
                    const merged = mergeAdminTemplateWithUserWorkspace(
                      adminTemplate ?? getDefaultState(),
                      personalWs
                    );
                    lastSyncedWorkspaceJsonRef.current = JSON.stringify(merged);
                    setState(merged);
                  }

                  const ordersQuery = adminScope
                    ? query(collection(db, 'orders'))
                    : query(
                        collection(db, 'orders'),
                        where('ownerId', '==', firebaseUser.uid)
                      );
                  const ordersSnap = await withTimeout(
                    getDocsFromServer(ordersQuery),
                    8000,
                    'Tempo esgotado ao buscar pedidos no servidor.'
                  );
                  const rows = sortOrdersByCreatedDesc(
                    ordersSnap.docs.map((d) => d.data() as SpreadsheetOrder)
                  );
                  lastOrdersSignatureRef.current = getOrdersSignature(rows);
                  setOrders(rows);
                  setSyncDone(true);
                  setTimeout(() => setSyncDone(false), 2500);
                } catch (err) {
                  console.error('Erro ao sincronizar manualmente:', err);
                  setAppSyncError(formatFirestoreActionError(err));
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

        {resolvedTab === 'lists' && (
          <>
            <div className="max-w-3xl">
              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100 text-balance">
                Organizador de Compras Coletivas Escolares
              </h1>
              <p className="mt-1.5 text-sm sm:text-base text-slate-600 dark:text-slate-400">
                {isAdminUser
                  ? 'Defina o nível escolar da criança, edite quantidades, marcas e preços unitários, e agrupe famílias para calcular o desconto em volume.'
                  : 'Selecione uma das turmas definidas pelo administrador, preencha os itens da sua lista e envie seu pedido para a planilha.'}
              </p>
            </div>

            <GroupControlsBar
              lists={state.lists}
              activeListId={activeList.id}
              discountPercent={discountPercent}
              discountConfig={state.discountConfig}
              isAdmin={isAdminUser}
              onSelectList={(id) =>
                setState((prev) => ({ ...prev, activeListId: id }))
              }
              onAddList={handleAddList}
              onRemoveList={handleRemoveList}
              onChangeLevelKey={handleChangeLevelKey}
              onChangeLevelLabel={handleChangeLevelLabel}
              onChangePeopleCount={handleChangePeopleCount}
              onOpenDiscounts={isAdminUser ? () => setActiveTab('discounts') : undefined}
            />

            <StationeryTable
              list={activeList}
              allLists={state.lists}
              orders={orders}
              discountPercent={discountPercent}
              onUpdateItem={handleUpdateItem}
              onAddCustomItem={handleAddCustomItem}
              onAddMultipleItems={handleAddMultipleItems}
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
              onSendAllOrdersToSpreadsheet={(): Promise<SendOrderResult> =>
                sendAllFilledListsToOrdersDatabase({
                  currentUser: effectiveAccount,
                  lists: state.lists,
                  discountPercent,
                  orders,
                })
              }
              onOpenSpreadsheet={() => setActiveTab('database')}
            />
          </>
        )}

        {resolvedTab === 'consolidated' && isAdminUser && (
          <ConsolidatedOrderView
            lists={state.lists}
            orders={orders}
            discountPercent={discountPercent}
            onCopySummary={handleCopySummary}
            copied={copied}
            onBackToLists={() => setActiveTab('lists')}
          />
        )}

        {resolvedTab === 'report' && isAdminUser && (
          <ReportView
            lists={state.lists}
            orders={orders}
            discountPercent={discountPercent}
          />
        )}

        {resolvedTab === 'quote' && isAdminUser && (
          <QuoteView
            orders={orders}
            lists={state.lists}
            discountPercent={discountPercent}
          />
        )}

        {resolvedTab === 'database' && (
          <DatabaseSpreadsheetView
            currentUser={effectiveAccount}
            orders={orders}
            users={allUsers}
            invites={invites}
            activeList={activeList}
            allLists={state.lists}
            discountPercent={discountPercent}
            onSendAllOrdersToSpreadsheet={(): Promise<SendOrderResult> =>
              sendAllFilledListsToOrdersDatabase({
                currentUser: effectiveAccount,
                lists: state.lists,
                discountPercent,
                orders,
              })
            }
          />
        )}

        {resolvedTab === 'discounts' && isAdminUser && (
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
              {isAdminUser ? 'Abrir planilha do banco de dados' : 'Abrir meus pedidos'}
            </button>
            {isAdminUser && (
              <button
                type="button"
                onClick={handleResetAllApp}
                className="font-medium text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400"
              >
                Reiniciar listas padrão
              </button>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
