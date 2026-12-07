import { useEffect, useMemo, useRef, useState } from 'react';
import {
  User,
  onAuthStateChanged,
  sendEmailVerification,
  signOut,
} from 'firebase/auth';
import {
  collection,
  doc,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import {
  collection as liteCollection,
  deleteDoc as liteDeleteDoc,
  doc as liteDoc,
  getDoc as liteGetDoc,
  getDocs as liteGetDocs,
  query as liteQuery,
  serverTimestamp as liteServerTimestamp,
  setDoc as liteSetDoc,
  updateDoc as liteUpdateDoc,
  where as liteWhere,
} from 'firebase/firestore/lite';
import { Check, LogOut, Moon, RefreshCw, Sun } from 'lucide-react';
import { AdminLiveMasterListsPanel } from './components/AdminLiveMasterListsPanel';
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
  liteDb,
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
  deleteAssembledLevelFromOrders,
  formatFirestoreActionError,
  sendAllFilledListsToOrdersDatabase,
  sendListToOrdersDatabase,
  SendOrderResult,
  withTimeout,
} from './lib/orderSync';
import {
  buildAdminMasterPurchaseData,
  buildPurchaseOrderShareText,
  MasterPurchaseItem,
} from './utils/orderAggregation';
import {
  bootstrapSupabase,
  clearSupabaseSession,
  fetchSupabaseOrders,
  fetchSupabaseStatus,
  getSupabaseSession,
  isSupabaseBackendReady,
  migrateToSupabase,
  onSupabaseSessionChange,
  saveSupabaseWorkspace,
  setSupabaseBackendReady,
  SupabaseAuthSession,
} from './lib/supabaseClient';
import { SupabaseStatusResponse } from './lib/supabaseSchema';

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
  const predefinedItems = buildItemsForLevel(levelKey).filter(
    (i) => i.quantityPerChild > 0
  );
  return {
    id: `list-${levelKey}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    levelKey,
    levelLabel: GRADE_LEVEL_META[levelKey].shortName,
    peopleCount,
    items: predefinedItems,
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
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  const globalAdminPriceByName = new Map<string, number>();
  for (const al of adminTemplate.lists) {
    if (!Array.isArray(al.items)) continue;
    for (const item of al.items) {
      if (item.unitPrice > 0) {
        const key = norm(item.name);
        if (!globalAdminPriceByName.has(key)) {
          globalAdminPriceByName.set(key, item.unitPrice);
        }
      }
    }
  }

  const userListById = new Map<string, GradeList>();
  if (userWorkspace && Array.isArray(userWorkspace.lists)) {
    for (const ul of userWorkspace.lists) {
      userListById.set(ul.id, ul);
    }
  }

  const mergedLists: GradeList[] = adminTemplate.lists.map((adminList) => {
    const adminItems = Array.isArray(adminList.items) ? adminList.items : [];
    const localAdminPriceByName = new Map<string, number>();
    for (const item of adminItems) {
      if (item.unitPrice > 0) {
        localAdminPriceByName.set(norm(item.name), item.unitPrice);
      }
    }

    const userList = userListById.get(adminList.id);
    if (!userList) {
      return {
        ...adminList,
        items: adminItems,
      };
    }

    const rawUserItems = Array.isArray(userList.items)
      ? userList.items
      : adminItems;

    const dismissedSet = new Set(
      Array.isArray(userList.dismissedAdminIds) ? userList.dismissedAdminIds : []
    );

    const syncedItems = rawUserItems.map((ui) => {
      const key = norm(ui.name);
      const adminPrice =
        localAdminPriceByName.get(key) ?? globalAdminPriceByName.get(key) ?? 0;
      const adminMatch = adminItems.find(
        (ai) => ai.id === ui.id || norm(ai.name) === key
      );
      const resolvedPinned =
        typeof ui.pinned === 'boolean' ? ui.pinned : adminMatch?.pinned;
      const updatedItem: StationeryItem = {
        ...ui,
        unitPrice: adminPrice,
      };
      if (typeof resolvedPinned === 'boolean') {
        updatedItem.pinned = resolvedPinned;
      } else {
        delete updatedItem.pinned;
      }
      return updatedItem;
    });

    // Propagate any newly added/fixed admin items into the user's pre-defined list
    const existingIds = new Set(syncedItems.map((i) => i.id));
    const existingNames = new Set(syncedItems.map((i) => norm(i.name)));
    const newFromAdmin: StationeryItem[] = [];
    for (const ai of adminItems) {
      const nameKey = norm(ai.name);
      const wasDismissed =
        dismissedSet.has(ai.id) || dismissedSet.has(`name:${nameKey}`);
      if (
        !existingIds.has(ai.id) &&
        !existingNames.has(nameKey) &&
        !wasDismissed
      ) {
        existingIds.add(ai.id);
        existingNames.add(nameKey);
        newFromAdmin.push({
          ...ai,
          unitPrice:
            localAdminPriceByName.get(nameKey) ??
            globalAdminPriceByName.get(nameKey) ??
            ai.unitPrice,
        });
      }
    }

    const mergedItems =
      newFromAdmin.length > 0 ? [...syncedItems, ...newFromAdmin] : syncedItems;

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
      items: mergedItems,
      ...(userList.dismissedAdminIds && userList.dismissedAdminIds.length > 0
        ? { dismissedAdminIds: userList.dismissedAdminIds }
        : {}),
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

function parseTimestampMs(ts: unknown): number {
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  if (typeof ts === 'string' && ts) {
    const parsed = Date.parse(ts);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (
    ts &&
    typeof ts === 'object' &&
    'toMillis' in ts &&
    typeof (ts as { toMillis: () => number }).toMillis === 'function'
  ) {
    return (ts as { toMillis: () => number }).toMillis();
  }
  return 0;
}

function sortOrdersByCreatedDesc(rows: SpreadsheetOrder[]): SpreadsheetOrder[] {
  return [...rows].sort(
    (a, b) => parseTimestampMs(b.createdAt) - parseTimestampMs(a.createdAt)
  );
}

function getOrdersSignature(rows: SpreadsheetOrder[]): string {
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
        parseTimestampMs(o.updatedAt),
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
  const [firebaseAuthResolved, setFirebaseAuthResolved] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [supabaseSession, setSupabaseSession] = useState<SupabaseAuthSession | null>(
    () => getSupabaseSession()
  );
  const [userAccount, setUserAccount] = useState<UserAccount | null>(null);
  const [orders, setOrders] = useState<SpreadsheetOrder[]>([]);
  const [allUsers, setAllUsers] = useState<UserAccount[]>([]);
  const [invites, setInvites] = useState<UserInvite[]>([]);

  const activeSessionUser = useMemo(() => {
    if (firebaseUser) {
      return {
        kind: 'firebase' as const,
        uid: firebaseUser.uid,
        email: firebaseUser.email || '',
        displayName: firebaseUser.displayName || '',
        emailVerified: firebaseUser.emailVerified,
      };
    }
    if (supabaseSession) {
      return {
        kind: 'supabase' as const,
        uid: supabaseSession.user.uid,
        email: supabaseSession.user.email,
        displayName: supabaseSession.user.displayName,
        emailVerified: supabaseSession.user.emailVerified,
      };
    }
    return null;
  }, [firebaseUser, supabaseSession]);

  const [state, setState] = useState<PersistedState>(() => loadLocalState());
  const [activeTab, setActiveTab] = useState<ActiveTab>('lists');
  const [copied, setCopied] = useState(false);
  const [verificationSent, setVerificationSent] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [syncDone, setSyncDone] = useState(false);
  const [appSyncError, setAppSyncError] = useState('');
  const [supabaseStatus, setSupabaseStatus] = useState<SupabaseStatusResponse | null>(null);
  const [supabaseReady, setSupabaseReady] = useState(false);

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

  // Auth listeners (Firebase Auth + native Supabase Auth)
  useEffect(() => {
    const unsubFb = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setFirebaseAuthResolved(true);
    });
    const unsubSb = onSupabaseSessionChange((session) => {
      setSupabaseSession(session);
    });
    return () => {
      unsubFb();
      unsubSb();
    };
  }, []);

  // User profile bootstrap (Supabase-first with Firestore fallback)
  useEffect(() => {
    if (!firebaseAuthResolved) return;
    let cancelled = false;

    const runBootstrap = async () => {
      if (!activeSessionUser) {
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
        setSupabaseBackendReady(false);
        setSupabaseReady(false);
        setSupabaseStatus(null);
        if (window.location.pathname !== '/' || window.location.search || window.location.hash) {
          window.history.replaceState(null, '', '/');
        }
        setAuthReady(true);
        return;
      }

      let pendingName = '';
      let pendingSupabaseProof = '';
      try {
        pendingName = sessionStorage.getItem('pending_signup_name') || '';
        pendingSupabaseProof = sessionStorage.getItem('pending_supabase_proof') || '';
        sessionStorage.removeItem('pending_signup_name');
        sessionStorage.removeItem('pending_supabase_proof');
      } catch {
        // Ignore
      }

      // 1. Try Supabase bootstrap via /api/supabase/bootstrap
      const sbBoot = await bootstrapSupabase(pendingName, pendingSupabaseProof);
      if (cancelled) return;

      if (sbBoot?.status) {
        setSupabaseStatus(sbBoot.status);
      }

      if (sbBoot?.ready && sbBoot.account) {
        setSupabaseBackendReady(true);
        setSupabaseReady(true);
        setUserAccount(sbBoot.account);

        const sbOrders = sortOrdersByCreatedDesc(sbBoot.orders ?? []);
        lastOrdersSignatureRef.current = getOrdersSignature(sbOrders);
        setOrders(sbOrders);

        const sbIsAdmin =
          sbBoot.account.active &&
          (sbBoot.account.role === 'admin_pleno' ||
            sbBoot.account.role === 'admin_secundario');

        if (sbIsAdmin) {
          setAllUsers(sbBoot.users ?? []);
          setInvites(sbBoot.invites ?? []);

          if (
            sbBoot.sharedWorkspace &&
            Array.isArray(sbBoot.sharedWorkspace.lists) &&
            sbBoot.sharedWorkspace.lists.length > 0
          ) {
            const incomingState: PersistedState = {
              lists: sbBoot.sharedWorkspace.lists,
              activeListId:
                sbBoot.sharedWorkspace.activeListId ||
                sbBoot.sharedWorkspace.lists[0].id,
              discountConfig: sbBoot.sharedWorkspace.discountConfig,
            };
            lastSyncedWorkspaceJsonRef.current = JSON.stringify(incomingState);
            setState(incomingState);
          } else {
            // Seed empty Supabase shared workspace once from Firestore if available
            try {
              const fsShared = await withTimeout(
                liteGetDoc(liteDoc(liteDb, 'shared_workspaces', 'coletiva')),
                5000
              );
              if (fsShared.exists()) {
                const sData = fsShared.data();
                if (
                  Array.isArray(sData.lists) &&
                  sData.lists.length > 0 &&
                  sData.discountConfig
                ) {
                  const seeded: PersistedState = {
                    lists: sData.lists as GradeList[],
                    activeListId: String(sData.activeListId || sData.lists[0].id),
                    discountConfig: sData.discountConfig as DiscountConfig,
                  };
                  lastSyncedWorkspaceJsonRef.current = JSON.stringify(seeded);
                  setState(seeded);
                  await saveSupabaseWorkspace({
                    scope: 'shared',
                    ...seeded,
                  }).catch(() => {});
                }
              }
            } catch {
              // Non-blocking seed check
            }
          }
        } else {
          const adminTpl = sbBoot.sharedWorkspace
            ? {
                lists: sbBoot.sharedWorkspace.lists,
                activeListId: sbBoot.sharedWorkspace.activeListId,
                discountConfig: sbBoot.sharedWorkspace.discountConfig,
              }
            : null;
          const personalWs = sbBoot.personalWorkspace
            ? {
                lists: sbBoot.personalWorkspace.lists,
                activeListId: sbBoot.personalWorkspace.activeListId,
                discountConfig: sbBoot.personalWorkspace.discountConfig,
              }
            : null;
          adminTemplateRef.current = adminTpl;
          userWorkspaceRef.current = personalWs;
          const merged = mergeAdminTemplateWithUserWorkspace(
            adminTpl ?? getDefaultState(),
            personalWs
          );
          lastSyncedWorkspaceJsonRef.current = JSON.stringify(merged);
          setState(merged);
        }

        setAppSyncError('');
        workspaceLoadedRef.current = true;
        setAuthReady(true);
        return;
      }

      setSupabaseBackendReady(false);
      setSupabaseReady(false);

      if (!firebaseUser) {
        setUserAccount({
          uid: activeSessionUser.uid,
          displayName:
            activeSessionUser.displayName ||
            activeSessionUser.email.split('@')[0] ||
            'Usuário',
          email: activeSessionUser.email,
          role: 'usuario',
          active: true,
        });
        setAppSyncError(
          sbBoot?.error ||
            sbBoot?.status?.message ||
            'Não foi possível carregar os dados no Supabase no momento.'
        );
        workspaceLoadedRef.current = true;
        setAuthReady(true);
        return;
      }

      const user = firebaseUser;
      const userRef = liteDoc(liteDb, 'users', user.uid);
      const isSuperAdmin =
        user.email?.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase() &&
        user.emailVerified;

      try {
        const snap = await withTimeout(liteGetDoc(userRef), 6000);
        if (cancelled) return;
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
              const inviteRef = liteDoc(liteDb, 'invites', emailToSafeId(user.email));
              const inviteSnap = await withTimeout(liteGetDoc(inviteRef), 4000);
              if (inviteSnap.exists()) {
                const inv = inviteSnap.data() as UserInvite;
                if (inv.role === 'admin_secundario' || inv.role === 'usuario') {
                  assignedRole = inv.role;
                }
                if (inv.displayName) {
                  assignedName = inv.displayName;
                }
                await liteDeleteDoc(inviteRef).catch(() => {});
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
            createdAt: liteServerTimestamp(),
            updatedAt: liteServerTimestamp(),
          };
          await withTimeout(liteSetDoc(userRef, newAccount), 8000);
          if (cancelled) return;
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
            await withTimeout(
              liteUpdateDoc(userRef, {
                role: 'admin_pleno',
                updatedAt: liteServerTimestamp(),
              }),
              8000
            );
            if (cancelled) return;
            setUserAccount({ ...existingAccount, role: 'admin_pleno' });
          } else {
            setUserAccount(existingAccount);
          }
        }
      } catch (err) {
        if (cancelled) return;
        console.error('Erro ao inicializar perfil:', err);
        setAppSyncError(formatFirestoreActionError(err));
      }

      if (!cancelled) {
        setAuthReady(true);
      }
    };

    void runBootstrap();

    return () => {
      cancelled = true;
    };
  }, [firebaseAuthResolved, firebaseUser?.uid, supabaseSession?.user.uid]);

  // Real-time listener for current user's profile (Firestore mode only)
  useEffect(() => {
    if (!firebaseUser || supabaseReady) return;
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
  }, [firebaseUser, supabaseReady]);

  // Real-time listener / Supabase sync for Orders, Users, Invites, and Workspaces
  const accountRole = userAccount?.role;
  const accountActive = userAccount?.active;

  useEffect(() => {
    if (!activeSessionUser || !accountRole || !supabaseReady) return;

    let polling = false;
    const syncAllFromSupabase = async () => {
      if (document.visibilityState === 'hidden' || polling) return;
      polling = true;
      try {
        const boot = await bootstrapSupabase();
        if (!boot?.ready) return;

        if (boot.account) {
          setUserAccount((prev) => {
            const incoming = boot.account!;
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

        const sortedOrders = sortOrdersByCreatedDesc(boot.orders ?? []);
        const sig = getOrdersSignature(sortedOrders);
        if (sig !== lastOrdersSignatureRef.current) {
          lastOrdersSignatureRef.current = sig;
          setOrders(sortedOrders);
        }

        const isAdmin =
          boot.account?.active &&
          (boot.account.role === 'admin_pleno' ||
            boot.account.role === 'admin_secundario');
        if (isAdmin) {
          setAllUsers(boot.users ?? []);
          setInvites(boot.invites ?? []);
          if (
            !pendingLocalSyncRef.current &&
            boot.sharedWorkspace &&
            Array.isArray(boot.sharedWorkspace.lists) &&
            boot.sharedWorkspace.lists.length > 0
          ) {
            const incomingState: PersistedState = {
              lists: boot.sharedWorkspace.lists,
              activeListId:
                boot.sharedWorkspace.activeListId ||
                boot.sharedWorkspace.lists[0].id,
              discountConfig: boot.sharedWorkspace.discountConfig,
            };
            const incomingJson = JSON.stringify(incomingState);
            if (incomingJson !== lastSyncedWorkspaceJsonRef.current) {
              lastSyncedWorkspaceJsonRef.current = incomingJson;
              setState(incomingState);
            }
          }
        } else if (!pendingLocalSyncRef.current) {
          const adminTpl = boot.sharedWorkspace
            ? {
                lists: boot.sharedWorkspace.lists,
                activeListId: boot.sharedWorkspace.activeListId,
                discountConfig: boot.sharedWorkspace.discountConfig,
              }
            : null;
          const personalWs = boot.personalWorkspace
            ? {
                lists: boot.personalWorkspace.lists,
                activeListId: boot.personalWorkspace.activeListId,
                discountConfig: boot.personalWorkspace.discountConfig,
              }
            : null;
          adminTemplateRef.current = adminTpl;
          userWorkspaceRef.current = personalWs;
          const merged = mergeAdminTemplateWithUserWorkspace(
            adminTpl ?? getDefaultState(),
            personalWs
          );
          const mergedJson = JSON.stringify(merged);
          if (mergedJson !== lastSyncedWorkspaceJsonRef.current) {
            lastSyncedWorkspaceJsonRef.current = mergedJson;
            setState(merged);
          }
        }
      } catch {
        // Non-blocking background sync
      } finally {
        polling = false;
      }
    };

    const intervalId = window.setInterval(syncAllFromSupabase, 8000);
    window.addEventListener('online', syncAllFromSupabase);
    window.addEventListener('focus', syncAllFromSupabase);
    document.addEventListener('visibilitychange', syncAllFromSupabase);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('online', syncAllFromSupabase);
      window.removeEventListener('focus', syncAllFromSupabase);
      document.removeEventListener('visibilitychange', syncAllFromSupabase);
    };
  }, [activeSessionUser?.uid, accountRole, supabaseReady]);

  useEffect(() => {
    if (!firebaseUser || !accountRole || supabaseReady) return;

    const isAdmin =
      accountActive !== false &&
      (accountRole === 'admin_pleno' || accountRole === 'admin_secundario');

    const ordersQuery = isAdmin
      ? query(collection(db, 'orders'))
      : query(
          collection(db, 'orders'),
          where('ownerId', '==', firebaseUser.uid)
        );

    const liteOrdersQuery = isAdmin
      ? liteQuery(liteCollection(liteDb, 'orders'))
      : liteQuery(
          liteCollection(liteDb, 'orders'),
          liteWhere('ownerId', '==', firebaseUser.uid)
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
      withTimeout(liteGetDocs(liteOrdersQuery), 8000)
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
  }, [firebaseUser?.uid, accountRole, accountActive, supabaseReady]);

  // Real-time listener for Users & Invites list (Firestore mode only when Admin)
  useEffect(() => {
    if (!firebaseUser || !userAccount || supabaseReady) return;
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
  }, [firebaseUser?.uid, accountRole, accountActive, supabaseReady]);

  const isSharedAdminWorkspace = Boolean(
    accountActive &&
      (accountRole === 'admin_pleno' ||
        accountRole === 'admin_secundario')
  );

  // Real-time listener for shared admin workspace (Firestore fallback when Supabase is not ready)
  useEffect(() => {
    if (!firebaseUser || !accountRole || supabaseReady) return;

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
            const personalSnap = await withTimeout(
              liteGetDoc(liteDoc(liteDb, 'workspaces', firebaseUser.uid)),
              6000
            );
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
                await withTimeout(
                  liteSetDoc(liteDoc(liteDb, 'shared_workspaces', 'coletiva'), {
                    id: 'coletiva',
                    updatedBy: firebaseUser.uid,
                    ...seededState,
                    updatedAt: liteServerTimestamp(),
                  }),
                  8000
                );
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
        withTimeout(liteGetDoc(liteDoc(liteDb, 'shared_workspaces', 'coletiva')), 8000)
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
      withTimeout(liteGetDoc(liteDoc(liteDb, 'shared_workspaces', 'coletiva')), 8000)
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
  }, [firebaseUser?.uid, accountRole, isSharedAdminWorkspace, supabaseReady]);

  // Persist state locally + immediate real-time sync to Firestore workspace
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota errors
    }

    if (!activeSessionUser || !userAccount || !workspaceLoadedRef.current) return;

    const sanitizeItemForFirestore = (item: StationeryItem): StationeryItem => {
      const clean: StationeryItem = {
        id: String(item.id || `item-${Date.now()}`),
        name: String(item.name || 'Material').slice(0, 200),
        category: item.category || 'organizacao',
        unitLabel: String(item.unitLabel || 'un').slice(0, 30),
        quantityPerChild:
          typeof item.quantityPerChild === 'number' &&
          Number.isFinite(item.quantityPerChild)
            ? Math.max(0, Math.min(999, Math.round(item.quantityPerChild)))
            : 0,
        brand: String(item.brand || '').slice(0, 120),
        unitPrice:
          typeof item.unitPrice === 'number' && Number.isFinite(item.unitPrice)
            ? Math.max(0, Math.round(item.unitPrice * 100) / 100)
            : 0,
      };
      if (typeof item.custom === 'boolean') {
        clean.custom = item.custom;
      }
      if (typeof item.pinned === 'boolean') {
        clean.pinned = item.pinned;
      }
      if (typeof item.notes === 'string' && item.notes.length > 0) {
        clean.notes = item.notes.slice(0, 300);
      }
      return clean;
    };

    const boundedLists = state.lists.slice(0, 25).map((l) => {
      const cleanList: GradeList = {
        id: l.id,
        levelKey: l.levelKey,
        levelLabel:
          l.levelLabel.trim().slice(0, 120) ||
          GRADE_LEVEL_META[l.levelKey]?.shortName ||
          'Lista Escolar',
        peopleCount:
          typeof l.peopleCount === 'number' && Number.isFinite(l.peopleCount)
            ? Math.max(1, Math.min(999, Math.round(l.peopleCount)))
            : 1,
        items: l.items.slice(0, 500).map(sanitizeItemForFirestore),
      };
      if (Array.isArray(l.dismissedAdminIds) && l.dismissedAdminIds.length > 0) {
        cleanList.dismissedAdminIds = l.dismissedAdminIds.filter(
          (x): x is string => typeof x === 'string' && x.length > 0
        );
      }
      return cleanList;
    });

    const payloadState: PersistedState = {
      lists: boundedLists,
      activeListId: state.activeListId || boundedLists[0]?.id || 'default',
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
      if (!isSharedAdminWorkspace) {
        userWorkspaceRef.current = payloadState;
      }

      if (supabaseReady || isSupabaseBackendReady()) {
        saveSupabaseWorkspace({
          scope: isSharedAdminWorkspace ? 'shared' : 'personal',
          activeListId: payloadState.activeListId,
          lists: payloadState.lists,
          discountConfig: payloadState.discountConfig,
        })
          .then(() => {
            lastSyncedWorkspaceJsonRef.current = payloadJson;
            // Best-effort mirror to Firestore when signed in with Firebase
            if (firebaseUser) {
              if (isSharedAdminWorkspace) {
                liteSetDoc(liteDoc(liteDb, 'shared_workspaces', 'coletiva'), {
                  id: 'coletiva',
                  updatedBy: firebaseUser.uid,
                  ...payloadState,
                  updatedAt: liteServerTimestamp(),
                }).catch(() => {});
              } else {
                liteSetDoc(liteDoc(liteDb, 'workspaces', firebaseUser.uid), {
                  ownerId: firebaseUser.uid,
                  ...payloadState,
                  updatedAt: liteServerTimestamp(),
                }).catch(() => {});
              }
            }
          })
          .catch((err) => {
            console.error('Erro ao sincronizar workspace no Supabase:', err);
            setAppSyncError(formatFirestoreActionError(err));
          })
          .finally(() => {
            pendingLocalSyncRef.current = false;
          });
        return;
      }

      if (!firebaseUser) {
        pendingLocalSyncRef.current = false;
        return;
      }

      const writePromise = isSharedAdminWorkspace
        ? withTimeout(
            liteSetDoc(liteDoc(liteDb, 'shared_workspaces', 'coletiva'), {
              id: 'coletiva',
              updatedBy: firebaseUser.uid,
              ...payloadState,
              updatedAt: liteServerTimestamp(),
            }),
            10000
          )
        : withTimeout(
            liteSetDoc(liteDoc(liteDb, 'workspaces', firebaseUser.uid), {
              ownerId: firebaseUser.uid,
              ...payloadState,
              updatedAt: liteServerTimestamp(),
            }),
            10000
          );

      writePromise
        .then(() => {
          lastSyncedWorkspaceJsonRef.current = payloadJson;
        })
        .catch((err) => {
          console.error('Erro ao sincronizar workspace:', err);
          setAppSyncError(formatFirestoreActionError(err));
        })
        .finally(() => {
          pendingLocalSyncRef.current = false;
        });
    }, 500);

    return () => {
      if (syncTimerRef.current) {
        window.clearTimeout(syncTimerRef.current);
      }
    };
  }, [state, activeSessionUser, firebaseUser, userAccount, isSharedAdminWorkspace, supabaseReady]);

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
    const isAdminCopy = Boolean(
      userAccount &&
        userAccount.active &&
        (userAccount.role === 'admin_pleno' ||
          userAccount.role === 'admin_secundario')
    );
    const text =
      isAdminCopy && orders.length > 0
        ? buildPurchaseOrderShareText(
            buildAdminMasterPurchaseData(state.lists, orders, discountPercent),
            discountPercent
          )
        : buildShareableText(state.lists, discountPercent);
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
    levelKey: GradeLevelKey,
    applyPreset = true
  ) => {
    if (!isSharedAdminWorkspace) return;
    setState((prev) => ({
      ...prev,
      lists: prev.lists.map((list) => {
        if (list.id !== listId) return list;
        const nextLabel = GRADE_LEVEL_META[levelKey].shortName;
        if (!applyPreset) {
          return {
            ...list,
            levelKey,
            levelLabel: nextLabel,
          };
        }
        const existingPriceByName = new Map(
          list.items
            .filter((i) => i.unitPrice > 0)
            .map((i) => [i.name.trim().toLowerCase(), i.unitPrice])
        );
        const predefined = buildItemsForLevel(levelKey)
          .filter((i) => i.quantityPerChild > 0)
          .map((i) => ({
            ...i,
            unitPrice:
              existingPriceByName.get(i.name.trim().toLowerCase()) ?? i.unitPrice,
          }));
        const predefinedNames = new Set(
          predefined.map((i) => i.name.trim().toLowerCase())
        );
        const preservedPinned = list.items.filter(
          (i) =>
            i.pinned === true &&
            !predefinedNames.has(i.name.trim().toLowerCase())
        );
        return {
          ...list,
          levelKey,
          levelLabel: nextLabel,
          items: [...predefined, ...preservedPinned],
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

  const resolveAdminManualPrice = (listId: string, itemName: string): number => {
    const normName = itemName.trim().toLowerCase().replace(/\s+/g, ' ');
    const templateLists = adminTemplateRef.current?.lists ?? [];
    const targetList = templateLists.find((l) => l.id === listId);
    const localMatch = targetList?.items.find(
      (i) => i.name.trim().toLowerCase().replace(/\s+/g, ' ') === normName && i.unitPrice > 0
    );
    if (localMatch) return localMatch.unitPrice;
    for (const tl of templateLists) {
      const match = tl.items.find(
        (i) => i.name.trim().toLowerCase().replace(/\s+/g, ' ') === normName && i.unitPrice > 0
      );
      if (match) return match.unitPrice;
    }
    return 0;
  };

  const handleUpdateItem = (
    listId: string,
    itemId: string,
    patch: Partial<StationeryItem>
  ) => {
    const safePatch: Partial<StationeryItem> = isSharedAdminWorkspace
      ? patch
      : (({ unitPrice: _ignored, ...rest }) => rest)(patch);
    setState((prev) => ({
      ...prev,
      lists: prev.lists.map((list) => {
        if (list.id !== listId) return list;
        return {
          ...list,
          items: list.items.map((item) =>
            item.id === itemId ? { ...item, ...safePatch } : item
          ),
        };
      }),
    }));
  };

  const handleSetAdminItemPrice = (
    levelKey: GradeLevelKey,
    levelLabel: string,
    item: MasterPurchaseItem,
    unitPrice: number
  ) => {
    if (!isSharedAdminWorkspace) return;
    const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
    const targetLevelNorm = norm(levelLabel);
    const targetItemNorm = norm(item.name);
    const cleanPrice =
      Number.isFinite(unitPrice) && unitPrice > 0
        ? Math.round(unitPrice * 100) / 100
        : 0;

    setState((prev) => {
      let targetIndex = prev.lists.findIndex(
        (l) => l.levelKey === levelKey && norm(l.levelLabel) === targetLevelNorm
      );
      if (targetIndex === -1) {
        targetIndex = prev.lists.findIndex((l) => l.levelKey === levelKey);
      }
      if (targetIndex === -1) {
        targetIndex = 0;
      }

      return {
        ...prev,
        lists: prev.lists.map((list, idx) => {
          const hasMatchingItem = list.items.some(
            (it) => norm(it.name) === targetItemNorm
          );
          if (idx !== targetIndex && !hasMatchingItem) {
            return list;
          }
          if (hasMatchingItem) {
            return {
              ...list,
              items: list.items.map((it) =>
                norm(it.name) === targetItemNorm
                  ? { ...it, unitPrice: cleanPrice }
                  : it
              ),
            };
          }
          const newPriceRefItem: StationeryItem = {
            id: `price-ref-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            name: item.name,
            category: 'organizacao',
            unitLabel: item.unitLabel || 'un',
            quantityPerChild: 0,
            brand: item.brand === 'Sem marca' ? '' : item.brand,
            unitPrice: cleanPrice,
            custom: true,
          };
          return {
            ...list,
            items: [...list.items, newPriceRefItem].sort((a, b) =>
              compareItemNamesAlpha(a.name, b.name)
            ),
          };
        }),
      };
    });
  };

  const handleAddCustomItem = (
    listId: string,
    item: Omit<StationeryItem, 'id' | 'custom'>,
    options?: { position?: 'start' | 'end' | string; allLevels?: boolean }
  ) => {
    const baseTs = Date.now();
    const normName = item.name.trim().toLowerCase();
    const position = options?.position ?? 'end';

    const insertIntoList = (
      currentItems: StationeryItem[],
      newItem: StationeryItem
    ): StationeryItem[] => {
      if (position === 'start') {
        return [newItem, ...currentItems];
      }
      if (position && position !== 'end') {
        const afterIdx = currentItems.findIndex((i) => i.id === position);
        if (afterIdx !== -1) {
          const copy = [...currentItems];
          copy.splice(afterIdx + 1, 0, newItem);
          return copy;
        }
      }
      return [...currentItems, newItem];
    };

    setState((prev) => ({
      ...prev,
      lists: prev.lists.map((list, idx) => {
        const isTarget = list.id === listId;
        if (!isTarget && !options?.allLevels) return list;

        if (!isTarget && options?.allLevels) {
          const alreadyHas = list.items.some(
            (i) => i.name.trim().toLowerCase() === normName
          );
          if (alreadyHas) {
            if (!item.pinned) return list;
            return {
              ...list,
              items: list.items.map((i) =>
                i.name.trim().toLowerCase() === normName
                  ? { ...i, pinned: true }
                  : i
              ),
            };
          }
        }

        const newItem: StationeryItem = {
          ...item,
          unitPrice: isSharedAdminWorkspace
            ? item.unitPrice
            : resolveAdminManualPrice(list.id, item.name),
          id: `custom-${baseTs}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
          custom: true,
        };

        return {
          ...list,
          items: insertIntoList(list.items, newItem),
          ...(list.dismissedAdminIds
            ? {
                dismissedAdminIds: list.dismissedAdminIds.filter(
                  (d) => d !== `name:${normName}`
                ),
              }
            : {}),
        };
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
      unitPrice: isSharedAdminWorkspace
        ? item.unitPrice
        : resolveAdminManualPrice(listId, item.name),
      id: `custom-${baseTs}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      custom: true,
    }));
    setState((prev) => ({
      ...prev,
      lists: prev.lists.map((list) => {
        if (list.id !== listId) return list;
        return { ...list, items: [...list.items, ...created] };
      }),
    }));
  };

  const handleMoveItem = (
    listId: string,
    itemId: string,
    direction: 'up' | 'down'
  ) => {
    setState((prev) => ({
      ...prev,
      lists: prev.lists.map((list) => {
        if (list.id !== listId) return list;
        const idx = list.items.findIndex((i) => i.id === itemId);
        if (idx === -1) return list;
        const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
        if (targetIdx < 0 || targetIdx >= list.items.length) return list;
        const nextItems = [...list.items];
        const [moved] = nextItems.splice(idx, 1);
        nextItems.splice(targetIdx, 0, moved);
        return { ...list, items: nextItems };
      }),
    }));
  };

  const handleDeleteItem = (listId: string, itemId: string) => {
    setState((prev) => ({
      ...prev,
      lists: prev.lists.map((list) => {
        if (list.id !== listId) return list;
        const target = list.items.find((i) => i.id === itemId);
        const nextItems = list.items.filter((i) => i.id !== itemId);
        if (isSharedAdminWorkspace || !target) {
          return { ...list, items: nextItems };
        }
        const normKey = `name:${target.name.trim().toLowerCase().replace(/\s+/g, ' ')}`;
        const prevDismissed = Array.isArray(list.dismissedAdminIds)
          ? list.dismissedAdminIds
          : [];
        const nextDismissed = Array.from(
          new Set([...prevDismissed, target.id, normKey])
        ).slice(-500);
        return {
          ...list,
          items: nextItems,
          dismissedAdminIds: nextDismissed,
        };
      }),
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
        return {
          ...list,
          items: [...list.items, ...toAppend],
          ...(list.dismissedAdminIds ? { dismissedAdminIds: [] } : {}),
        };
      }),
    }));
  };

  const handleClearList = (listId: string) => {
    setState((prev) => ({
      ...prev,
      lists: prev.lists.map((list) => {
        if (list.id !== listId) return list;
        const pinnedItems = list.items.filter((i) => i.pinned === true);
        return { ...list, items: pinnedItems };
      }),
    }));
  };

  const handleDeleteBuiltList = (listId: string) => {
    setState((prev) => ({
      ...prev,
      lists: prev.lists.map((list) => {
        if (list.id !== listId) return list;
        if (isSharedAdminWorkspace) {
          return { ...list, items: [] };
        }
        const prevDismissed = Array.isArray(list.dismissedAdminIds)
          ? list.dismissedAdminIds
          : [];
        const newDismissals = list.items.flatMap((it) => [
          it.id,
          `name:${it.name.trim().toLowerCase().replace(/\s+/g, ' ')}`,
        ]);
        const nextDismissed = Array.from(
          new Set([...prevDismissed, ...newDismissals])
        ).slice(-500);
        return {
          ...list,
          items: [],
          dismissedAdminIds: nextDismissed,
        };
      }),
    }));
  };

  const handleResetAllApp = () => {
    if (!isSharedAdminWorkspace) return;
    const fresh = getDefaultState();
    setState(fresh);
    setActiveTab('lists');
  };

  const refreshOrdersNow = async (adminScope: boolean, uid: string) => {
    if (supabaseReady || isSupabaseBackendReady()) {
      const sbRows = await withTimeout(fetchSupabaseOrders(), 8000);
      const sorted = sortOrdersByCreatedDesc(sbRows);
      lastOrdersSignatureRef.current = getOrdersSignature(sorted);
      setOrders(sorted);
      return;
    }
    const liteOrdersQ = adminScope
      ? liteQuery(liteCollection(liteDb, 'orders'))
      : liteQuery(liteCollection(liteDb, 'orders'), liteWhere('ownerId', '==', uid));
    const snap = await withTimeout(
      liteGetDocs(liteOrdersQ),
      8000,
      'Tempo esgotado ao buscar pedidos no servidor.'
    );
    const rows = sortOrdersByCreatedDesc(
      snap.docs.map((d) => d.data() as SpreadsheetOrder)
    );
    lastOrdersSignatureRef.current = getOrdersSignature(rows);
    setOrders(rows);
  };

  const handleCheckSupabaseAndSync = async (): Promise<SupabaseStatusResponse | null> => {
    const status = await fetchSupabaseStatus();
    setSupabaseStatus(status);
    if (status?.configured && status?.tablesReady) {
      const boot = await bootstrapSupabase();
      if (boot?.ready && boot.account) {
        setSupabaseBackendReady(true);
        setSupabaseReady(true);
        setUserAccount(boot.account);
        const sortedOrders = sortOrdersByCreatedDesc(boot.orders ?? []);
        lastOrdersSignatureRef.current = getOrdersSignature(sortedOrders);
        setOrders(sortedOrders);
        if (boot.users) setAllUsers(boot.users);
        if (boot.invites) setInvites(boot.invites);
      }
    } else {
      setSupabaseBackendReady(false);
      setSupabaseReady(false);
    }
    return status;
  };

  const handleMigrateDataToSupabase = async () => {
    const res = await migrateToSupabase({
      users: allUsers.length > 0 ? allUsers : userAccount ? [userAccount] : [],
      invites,
      sharedWorkspace: {
        activeListId: state.activeListId,
        lists: state.lists,
        discountConfig: state.discountConfig as unknown as Record<string, unknown>,
      } as unknown as {
        activeListId: string;
        lists: GradeList[];
        discountConfig: DiscountConfig;
      },
      orders,
    });
    if (res.ok) {
      await handleCheckSupabaseAndSync();
    }
    return res;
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

  if (!activeSessionUser) {
    return <AuthPage theme={theme} onToggleTheme={toggleTheme} />;
  }

  const effectiveAccount: UserAccount = userAccount ?? {
    uid: activeSessionUser.uid,
    displayName:
      activeSessionUser.displayName ||
      activeSessionUser.email.split('@')[0] ||
      'Usuário',
    email: activeSessionUser.email || '',
    role:
      activeSessionUser.email.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase() &&
      activeSessionUser.emailVerified
        ? 'admin_pleno'
        : 'usuario',
    active: true,
  };

  const needsAdminVerification =
    Boolean(firebaseUser) &&
    activeSessionUser.email.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase() &&
    !activeSessionUser.emailVerified;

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
                if (!activeSessionUser) return;
                setSyncingNow(true);
                setSyncDone(false);
                try {
                  const sbBoot = await bootstrapSupabase();
                  if (sbBoot?.status) {
                    setSupabaseStatus(sbBoot.status);
                  }
                  if (sbBoot?.ready && sbBoot.account) {
                    setSupabaseBackendReady(true);
                    setSupabaseReady(true);
                    setUserAccount(sbBoot.account);
                    const sbOrders = sortOrdersByCreatedDesc(sbBoot.orders ?? []);
                    lastOrdersSignatureRef.current = getOrdersSignature(sbOrders);
                    setOrders(sbOrders);

                    const adminScope =
                      sbBoot.account.active &&
                      (sbBoot.account.role === 'admin_pleno' ||
                        sbBoot.account.role === 'admin_secundario');
                    if (adminScope) {
                      setAllUsers(sbBoot.users ?? []);
                      setInvites(sbBoot.invites ?? []);
                      if (
                        sbBoot.sharedWorkspace &&
                        Array.isArray(sbBoot.sharedWorkspace.lists) &&
                        sbBoot.sharedWorkspace.lists.length > 0
                      ) {
                        const incomingState: PersistedState = {
                          lists: sbBoot.sharedWorkspace.lists,
                          activeListId:
                            sbBoot.sharedWorkspace.activeListId ||
                            sbBoot.sharedWorkspace.lists[0].id,
                          discountConfig: sbBoot.sharedWorkspace.discountConfig,
                        };
                        lastSyncedWorkspaceJsonRef.current =
                          JSON.stringify(incomingState);
                        setState(incomingState);
                      }
                    } else {
                      const adminTpl = sbBoot.sharedWorkspace
                        ? {
                            lists: sbBoot.sharedWorkspace.lists,
                            activeListId: sbBoot.sharedWorkspace.activeListId,
                            discountConfig: sbBoot.sharedWorkspace.discountConfig,
                          }
                        : null;
                      const personalWs = sbBoot.personalWorkspace
                        ? {
                            lists: sbBoot.personalWorkspace.lists,
                            activeListId: sbBoot.personalWorkspace.activeListId,
                            discountConfig:
                              sbBoot.personalWorkspace.discountConfig,
                          }
                        : null;
                      adminTemplateRef.current = adminTpl;
                      userWorkspaceRef.current = personalWs;
                      const merged = mergeAdminTemplateWithUserWorkspace(
                        adminTpl ?? getDefaultState(),
                        personalWs
                      );
                      lastSyncedWorkspaceJsonRef.current = JSON.stringify(merged);
                      setState(merged);
                    }
                    setSyncDone(true);
                    setTimeout(() => setSyncDone(false), 2500);
                    return;
                  }

                  if (!firebaseUser) {
                    setAppSyncError(
                      sbBoot?.error ||
                        sbBoot?.status?.message ||
                        'Não foi possível sincronizar com o Supabase no momento.'
                    );
                    return;
                  }

                  const userSnap = await withTimeout(
                    liteGetDoc(liteDoc(liteDb, 'users', firebaseUser.uid)),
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
                      liteGetDoc(liteDoc(liteDb, 'shared_workspaces', 'coletiva')),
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
                        liteGetDoc(liteDoc(liteDb, 'shared_workspaces', 'coletiva')),
                        liteGetDoc(liteDoc(liteDb, 'workspaces', firebaseUser.uid)),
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

                  await refreshOrdersNow(adminScope, activeSessionUser.uid);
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
              onClick={() => {
                clearSupabaseSession();
                if (firebaseUser) {
                  signOut(auth).catch(() => {});
                }
              }}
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
                  if (!firebaseUser) return;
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
              orders={isAdminUser ? orders : undefined}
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

            {isAdminUser && (
              <AdminLiveMasterListsPanel
                lists={state.lists}
                activeList={activeList}
                orders={orders}
                discountPercent={discountPercent}
                onSelectList={(id) =>
                  setState((prev) => ({ ...prev, activeListId: id }))
                }
                onSetAdminItemPrice={handleSetAdminItemPrice}
                onDeleteAssembledLevel={async (levelKey, levelLabel) => {
                  const res = await deleteAssembledLevelFromOrders({
                    currentUser: effectiveAccount,
                    orders,
                    levelKey,
                    levelLabel,
                    discountPercent,
                  });
                  if (res.ok) {
                    await refreshOrdersNow(true, activeSessionUser.uid).catch(() => {});
                  }
                  return res;
                }}
                onEmitPurchaseOrder={() => setActiveTab('consolidated')}
              />
            )}

            <StationeryTable
              list={activeList}
              allLists={state.lists}
              orders={orders}
              discountPercent={discountPercent}
              isAdmin={isAdminUser}
              userKey={effectiveAccount.uid}
              onUpdateItem={handleUpdateItem}
              onAddCustomItem={handleAddCustomItem}
              onAddMultipleItems={handleAddMultipleItems}
              onMoveItem={handleMoveItem}
              onDeleteItem={handleDeleteItem}
              onLoadLevelSuggestions={handleLoadLevelSuggestions}
              onClearList={handleClearList}
              onDeleteBuiltList={handleDeleteBuiltList}
              onSendOrderToSpreadsheet={async (): Promise<SendOrderResult> => {
                const res = await sendListToOrdersDatabase({
                  currentUser: effectiveAccount,
                  activeList,
                  discountPercent,
                  orders,
                });
                if (res.ok) {
                  refreshOrdersNow(isAdminUser, activeSessionUser.uid).catch(() => {});
                }
                return res;
              }}
              onSendAllOrdersToSpreadsheet={async (): Promise<SendOrderResult> => {
                const res = await sendAllFilledListsToOrdersDatabase({
                  currentUser: effectiveAccount,
                  lists: state.lists,
                  discountPercent,
                  orders,
                });
                if (res.ok) {
                  refreshOrdersNow(isAdminUser, activeSessionUser.uid).catch(() => {});
                }
                return res;
              }}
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
            supabaseStatus={supabaseStatus}
            onCheckSupabase={handleCheckSupabaseAndSync}
            onMigrateToSupabase={handleMigrateDataToSupabase}
            onSendAllOrdersToSpreadsheet={(): Promise<SendOrderResult> =>
              sendAllFilledListsToOrdersDatabase({
                currentUser: effectiveAccount,
                lists: state.lists,
                discountPercent,
                orders,
              })
            }
            onOrdersChanged={() => {
              refreshOrdersNow(isAdminUser, activeSessionUser.uid).catch(() => {});
            }}
            onUsersChanged={() => {
              handleCheckSupabaseAndSync().catch(() => {});
            }}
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
