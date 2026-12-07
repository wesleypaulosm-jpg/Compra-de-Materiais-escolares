import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  deleteDoc,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore/lite';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  Download,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  User,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { GRADE_LEVEL_META } from '../data/catalog';
import {
  createSecondaryAuthUser,
  emailToSafeId,
  handleFirestoreError,
  liteDb,
  OperationType,
  SUPER_ADMIN_EMAIL,
} from '../lib/firebase';
import {
  createManualOrderRow,
  deleteOrderRowInDatabase,
  formatFirestoreActionError,
  sendListToOrdersDatabase,
  SendOrderResult,
  updateOrderRowInDatabase,
} from '../lib/orderSync';
import {
  deleteSupabaseInvite,
  deleteSupabaseUser,
  isSupabaseBackendReady,
  patchSupabaseUser,
  upsertSupabaseInvite,
  upsertSupabaseUser,
} from '../lib/supabaseClient';
import {
  SUPABASE_SETUP_SQL,
  SupabaseStatusResponse,
} from '../lib/supabaseSchema';
import {
  GradeLevelKey,
  GradeList,
  OrderStatus,
  SpreadsheetOrder,
  UserAccount,
  UserInvite,
  UserRole,
} from '../types/stationery';
import {
  formatBRL,
  formatNumber,
} from '../utils/calculations';
import {
  aggregateOrdersByGradeLevel,
  aggregateOrdersByUser,
  AggregatedUserOrders,
  extractOrderLevelEntries,
} from '../utils/orderAggregation';

interface DatabaseSpreadsheetViewProps {
  currentUser: UserAccount;
  orders: SpreadsheetOrder[];
  users: UserAccount[];
  invites: UserInvite[];
  activeList: GradeList;
  allLists?: GradeList[];
  discountPercent: number;
  supabaseStatus?: SupabaseStatusResponse | null;
  onCheckSupabase?: () => Promise<SupabaseStatusResponse | null>;
  onMigrateToSupabase?: () => Promise<{
    ok: boolean;
    summary?: {
      users: number;
      invites: number;
      workspaces: number;
      orders: number;
    };
    error?: string;
  }>;
  onSendAllOrdersToSpreadsheet?: () => Promise<SendOrderResult>;
  onOrdersChanged?: () => void;
  onUsersChanged?: () => void;
}

const ROLE_LABELS: Record<UserRole, string> = {
  admin_pleno: 'Administrador Pleno',
  admin_secundario: 'Administrador Secundário',
  usuario: 'Usuário',
};

const STATUS_LABELS: Record<OrderStatus, string> = {
  pendente: 'Pendente',
  confirmado: 'Confirmado',
  pago: 'Pago',
  entregue: 'Entregue',
};

const STATUS_TEXT_CLASS: Record<OrderStatus, string> = {
  pendente: 'text-amber-700 dark:text-amber-400',
  confirmado: 'text-blue-700 dark:text-blue-400',
  pago: 'text-emerald-700 dark:text-emerald-400',
  entregue: 'text-slate-700 dark:text-slate-300',
};

interface SpreadsheetCellInputProps {
  value: string | number;
  type?: 'text' | 'number';
  step?: string;
  min?: number;
  max?: number;
  placeholder?: string;
  ariaLabel: string;
  className: string;
  onCommit: (rawValue: string) => void;
}

function SpreadsheetCellInput({
  value,
  type = 'text',
  step,
  min,
  max,
  placeholder,
  ariaLabel,
  className,
  onCommit,
}: SpreadsheetCellInputProps) {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(() => String(value));
  const lastCommittedRef = useRef<string>(String(value));
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!focused) {
      const str = String(value);
      setDraft(str);
      lastCommittedRef.current = str;
    }
  }, [value, focused]);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const commitValue = (nextVal: string) => {
    if (nextVal !== lastCommittedRef.current) {
      lastCommittedRef.current = nextVal;
      onCommit(nextVal);
    }
  };

  const handleChange = (nextVal: string) => {
    setDraft(nextVal);
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      commitValue(nextVal);
    }, 350);
  };

  return (
    <input
      type={type}
      step={step}
      min={min}
      max={max}
      value={draft}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onFocus={() => setFocused(true)}
      onChange={(e) => handleChange(e.target.value)}
      onBlur={() => {
        if (timerRef.current) {
          window.clearTimeout(timerRef.current);
        }
        setFocused(false);
        commitValue(draft);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.currentTarget.blur();
        }
      }}
      className={className}
    />
  );
}

export function DatabaseSpreadsheetView({
  currentUser,
  orders,
  users,
  invites,
  activeList,
  allLists,
  discountPercent,
  supabaseStatus,
  onCheckSupabase,
  onMigrateToSupabase,
  onSendAllOrdersToSpreadsheet,
  onOrdersChanged,
  onUsersChanged,
}: DatabaseSpreadsheetViewProps) {
  const [subTab, setSubTab] = useState<'orders' | 'users'>('orders');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<OrderStatus | 'all'>('all');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [userFormError, setUserFormError] = useState('');
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserRole, setNewUserRole] = useState<'admin_secundario' | 'usuario'>('usuario');
  const [creatingUser, setCreatingUser] = useState(false);
  const [confirmDeleteUserUid, setConfirmDeleteUserUid] = useState<string | null>(null);
  const [deletingUserUid, setDeletingUserUid] = useState<string | null>(null);
  const [checkingSupabase, setCheckingSupabase] = useState(false);
  const [migratingSupabase, setMigratingSupabase] = useState(false);
  const [showSqlPreview, setShowSqlPreview] = useState(false);
  const [sqlCopied, setSqlCopied] = useState(false);

  const isPleno = currentUser.role === 'admin_pleno';
  const isAnyAdmin =
    currentUser.role === 'admin_pleno' ||
    currentUser.role === 'admin_secundario';

  const filteredOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((order) => {
      if (statusFilter !== 'all' && order.status !== statusFilter) return false;
      if (q) {
        const levelEntries = extractOrderLevelEntries(order);
        const match =
          order.ownerName.toLowerCase().includes(q) ||
          order.ownerEmail.toLowerCase().includes(q) ||
          order.levelLabel.toLowerCase().includes(q) ||
          order.notes.toLowerCase().includes(q) ||
          levelEntries.some((lvl) => lvl.levelLabel.toLowerCase().includes(q));
        if (!match) return false;
      }
      return true;
    });
  }, [orders, search, statusFilter]);

  const aggregatedByUser = useMemo(
    () => (isAnyAdmin ? aggregateOrdersByUser(orders) : []),
    [isAnyAdmin, orders]
  );

  const spreadsheetUserRows = useMemo(
    () => aggregateOrdersByUser(filteredOrders),
    [filteredOrders]
  );

  const totals = useMemo(() => {
    return spreadsheetUserRows.reduce(
      (acc, u) => {
        acc.people += u.totalPeople;
        acc.units += u.totalUnits;
        acc.final += u.totalFinalPrice;
        return acc;
      },
      { people: 0, units: 0, final: 0 }
    );
  }, [spreadsheetUserRows]);

  const aggregatedByLevel = useMemo(
    () => (isAnyAdmin ? aggregateOrdersByGradeLevel(orders) : []),
    [isAnyAdmin, orders]
  );

  const regularUserSummary = useMemo(
    () => (!isAnyAdmin && orders.length > 0 ? aggregateOrdersByUser(orders)[0] ?? null : null),
    [isAnyAdmin, orders]
  );

  const filledLists = useMemo(
    () =>
      (allLists ?? [activeList]).filter((l) =>
        l.items.some((item) => item.quantityPerChild > 0)
      ),
    [allLists, activeList]
  );

  const [expandedLevelKey, setExpandedLevelKey] = useState<string | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [expandedSpreadsheetUserId, setExpandedSpreadsheetUserId] = useState<string | null>(null);
  const [expandedUserLevelKey, setExpandedUserLevelKey] = useState<string | null>(null);

  const selectedUserSummary = useMemo(
    () =>
      selectedUserId
        ? aggregatedByUser.find((u) => u.ownerId === selectedUserId) ?? null
        : null,
    [aggregatedByUser, selectedUserId]
  );

  const showTempFeedback = (msg: string) => {
    setErrorMsg('');
    setFeedback(msg);
    setTimeout(() => setFeedback(''), 4500);
  };

  const showTempError = (msg: string) => {
    setFeedback('');
    setErrorMsg(msg);
  };

  const handleSendCurrentListToDatabase = async () => {
    if (submitting) return;
    setSubmitting(true);
    setErrorMsg('');
    try {
      const result = await sendListToOrdersDatabase({
        currentUser,
        activeList,
        discountPercent,
        orders,
      });
      if (result.ok) {
        onOrdersChanged?.();
        showTempFeedback(result.message);
      } else {
        showTempError(result.message);
      }
    } catch (err) {
      showTempError(formatFirestoreActionError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendAllListsToDatabase = async () => {
    if (!onSendAllOrdersToSpreadsheet || submitting) return;
    setSubmitting(true);
    setErrorMsg('');
    try {
      const result = await onSendAllOrdersToSpreadsheet();
      if (result.ok) {
        onOrdersChanged?.();
        showTempFeedback(result.message);
      } else {
        showTempError(result.message);
      }
    } catch (err) {
      showTempError(formatFirestoreActionError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddManualRow = async () => {
    if (submitting) return;
    setSubmitting(true);
    setErrorMsg('');
    try {
      const result = await createManualOrderRow({
        currentUser,
        activeList,
      });
      if (result.ok) {
        onOrdersChanged?.();
        showTempFeedback(result.message);
      } else {
        showTempError(result.message);
      }
    } catch (err) {
      showTempError(formatFirestoreActionError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateUserRowCell = async (
    userRow: AggregatedUserOrders,
    patch: Partial<SpreadsheetOrder>
  ) => {
    try {
      for (const order of userRow.orders) {
        const nextPayload: Record<string, unknown> = {};
        if (patch.ownerName !== undefined && isPleno) {
          nextPayload.ownerName =
            patch.ownerName.trim().slice(0, 100) || 'Participante';
        }
        if (patch.levelKey !== undefined) {
          nextPayload.levelKey = patch.levelKey;
        }
        if (patch.levelLabel !== undefined) {
          nextPayload.levelLabel =
            patch.levelLabel.trim().slice(0, 120) || 'Lista';
        }
        if (patch.peopleCount !== undefined && userRow.orders.length === 1) {
          const rawPeople = Number.isFinite(patch.peopleCount)
            ? patch.peopleCount
            : 1;
          const people = Math.max(1, Math.min(10000, Math.round(rawPeople)));
          nextPayload.peopleCount = people;
          nextPayload.finalTotalPrice = Number(
            Math.max(0, Math.min(100000000, order.unitListPrice * people)).toFixed(
              2
            )
          );
        }
        if (patch.unitListPrice !== undefined && userRow.orders.length === 1) {
          const rawUnit = Number.isFinite(patch.unitListPrice)
            ? patch.unitListPrice
            : 0;
          const unit = Number(Math.max(0, Math.min(10000000, rawUnit)).toFixed(2));
          nextPayload.unitListPrice = unit;
          nextPayload.finalTotalPrice = Number(
            Math.max(0, Math.min(100000000, unit * order.peopleCount)).toFixed(2)
          );
        }
        if (patch.status !== undefined && isAnyAdmin) {
          nextPayload.status = patch.status;
        }
        if (patch.notes !== undefined) {
          nextPayload.notes = patch.notes.slice(0, 500);
        }

        await updateOrderRowInDatabase(order.id, nextPayload);
      }
      onOrdersChanged?.();
    } catch (err) {
      console.error('Erro ao atualizar linha da planilha:', err);
      showTempError(formatFirestoreActionError(err));
    }
  };

  const handleDeleteUserOrders = async (userOrders: SpreadsheetOrder[]) => {
    try {
      for (const ord of userOrders) {
        await deleteOrderRowInDatabase(ord.id);
      }
      onOrdersChanged?.();
      showTempFeedback('Registro removido da planilha.');
    } catch (err) {
      console.error('Erro ao excluir pedido:', err);
      showTempError(formatFirestoreActionError(err));
    }
  };

  const handleChangeUserRole = async (targetUser: UserAccount, nextRole: UserRole) => {
    if (!isPleno || targetUser.uid === currentUser.uid) return;
    try {
      if (isSupabaseBackendReady()) {
        await patchSupabaseUser(targetUser.uid, { role: nextRole });
        updateDoc(doc(liteDb, 'users', targetUser.uid), {
          role: nextRole,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
        onUsersChanged?.();
      } else {
        await updateDoc(doc(liteDb, 'users', targetUser.uid), {
          role: nextRole,
          updatedAt: serverTimestamp(),
        });
      }
      showTempFeedback(
        `Permissão de ${targetUser.displayName} atualizada para ${ROLE_LABELS[nextRole]}.`
      );
    } catch (err) {
      console.error('Erro ao atualizar permissão:', err);
      showTempError(formatFirestoreActionError(err));
    }
  };

  const handleToggleUserActive = async (targetUser: UserAccount) => {
    if (!isPleno || targetUser.uid === currentUser.uid) return;
    try {
      if (isSupabaseBackendReady()) {
        await patchSupabaseUser(targetUser.uid, { active: !targetUser.active });
        updateDoc(doc(liteDb, 'users', targetUser.uid), {
          active: !targetUser.active,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
        onUsersChanged?.();
      } else {
        await updateDoc(doc(liteDb, 'users', targetUser.uid), {
          active: !targetUser.active,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      console.error('Erro ao alterar situação do usuário:', err);
      showTempError(formatFirestoreActionError(err));
    }
  };

  const handleDeleteUser = async (targetUser: UserAccount) => {
    if (
      !isPleno ||
      targetUser.uid === currentUser.uid ||
      targetUser.email.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase()
    ) {
      return;
    }
    setDeletingUserUid(targetUser.uid);
    try {
      let authNote = '';
      let authWarning = '';
      if (isSupabaseBackendReady()) {
        const res = await deleteSupabaseUser(targetUser.uid);
        deleteDoc(doc(liteDb, 'users', targetUser.uid)).catch(() => {});
        onUsersChanged?.();
        if (res.authDeleted) {
          authNote = ' (removido também do Authentication do Supabase)';
        } else if (res.authWarning) {
          authWarning = res.authWarning;
        }
      } else {
        await deleteDoc(doc(liteDb, 'users', targetUser.uid));
        onUsersChanged?.();
      }
      setConfirmDeleteUserUid(null);
      if (authWarning) {
        showTempError(authWarning);
      } else {
        showTempFeedback(`Usuário ${targetUser.displayName} excluído${authNote}.`);
      }
    } catch (err) {
      console.error('Erro ao excluir usuário:', err);
      showTempError(formatFirestoreActionError(err));
    } finally {
      setDeletingUserUid(null);
    }
  };

  const handleCreateOtherPerson = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isPleno) return;
    setUserFormError('');

    const trimmedName = newUserName.trim();
    const trimmedEmail = newUserEmail.trim().toLowerCase();
    const trimmedPass = newUserPassword;

    if (trimmedName.length < 2) {
      setUserFormError('Informe o nome completo da pessoa.');
      return;
    }
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setUserFormError('Informe um e-mail válido.');
      return;
    }
    if (trimmedPass && trimmedPass.length < 6) {
      setUserFormError('Se informar senha, ela deve ter no mínimo 6 caracteres.');
      return;
    }

    const alreadyExists = users.some(
      (u) => u.email.toLowerCase() === trimmedEmail
    );
    if (alreadyExists) {
      setUserFormError('Este e-mail já está cadastrado na tabela de usuários abaixo.');
      return;
    }

    setCreatingUser(true);
    try {
      if (trimmedPass.length >= 6) {
        try {
          const created = await createSecondaryAuthUser(
            trimmedName,
            trimmedEmail,
            trimmedPass
          );
          const userDocPath = `users/${created.uid}`;
          let sbAuthNote = '';
          if (isSupabaseBackendReady()) {
            const sbRes = await upsertSupabaseUser({
              uid: created.uid,
              displayName: trimmedName.slice(0, 100),
              email: created.email.slice(0, 150),
              password: trimmedPass,
              role: newUserRole,
              active: true,
            });
            if (sbRes.authStatus?.created) {
              sbAuthNote = ' Usuário criado também no Authentication oficial do Supabase.';
            } else if (sbRes.authStatus?.alreadyExists) {
              sbAuthNote = ' Usuário já existente no Authentication oficial do Supabase.';
            } else if (sbRes.authStatus?.error) {
              sbAuthNote = ` Aviso no Authentication do Supabase: ${sbRes.authStatus.error}`;
            }
            setDoc(doc(liteDb, 'users', created.uid), {
              uid: created.uid,
              displayName: trimmedName.slice(0, 100),
              email: created.email.slice(0, 150),
              role: newUserRole,
              active: true,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            }).catch(() => {});
            onUsersChanged?.();
          } else {
            try {
              await setDoc(doc(liteDb, 'users', created.uid), {
                uid: created.uid,
                displayName: trimmedName.slice(0, 100),
                email: created.email.slice(0, 150),
                role: newUserRole,
                active: true,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
            } catch (fsErr) {
              handleFirestoreError(fsErr, OperationType.CREATE, userDocPath);
            }
          }

          setNewUserName('');
          setNewUserEmail('');
          setNewUserPassword('');
          setNewUserRole('usuario');
          showTempFeedback(
            `Conta criada para ${trimmedName} (${ROLE_LABELS[newUserRole]}). A pessoa já pode entrar com e-mail e senha.${sbAuthNote}`
          );
          return;
        } catch (authErr: unknown) {
          const code =
            typeof authErr === 'object' && authErr !== null && 'code' in authErr
              ? String((authErr as { code: string }).code)
              : '';

          if (
            isSupabaseBackendReady() &&
            (code === 'auth/email-already-in-use' ||
              code === 'auth/operation-not-allowed')
          ) {
            try {
              const sbRes = await upsertSupabaseUser({
                displayName: trimmedName.slice(0, 100),
                email: trimmedEmail.slice(0, 150),
                password: trimmedPass,
                role: newUserRole,
                active: true,
              });
              const createdUid = sbRes.user?.uid;
              if (createdUid) {
                setDoc(doc(liteDb, 'users', createdUid), {
                  uid: createdUid,
                  displayName: trimmedName.slice(0, 100),
                  email: trimmedEmail.slice(0, 150),
                  role: newUserRole,
                  active: true,
                  createdAt: serverTimestamp(),
                  updatedAt: serverTimestamp(),
                }).catch(() => {});
              }
              onUsersChanged?.();
              setNewUserName('');
              setNewUserEmail('');
              setNewUserPassword('');
              setNewUserRole('usuario');
              const sbAuthNote = sbRes.authStatus?.error
                ? ` Aviso no Authentication do Supabase: ${sbRes.authStatus.error}`
                : ' Login ativado diretamente no Authentication do Supabase.';
              showTempFeedback(
                `Conta criada para ${trimmedName} (${ROLE_LABELS[newUserRole]}). A pessoa já pode entrar com e-mail e senha.${sbAuthNote}`
              );
            } catch (sbErr: unknown) {
              const msg =
                sbErr instanceof Error && sbErr.message
                  ? sbErr.message
                  : 'Não foi possível criar a conta diretamente no Supabase.';
              setUserFormError(msg);
            }
            return;
          }

          if (code === 'auth/email-already-in-use') {
            setUserFormError(
              'Este e-mail ainda possui conta no Firebase Auth (a exclusão no app remove do banco de dados, mas contas de outros usuários no Firebase Auth só podem ser removidas no Firebase Console → Authentication → Users).'
            );
            return;
          }
          if (code !== 'auth/operation-not-allowed') {
            setUserFormError(
              'Não foi possível criar login com senha. Verifique os dados ou deixe a senha em branco para pré-cadastrar.'
            );
            return;
          }
          // If auth/operation-not-allowed without Supabase, save invite
          const inviteId = emailToSafeId(trimmedEmail);
          await setDoc(doc(liteDb, 'invites', inviteId), {
            id: inviteId,
            email: trimmedEmail.slice(0, 150),
            displayName: trimmedName.slice(0, 100),
            role: newUserRole,
            createdBy: currentUser.uid,
            createdAt: serverTimestamp(),
          });
          setNewUserName('');
          setNewUserEmail('');
          setNewUserPassword('');
          setUserFormError(
            'O login com E-mail/Senha ainda não foi ativado no Firebase Console (Authentication → Sign-in method → E-mail/senha). Salvei o pré-cadastro com a permissão escolhida para quando essa pessoa entrar com Google!'
          );
          return;
        }
      }

      // No password provided -> save pre-registration invite for Google/first login
      const inviteId = emailToSafeId(trimmedEmail);
      const invitePath = `invites/${inviteId}`;
      if (isSupabaseBackendReady()) {
        await upsertSupabaseInvite({
          id: inviteId,
          email: trimmedEmail.slice(0, 150),
          displayName: trimmedName.slice(0, 100),
          role: newUserRole,
        });
        setDoc(doc(liteDb, 'invites', inviteId), {
          id: inviteId,
          email: trimmedEmail.slice(0, 150),
          displayName: trimmedName.slice(0, 100),
          role: newUserRole,
          createdBy: currentUser.uid,
          createdAt: serverTimestamp(),
        }).catch(() => {});
        onUsersChanged?.();
      } else {
        try {
          await setDoc(doc(liteDb, 'invites', inviteId), {
            id: inviteId,
            email: trimmedEmail.slice(0, 150),
            displayName: trimmedName.slice(0, 100),
            role: newUserRole,
            createdBy: currentUser.uid,
            createdAt: serverTimestamp(),
          });
        } catch (fsErr) {
          handleFirestoreError(fsErr, OperationType.WRITE, invitePath);
        }
      }

      setNewUserName('');
      setNewUserEmail('');
      setNewUserPassword('');
      setNewUserRole('usuario');
      showTempFeedback(
        `Pré-cadastro salvo para ${trimmedName} (${ROLE_LABELS[newUserRole]}). Assim que entrar com este e-mail, receberá o acesso automaticamente.`
      );
    } finally {
      setCreatingUser(false);
    }
  };

  const handleDeleteInvite = async (inviteId: string) => {
    if (!isPleno) return;
    try {
      if (isSupabaseBackendReady()) {
        await deleteSupabaseInvite(inviteId);
        deleteDoc(doc(liteDb, 'invites', inviteId)).catch(() => {});
        onUsersChanged?.();
      } else {
        await deleteDoc(doc(liteDb, 'invites', inviteId));
      }
      showTempFeedback('Pré-cadastro removido.');
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `invites/${inviteId}`);
    }
  };

  const handleCopySql = async () => {
    try {
      await navigator.clipboard.writeText(SUPABASE_SETUP_SQL);
      setSqlCopied(true);
      setTimeout(() => setSqlCopied(false), 2500);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = SUPABASE_SETUP_SQL;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setSqlCopied(true);
      setTimeout(() => setSqlCopied(false), 2500);
    }
  };

  const handleVerifySupabase = async () => {
    if (!onCheckSupabase || checkingSupabase) return;
    setCheckingSupabase(true);
    setErrorMsg('');
    try {
      const st = await onCheckSupabase();
      if (st?.tablesReady) {
        const verifiedTables = st.tableChecks
          .filter((t) => t.exists)
          .map((t) => t.table)
          .join(', ');
        showTempFeedback(
          `Supabase conectado (${st.projectHost})! Todas as ${st.tableChecks.length} tabelas verificadas: ${verifiedTables}.`
        );
      } else if (st?.configured) {
        showTempError(st.message);
      } else {
        showTempError(
          'Defina SUPABASE_URL e SUPABASE_ANON_KEY nas variáveis de ambiente (Secrets) do projeto.'
        );
      }
    } finally {
      setCheckingSupabase(false);
    }
  };

  const handleMigrateClick = async () => {
    if (!onMigrateToSupabase || migratingSupabase) return;
    setMigratingSupabase(true);
    setErrorMsg('');
    try {
      const res = await onMigrateToSupabase();
      if (res.ok) {
        const s = res.summary;
        showTempFeedback(
          s
            ? `Sincronizado com Supabase: ${s.users} usuários, ${s.workspaces} listas e ${s.orders} pedidos.`
            : 'Dados sincronizados com o Supabase.'
        );
      } else {
        showTempError(res.error || 'Não foi possível migrar os dados para o Supabase.');
      }
    } catch (err) {
      showTempError(err instanceof Error ? err.message : 'Erro na migração para o Supabase.');
    } finally {
      setMigratingSupabase(false);
    }
  };

  const handleExportSpreadsheetCSV = () => {
    const headers = [
      'Linha',
      'Responsavel',
      'Email',
      'Nivel Escolar',
      'Turma / Lista',
      'Pessoas',
      'Qtd Unidades',
      'Media Unit. (R$)',
      'Desconto (%)',
      'Valor Final (R$)',
      'Status',
      'Observacoes',
    ];
    const escape = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const rows = spreadsheetUserRows.map((u, idx) => {
      const levelsLabel = u.levelGroups.map((lg) => lg.levelLabel).join(' + ');
      const metaLabel =
        u.levelGroups.length === 1
          ? u.levelGroups[0].levelMetaName
          : `${u.levelGroups.length} níveis`;
      const avgUnit = u.totalPeople > 0 ? u.totalFinalPrice / u.totalPeople : 0;
      return [
        idx + 1,
        escape(u.ownerName),
        escape(u.ownerEmail),
        escape(metaLabel),
        escape(levelsLabel),
        u.totalPeople,
        u.totalUnits,
        avgUnit.toFixed(2).replace('.', ','),
        u.primaryOrder.discountPercent.toFixed(1).replace('.', ','),
        u.totalFinalPrice.toFixed(2).replace('.', ','),
        escape(STATUS_LABELS[u.primaryOrder.status]),
        escape(u.primaryOrder.notes),
      ];
    });
    const csv = [headers.map(escape).join(';'), ...rows.map((r) => r.join(';'))].join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'planilha-banco-dados-coletiva.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Header & Role Overview */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {isAnyAdmin
              ? 'Planilha e Banco de Dados Coletivo'
              : 'Meus Pedidos Enviados'}
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs sm:text-sm text-slate-600 dark:text-slate-400">
            <span className="font-semibold text-slate-900 dark:text-slate-200">
              {currentUser.displayName}
            </span>
            <span aria-hidden="true">·</span>
            <span>{currentUser.email}</span>
            <span aria-hidden="true">·</span>
            <span className="font-semibold text-blue-700 dark:text-blue-400">
              {ROLE_LABELS[currentUser.role]}
            </span>
          </div>
          {!isAnyAdmin && (
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Você visualiza apenas os seus próprios pedidos. Ao enviar, eles são somados automaticamente ao painel dos administradores.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={submitting}
            onClick={handleSendCurrentListToDatabase}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {submitting
                ? 'Enviando...'
                : `Enviar Lista Atual (${activeList.levelLabel})`}
            </span>
          </button>

          {onSendAllOrdersToSpreadsheet && filledLists.length > 1 && (
            <button
              type="button"
              disabled={submitting}
              onClick={handleSendAllListsToDatabase}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {submitting
                  ? 'Enviando...'
                  : `Enviar Todas Preenchidas (${filledLists.length})`}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={handleExportSpreadsheetCSV}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Exportar Planilha (.csv)</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-300"
        >
          {feedback}
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-xs font-medium text-red-700 dark:text-red-300"
        >
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg('')}
            className="font-semibold underline hover:no-underline shrink-0"
          >
            Fechar
          </button>
        </div>
      )}

      {/* Admin-only Supabase Database Integration Panel */}
      {isAnyAdmin && supabaseStatus && (
        <section
          aria-label="Integração com banco de dados Supabase"
          className={`rounded-xl border p-4 space-y-3 ${
            supabaseStatus.tablesReady
              ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20'
              : 'border-amber-200 dark:border-amber-900/60 bg-amber-50/60 dark:bg-amber-950/20'
          }`}
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5">
              <Database
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  supabaseStatus.tablesReady
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-amber-700 dark:text-amber-400'
                }`}
                aria-hidden="true"
              />
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Banco de Dados Supabase
                  </h3>
                  <span
                    className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                      supabaseStatus.tablesReady
                        ? 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-300'
                        : 'bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-300'
                    }`}
                  >
                    {supabaseStatus.tablesReady
                      ? `Ativo (${supabaseStatus.projectHost})`
                      : supabaseStatus.configured && supabaseStatus.connected
                      ? `Conectado (${supabaseStatus.projectHost}) — faltam tabelas`
                      : supabaseStatus.configured
                      ? `Erro de conexão (${supabaseStatus.projectHost})`
                      : 'Aguardando Secrets no servidor'}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                  {supabaseStatus.tablesReady
                    ? 'Usuários, pré-cadastros, listas por nível e pedidos estão sendo salvos automaticamente no Supabase.'
                    : supabaseStatus.message}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {onCheckSupabase && (
                <button
                  type="button"
                  disabled={checkingSupabase}
                  onClick={handleVerifySupabase}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${checkingSupabase ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{checkingSupabase ? 'Verificando...' : 'Verificar conexão'}</span>
                </button>
              )}

              {supabaseStatus.tablesReady && onMigrateToSupabase && (
                <button
                  type="button"
                  disabled={migratingSupabase}
                  onClick={handleMigrateClick}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    {migratingSupabase
                      ? 'Sincronizando...'
                      : 'Sincronizar dados atuais no Supabase'}
                  </span>
                </button>
              )}

              {!supabaseStatus.tablesReady && (
                <>
                  <button
                    type="button"
                    onClick={handleCopySql}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800"
                  >
                    {sqlCopied ? (
                      <>
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>SQL Copiado</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Copiar SQL das Tabelas</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowSqlPreview((prev) => !prev)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    {showSqlPreview ? 'Ocultar SQL' : 'Ver SQL'}
                  </button>
                </>
              )}
            </div>
          </div>

          {!supabaseStatus.configured && (
            <p className="text-xs text-amber-800 dark:text-amber-300">
              Configure <strong>SUPABASE_URL</strong> e <strong>SUPABASE_ANON_KEY</strong> no painel de Secrets / Variáveis de Ambiente do projeto e clique em &ldquo;Verificar conexão&rdquo;.
            </p>
          )}

          {supabaseStatus.tablesReady && supabaseStatus.serviceRoleReady === false && (
            <p className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
              {supabaseStatus.serviceRoleInvalid
                ? 'A chave SUPABASE_SERVICE_ROLE_KEY nos Secrets foi recusada como inválida pelo Supabase. '
                : 'A chave SUPABASE_SERVICE_ROLE_KEY ainda não foi configurada nos Secrets. '}
              Sem uma chave <strong>service_role / secret</strong> válida (copiada em Supabase → Project Settings → API), as contas excluídas saem da tabela do app, mas permanecem em <strong>Authentication → Users</strong> no Supabase.
            </p>
          )}

          {showSqlPreview && !supabaseStatus.tablesReady && (
            <pre className="max-h-64 overflow-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-950 p-3 text-[11px] leading-relaxed text-slate-100">
              <code>{SUPABASE_SETUP_SQL}</code>
            </pre>
          )}
        </section>
      )}

      {/* Sub-navigation tabs when Admin */}
      {isAnyAdmin && (
        <div className="flex items-center gap-1.5 w-fit rounded-lg bg-slate-100 dark:bg-slate-800 p-1">
          <button
            type="button"
            onClick={() => setSubTab('orders')}
            className={`inline-flex items-center gap-2 rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
              subTab === 'orders'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <span>Planilha de Pedidos ({aggregatedByUser.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('users')}
            className={`inline-flex items-center gap-2 rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
              subTab === 'users'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Usuários e Permissões ({users.length})</span>
          </button>
        </div>
      )}

      {/* TAB 1: ORDERS SPREADSHEET */}
      {subTab === 'orders' && (
        <div className="space-y-4">
          {/* Admin-only Clickable Orders by User -> Separated by Grade Levels */}
          {isAnyAdmin && (
            <section
              aria-label="Pedidos recebidos por usuário separados por níveis"
              className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-white dark:bg-slate-900 overflow-hidden"
            >
              <div className="flex flex-col gap-1 border-b border-blue-100 dark:border-blue-900/50 bg-blue-50/70 dark:bg-blue-950/30 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-2.5">
                  <User
                    className="mt-0.5 h-4 w-4 text-blue-700 dark:text-blue-400 shrink-0"
                    aria-hidden="true"
                  />
                  <div>
                    <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Pedidos por Usuário (clique no usuário para ver separado por níveis)
                    </h3>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      Clique em qualquer participante abaixo para abrir todos os pedidos enviados por ele separados por nível escolar.
                    </p>
                  </div>
                </div>
                <span className="font-mono text-xs font-semibold tabular-nums text-blue-700 dark:text-blue-400 shrink-0">
                  {aggregatedByUser.length}{' '}
                  {aggregatedByUser.length === 1 ? 'participante' : 'participantes'}
                </span>
              </div>

              {aggregatedByUser.length === 0 ? (
                <p className="px-4 py-5 text-xs text-slate-500 dark:text-slate-400">
                  Nenhum usuário enviou pedido ainda. Assim que um usuário enviar a lista dele, aparecerá aqui automaticamente.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3">
                    {aggregatedByUser.map((u) => {
                      const isSelected = selectedUserId === u.ownerId;
                      return (
                        <button
                          key={u.ownerId}
                          type="button"
                          onClick={() =>
                            setSelectedUserId(isSelected ? null : u.ownerId)
                          }
                          className={`text-left rounded-lg border p-3.5 transition-all space-y-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                            isSelected
                              ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40 ring-1 ring-blue-600/30'
                              : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60 hover:border-blue-300 dark:hover:border-blue-800 hover:bg-blue-50/30 dark:hover:bg-slate-800/50'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                                {u.ownerName}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                {u.ownerEmail}
                              </div>
                            </div>
                            <span className="inline-flex items-center gap-1 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2 py-0.5 text-[11px] font-semibold text-blue-700 dark:text-blue-400 shrink-0">
                              {isSelected ? (
                                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              <span>
                                {u.levelsCount}{' '}
                                {u.levelsCount === 1 ? 'nível' : 'níveis'}
                              </span>
                            </span>
                          </div>

                          <div className="flex flex-wrap gap-1.5">
                            {u.levelGroups.map((lg) => (
                              <span
                                key={lg.groupKey}
                                className="rounded bg-emerald-100/90 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/70 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800 dark:text-emerald-300"
                              >
                                {lg.levelLabel}
                              </span>
                            ))}
                          </div>

                          <div className="flex items-center justify-between border-t border-slate-200 dark:border-slate-800 pt-2 text-xs">
                            <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                              {formatNumber(u.totalPeople)}{' '}
                              {u.totalPeople === 1 ? 'pessoa' : 'pessoas'} ·{' '}
                              {formatNumber(u.totalUnits)} un
                            </span>
                            <span className="font-mono font-bold tabular-nums text-blue-700 dark:text-blue-400">
                              {formatBRL(u.totalFinalPrice)}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Selected User Detailed Orders Separated by Grade Level */}
                  {selectedUserSummary && (
                    <div className="bg-slate-50/80 dark:bg-slate-950/60 p-4 sm:p-5 space-y-4">
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <Layers
                              className="h-4 w-4 text-blue-700 dark:text-blue-400"
                              aria-hidden="true"
                            />
                            <h4 className="font-display text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100">
                              Pedidos de {selectedUserSummary.ownerName} separados por níveis
                            </h4>
                          </div>
                          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                            {selectedUserSummary.ownerEmail} ·{' '}
                            {selectedUserSummary.levelsCount}{' '}
                            {selectedUserSummary.levelsCount === 1 ? 'nível' : 'níveis'} ·{' '}
                            {formatNumber(selectedUserSummary.totalUnits)} unidades · Total:{' '}
                            <strong className="text-blue-700 dark:text-blue-400">
                              {formatBRL(selectedUserSummary.totalFinalPrice)}
                            </strong>
                          </p>
                        </div>

                        <button
                          type="button"
                          onClick={() => setSelectedUserId(null)}
                          className="inline-flex items-center gap-1 self-start sm:self-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Fechar</span>
                        </button>
                      </div>

                      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                        {selectedUserSummary.levelGroups.map((lvlGroup) => (
                          <div
                            key={lvlGroup.groupKey}
                            className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-white dark:bg-slate-900 overflow-hidden"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-100 dark:border-emerald-900/50 bg-emerald-50/70 dark:bg-emerald-950/30 px-4 py-3">
                              <div>
                                <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
                                  {lvlGroup.levelLabel}
                                </div>
                                <div className="text-[11px] text-slate-600 dark:text-slate-400">
                                  {lvlGroup.levelMetaName} ·{' '}
                                  {formatNumber(lvlGroup.peopleCount)}{' '}
                                  {lvlGroup.peopleCount === 1 ? 'pessoa' : 'pessoas'} ·{' '}
                                  {formatNumber(lvlGroup.unitsCount)} unidades
                                </div>
                              </div>
                              <div className="text-right">
                                <div className="font-mono text-sm font-bold tabular-nums text-blue-700 dark:text-blue-400">
                                  {formatBRL(lvlGroup.totalFinalPrice)}
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                  Unit.: {formatBRL(lvlGroup.unitListPrice)}
                                  {lvlGroup.discountPercent > 0
                                    ? ` (-${lvlGroup.discountPercent}%)`
                                    : ''}
                                </div>
                              </div>
                            </div>

                            <div className="p-4 space-y-3">
                              {lvlGroup.items.length === 0 ? (
                                <p className="text-xs text-slate-500 dark:text-slate-400">
                                  Sem itens detalhados neste nível.
                                </p>
                              ) : (
                                <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
                                  <table className="w-full border-collapse text-left text-xs">
                                    <thead>
                                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/80 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                                        <th className="py-1.5 pl-3 pr-2">Material</th>
                                        <th className="py-1.5 px-2">Marca</th>
                                        <th className="py-1.5 px-2 text-right">Qtd./Criança</th>
                                        <th className="py-1.5 pl-2 pr-3 text-right">Qtd. Total</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                      {lvlGroup.items.map((it) => (
                                        <tr key={it.key}>
                                          <td className="py-1.5 pl-3 pr-2 font-medium text-slate-900 dark:text-slate-100">
                                            {it.name}
                                          </td>
                                          <td className="py-1.5 px-2 text-slate-600 dark:text-slate-400">
                                            {it.brand !== 'Sem marca' ? it.brand : '—'}
                                          </td>
                                          <td className="py-1.5 px-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                                            {it.quantityPerChild !== undefined
                                              ? `${formatNumber(it.quantityPerChild)} ${it.unitLabel}`
                                              : '—'}
                                          </td>
                                          <td className="py-1.5 pl-2 pr-3 text-right font-mono font-semibold tabular-nums text-blue-700 dark:text-blue-400 whitespace-nowrap">
                                            {formatNumber(it.totalQuantity)} {it.unitLabel}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {/* Regular User View: Own Unified Order Separated Discriminately by Level */}
          {!isAnyAdmin && regularUserSummary && (
            <section
              aria-label="Meus pedidos por nível escolar"
              className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-white dark:bg-slate-900 overflow-hidden"
            >
              <div className="flex flex-col gap-1 border-b border-emerald-100 dark:border-emerald-900/50 bg-emerald-50/70 dark:bg-emerald-950/30 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Meu Pedido Único — Níveis Separados (clique para ver os materiais)
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Todos os seus níveis são enviados em um único pedido consolidado para o administrador.
                  </p>
                </div>
                <span className="font-mono text-xs font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                  {regularUserSummary.levelsCount}{' '}
                  {regularUserSummary.levelsCount === 1 ? 'nível enviado' : 'níveis enviados'} ·{' '}
                  {formatBRL(regularUserSummary.totalFinalPrice)}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3">
                {regularUserSummary.levelGroups.map((lvl) => {
                  const isExpanded = expandedUserLevelKey === lvl.groupKey;
                  return (
                    <div
                      key={lvl.groupKey}
                      className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5 space-y-2"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedUserLevelKey(isExpanded ? null : lvl.groupKey)
                        }
                        className="w-full text-left space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
                            {lvl.levelLabel}
                          </span>
                          <span
                            className={`text-[11px] font-semibold ${
                              STATUS_TEXT_CLASS[regularUserSummary.primaryOrder.status]
                            }`}
                          >
                            {STATUS_LABELS[regularUserSummary.primaryOrder.status]}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-mono text-slate-600 dark:text-slate-400">
                            {lvl.peopleCount}{' '}
                            {lvl.peopleCount === 1 ? 'pessoa' : 'pessoas'} ·{' '}
                            {formatNumber(lvl.unitsCount)} un
                          </span>
                          <span className="font-mono font-bold text-blue-700 dark:text-blue-400">
                            {formatBRL(lvl.totalFinalPrice)}
                          </span>
                        </div>
                        <div className="text-[11px] font-semibold text-blue-700 dark:text-blue-400">
                          {isExpanded
                            ? 'Ocultar itens do nível'
                            : `Ver itens enviados (${lvl.items.length})`}
                        </div>
                      </button>

                      {isExpanded && lvl.items.length > 0 && (
                        <div className="border-t border-slate-200 dark:border-slate-800 pt-2 space-y-1">
                          {lvl.items.map((it) => (
                            <div
                              key={it.key}
                              className="flex items-center justify-between gap-2 text-[11px]"
                            >
                              <span className="truncate text-slate-700 dark:text-slate-300">
                                {it.name}
                                {it.brand !== 'Sem marca' ? ` (${it.brand})` : ''}
                              </span>
                              <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 shrink-0">
                                {formatNumber(it.totalQuantity)} {it.unitLabel}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Admin-only Real-Time Aggregation by Grade Level */}
          {isAnyAdmin && (
            <section
              aria-label="Agregado em tempo real por nível escolar"
              className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-white dark:bg-slate-900 overflow-hidden"
            >
              <div className="flex flex-col gap-1 border-b border-emerald-100 dark:border-emerald-900/50 bg-emerald-50/70 dark:bg-emerald-950/30 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Agregado por Nível Escolar (Exclusivo Administradores)
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Todos os pedidos enviados por usuários via navegador ou celular são somados aqui em tempo real por turma e nível.
                  </p>
                </div>
                <span className="font-mono text-xs font-semibold tabular-nums text-emerald-700 dark:text-emerald-400 shrink-0">
                  {orders.length} {orders.length === 1 ? 'pedido recebido' : 'pedidos recebidos'}
                </span>
              </div>

              {aggregatedByLevel.length === 0 ? (
                <p className="px-4 py-5 text-xs text-slate-500 dark:text-slate-400">
                  Ainda não há pedidos enviados pelos usuários para agregar por nível escolar.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
                    {aggregatedByLevel.map((lvl) => {
                      const isExpanded = expandedLevelKey === lvl.groupKey;
                      return (
                        <div
                          key={lvl.groupKey}
                          className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5 space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
                              {lvl.levelName}
                            </span>
                            <span className="font-mono text-xs font-semibold tabular-nums text-emerald-700 dark:text-emerald-400 shrink-0">
                              {lvl.ordersCount} {lvl.ordersCount === 1 ? 'pedido' : 'pedidos'}
                            </span>
                          </div>
                          <div className="grid grid-cols-2 gap-2 text-xs">
                            <div>
                              <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                                Pessoas
                              </span>
                              <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                                {formatNumber(lvl.peopleCount)}
                              </span>
                            </div>
                            <div>
                              <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                                Unidades
                              </span>
                              <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                                {formatNumber(lvl.unitsCount)}
                              </span>
                            </div>
                          </div>
                          <div className="flex items-center justify-between border-t border-slate-200 dark:border-slate-800 pt-2">
                            <span className="font-mono text-sm font-bold tabular-nums text-blue-700 dark:text-blue-400">
                              {formatBRL(lvl.totalFinalPrice)}
                            </span>
                            {lvl.items.length > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedLevelKey(isExpanded ? null : lvl.groupKey)
                                }
                                className="text-[11px] font-semibold text-blue-700 dark:text-blue-400 hover:underline"
                              >
                                {isExpanded
                                  ? 'Ocultar itens'
                                  : `Ver itens (${lvl.items.length})`}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {expandedLevelKey && (
                    (() => {
                      const activeLvl = aggregatedByLevel.find(
                        (l) => l.groupKey === expandedLevelKey
                      );
                      if (!activeLvl) return null;
                      return (
                        <div className="bg-slate-50/70 dark:bg-slate-950/40 px-4 py-3.5 space-y-2">
                          <div className="flex items-center justify-between">
                            <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                              Itens somados em {activeLvl.levelName} ({activeLvl.items.length} tipos)
                            </h4>
                            <button
                              type="button"
                              onClick={() => setExpandedLevelKey(null)}
                              className="text-xs font-medium text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                            >
                              Fechar
                            </button>
                          </div>
                          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                            {activeLvl.items.map((it) => (
                              <div
                                key={it.key}
                                className="flex items-center justify-between gap-2 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                              >
                                <span className="truncate text-slate-800 dark:text-slate-200">
                                  {it.name}
                                  {it.brand !== 'Sem marca' ? ` (${it.brand})` : ''}
                                </span>
                                <span className="font-mono font-semibold tabular-nums text-blue-700 dark:text-blue-400 shrink-0">
                                  {formatNumber(it.totalQuantity)} {it.unitLabel}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })()
                  )}
                </div>
              )}
            </section>
          )}

          {/* Filter Bar */}
          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-1 flex-col gap-3 sm:flex-row sm:items-center">
              <div className="relative flex-1 max-w-md">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filtrar na planilha por responsável, e-mail ou turma..."
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 py-2 pl-9 pr-3 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as OrderStatus | 'all')}
                aria-label="Filtrar por status do pedido"
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 focus:border-blue-600 focus:outline-none"
              >
                <option value="all">Todos os status</option>
                <option value="pendente">Pendente</option>
                <option value="confirmado">Confirmado</option>
                <option value="pago">Pago</option>
                <option value="entregue">Entregue</option>
              </select>
            </div>

            <button
              type="button"
              disabled={submitting}
              onClick={handleAddManualRow}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{isAnyAdmin ? 'Nova Linha Manual' : 'Novo Pedido Manual'}</span>
            </button>
          </div>

          {/* Spreadsheet Grid — 1 unique row per user, click to expand discriminated levels */}
          <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            {spreadsheetUserRows.length === 0 ? (
              <div className="px-6 py-12 text-center">
                <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                  Nenhum registro encontrado na planilha.
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Clique em &quot;Enviar Lista Atual&quot; para gravar sua lista no banco de dados.
                </p>
              </div>
            ) : (
              <div className="spreadsheet-scroll overflow-x-auto overflow-y-auto max-h-[75vh]">
                <table className="w-full min-w-[1780px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-100/95 dark:bg-slate-800/95 font-semibold text-slate-600 dark:text-slate-300">
                      <th className="w-16 min-w-[64px] border-r border-slate-200 dark:border-slate-700 py-3 text-center font-mono">
                        #
                      </th>
                      <th className="min-w-[220px] border-r border-slate-200 dark:border-slate-700 px-3.5 py-3">
                        Responsável (clique p/ abrir)
                      </th>
                      <th className="min-w-[240px] border-r border-slate-200 dark:border-slate-700 px-3.5 py-3">
                        E-mail
                      </th>
                      <th className="min-w-[170px] border-r border-slate-200 dark:border-slate-700 px-3.5 py-3">
                        Níveis
                      </th>
                      <th className="min-w-[210px] border-r border-slate-200 dark:border-slate-700 px-3.5 py-3">
                        Turmas / Listas
                      </th>
                      <th className="min-w-[100px] border-r border-slate-200 dark:border-slate-700 px-3.5 py-3 text-right">
                        Pessoas
                      </th>
                      <th className="min-w-[105px] border-r border-slate-200 dark:border-slate-700 px-3.5 py-3 text-right">
                        Unidades
                      </th>
                      <th className="min-w-[125px] border-r border-slate-200 dark:border-slate-700 px-3.5 py-3 text-right">
                        Unit. Médio
                      </th>
                      <th className="min-w-[85px] border-r border-slate-200 dark:border-slate-700 px-3.5 py-3 text-right">
                        Desc.
                      </th>
                      <th className="min-w-[130px] border-r border-slate-200 dark:border-slate-700 px-3.5 py-3 text-right">
                        Valor Final
                      </th>
                      <th className="min-w-[155px] border-r border-slate-200 dark:border-slate-700 px-3.5 py-3">
                        Status
                      </th>
                      <th className="min-w-[240px] border-r border-slate-200 dark:border-slate-700 px-3.5 py-3">
                        Observações
                      </th>
                      <th className="w-16 min-w-[64px] px-2 py-3 text-center">Ação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {spreadsheetUserRows.map((userRow, idx) => {
                      const order = userRow.primaryOrder;
                      const isSingleDoc = userRow.orders.length === 1;
                      const isRowExpanded = expandedSpreadsheetUserId === userRow.ownerId;
                      const canEditRow =
                        isAnyAdmin ||
                        (userRow.ownerId === currentUser.uid &&
                          order.status === 'pendente');
                      const canDeleteRow =
                        isPleno ||
                        (userRow.ownerId === currentUser.uid &&
                          userRow.orders.every((o) => o.status === 'pendente'));
                      const avgUnit =
                        userRow.totalPeople > 0
                          ? userRow.totalFinalPrice / userRow.totalPeople
                          : 0;

                      return (
                        <Fragment key={userRow.ownerId}>
                          <tr
                            onClick={() =>
                              setExpandedSpreadsheetUserId(
                                isRowExpanded ? null : userRow.ownerId
                              )
                            }
                            className={`cursor-pointer transition-colors ${
                              isRowExpanded
                                ? 'bg-blue-50/70 dark:bg-blue-950/40'
                                : 'hover:bg-blue-50/30 dark:hover:bg-slate-800/50'
                            }`}
                          >
                            <td className="border-r border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 py-2.5 text-center font-mono tabular-nums text-slate-500">
                              <span className="inline-flex items-center gap-1">
                                {isRowExpanded ? (
                                  <ChevronDown className="h-3.5 w-3.5 text-blue-700 dark:text-blue-400" aria-hidden="true" />
                                ) : (
                                  <ChevronRight className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                                )}
                                <span>{idx + 1}</span>
                              </span>
                            </td>

                            {/* Responsável */}
                            <td
                              onClick={(e) => e.stopPropagation()}
                              className="border-r border-slate-200 dark:border-slate-800 px-2.5 py-2"
                            >
                              <div className="flex items-center gap-1.5">
                                {isPleno ? (
                                  <SpreadsheetCellInput
                                    value={userRow.ownerName}
                                    onCommit={(val) =>
                                      handleUpdateUserRowCell(userRow, {
                                        ownerName: val,
                                      })
                                    }
                                    ariaLabel={`Responsável linha ${idx + 1}`}
                                    className="w-full rounded px-2 py-1.5 bg-transparent font-medium text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-1 focus:ring-blue-600"
                                  />
                                ) : (
                                  <span className="px-2 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                    {userRow.ownerName}
                                  </span>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedSpreadsheetUserId(
                                      isRowExpanded ? null : userRow.ownerId
                                    )
                                  }
                                  className="shrink-0 rounded border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/60"
                                >
                                  {isRowExpanded ? 'Fechar' : 'Abrir'}
                                </button>
                              </div>
                            </td>

                            {/* E-mail */}
                            <td className="border-r border-slate-200 dark:border-slate-800 px-3.5 py-2 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                              {userRow.ownerEmail}
                            </td>

                            {/* Níveis */}
                            <td
                              onClick={(e) => {
                                if (isSingleDoc && isAnyAdmin && userRow.levelsCount === 1) {
                                  e.stopPropagation();
                                }
                              }}
                              className="border-r border-slate-200 dark:border-slate-800 px-2.5 py-2"
                            >
                              {isAnyAdmin && isSingleDoc && userRow.levelsCount === 1 ? (
                                <select
                                  value={order.levelKey}
                                  onChange={(e) =>
                                    handleUpdateUserRowCell(userRow, {
                                      levelKey: e.target.value as GradeLevelKey,
                                    })
                                  }
                                  aria-label={`Nível escolar linha ${idx + 1}`}
                                  className="w-full rounded bg-transparent px-2 py-1.5 text-slate-800 dark:text-slate-200 focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-1 focus:ring-blue-600"
                                >
                                  {(Object.keys(GRADE_LEVEL_META) as GradeLevelKey[]).map(
                                    (k) => (
                                      <option key={k} value={k} className="bg-white dark:bg-slate-900">
                                        {GRADE_LEVEL_META[k].shortName}
                                      </option>
                                    )
                                  )}
                                </select>
                              ) : (
                                <span className="px-2 font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                                  {userRow.levelsCount > 1
                                    ? `${userRow.levelsCount} níveis`
                                    : userRow.levelGroups[0]?.levelMetaName ||
                                      GRADE_LEVEL_META[order.levelKey]?.shortName ||
                                      order.levelKey}
                                </span>
                              )}
                            </td>

                            {/* Turmas / Listas */}
                            <td className="border-r border-slate-200 dark:border-slate-800 px-3.5 py-2">
                              <div className="flex flex-wrap items-center gap-1">
                                {userRow.levelGroups.map((lg) => (
                                  <span
                                    key={lg.groupKey}
                                    className="rounded bg-emerald-100/90 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/60 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800 dark:text-emerald-300 whitespace-nowrap"
                                  >
                                    {lg.levelLabel}
                                  </span>
                                ))}
                              </div>
                            </td>

                            {/* Pessoas */}
                            <td
                              onClick={(e) => {
                                if (canEditRow && isSingleDoc && userRow.levelsCount === 1) {
                                  e.stopPropagation();
                                }
                              }}
                              className="border-r border-slate-200 dark:border-slate-800 px-2.5 py-2 text-right font-mono tabular-nums"
                            >
                              {canEditRow && isSingleDoc && userRow.levelsCount === 1 ? (
                                <SpreadsheetCellInput
                                  type="number"
                                  min={1}
                                  max={999}
                                  value={userRow.totalPeople}
                                  onCommit={(val) => {
                                    const v = parseInt(val, 10);
                                    if (!Number.isNaN(v)) {
                                      handleUpdateUserRowCell(userRow, { peopleCount: v });
                                    }
                                  }}
                                  ariaLabel={`Pessoas linha ${idx + 1}`}
                                  className="w-20 rounded bg-transparent px-2 py-1.5 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-1 focus:ring-blue-600"
                                />
                              ) : (
                                <span className="font-semibold text-slate-900 dark:text-slate-100">
                                  {formatNumber(userRow.totalPeople)}
                                </span>
                              )}
                            </td>

                            {/* Unidades */}
                            <td className="border-r border-slate-200 dark:border-slate-800 px-3.5 py-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                              {formatNumber(userRow.totalUnits)}
                            </td>

                            {/* Unit. Médio */}
                            <td
                              onClick={(e) => {
                                if (canEditRow && isSingleDoc && userRow.levelsCount === 1) {
                                  e.stopPropagation();
                                }
                              }}
                              className="border-r border-slate-200 dark:border-slate-800 px-2.5 py-2 text-right font-mono tabular-nums"
                            >
                              {canEditRow && isSingleDoc && userRow.levelsCount === 1 ? (
                                <SpreadsheetCellInput
                                  type="number"
                                  step="0.01"
                                  min={0}
                                  value={order.unitListPrice}
                                  onCommit={(val) => {
                                    const v = parseFloat(val);
                                    if (!Number.isNaN(v)) {
                                      handleUpdateUserRowCell(userRow, {
                                        unitListPrice: v,
                                      });
                                    }
                                  }}
                                  ariaLabel={`Preço unitário lista linha ${idx + 1}`}
                                  className="w-24 rounded bg-transparent px-2 py-1.5 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-1 focus:ring-blue-600"
                                />
                              ) : (
                                <span className="text-slate-900 dark:text-slate-100">
                                  {formatBRL(avgUnit)}
                                </span>
                              )}
                            </td>

                            {/* Desconto */}
                            <td className="border-r border-slate-200 dark:border-slate-800 px-3.5 py-2 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                              {order.discountPercent}%
                            </td>

                            {/* Valor Final */}
                            <td className="border-r border-slate-200 dark:border-slate-800 px-3.5 py-2 text-right font-mono font-semibold tabular-nums text-blue-700 dark:text-blue-400 whitespace-nowrap">
                              {formatBRL(userRow.totalFinalPrice)}
                            </td>

                            {/* Status */}
                            <td
                              onClick={(e) => e.stopPropagation()}
                              className="border-r border-slate-200 dark:border-slate-800 px-2.5 py-2"
                            >
                              {isAnyAdmin ? (
                                <select
                                  value={order.status}
                                  onChange={(e) =>
                                    handleUpdateUserRowCell(userRow, {
                                      status: e.target.value as OrderStatus,
                                    })
                                  }
                                  aria-label={`Status linha ${idx + 1}`}
                                  className={`w-full rounded bg-transparent px-2 py-1.5 font-semibold focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-1 focus:ring-blue-600 ${
                                    STATUS_TEXT_CLASS[order.status]
                                  }`}
                                >
                                  {(Object.keys(STATUS_LABELS) as OrderStatus[]).map(
                                    (st) => (
                                      <option
                                        key={st}
                                        value={st}
                                        className="bg-white dark:bg-slate-900"
                                      >
                                        {STATUS_LABELS[st]}
                                      </option>
                                    )
                                  )}
                                </select>
                              ) : (
                                <span
                                  className={`px-2 font-semibold whitespace-nowrap ${
                                    STATUS_TEXT_CLASS[order.status]
                                  }`}
                                >
                                  {STATUS_LABELS[order.status]}
                                </span>
                              )}
                            </td>

                            {/* Observações */}
                            <td
                              onClick={(e) => e.stopPropagation()}
                              className="border-r border-slate-200 dark:border-slate-800 px-2 py-1.5"
                            >
                              {canEditRow ? (
                                <SpreadsheetCellInput
                                  value={order.notes}
                                  onCommit={(val) =>
                                    handleUpdateUserRowCell(userRow, {
                                      notes: val,
                                    })
                                  }
                                  placeholder="Anotação..."
                                  ariaLabel={`Observações linha ${idx + 1}`}
                                  className="w-full rounded bg-transparent px-1.5 py-1 text-slate-700 dark:text-slate-300 placeholder:text-slate-400 dark:placeholder:text-slate-600 focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-1 focus:ring-blue-600"
                                />
                              ) : (
                                <span className="px-1.5 text-slate-600 dark:text-slate-400">
                                  {order.notes || '—'}
                                </span>
                              )}
                            </td>

                            {/* Delete */}
                            <td
                              onClick={(e) => e.stopPropagation()}
                              className="px-2 py-1.5 text-center"
                            >
                              {canDeleteRow ? (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteUserOrders(userRow.orders)}
                                  title="Excluir pedido"
                                  aria-label={`Excluir pedido de ${userRow.ownerName}`}
                                  className="rounded p-1 text-slate-400 hover:bg-red-50 dark:hover:bg-red-950/50 hover:text-red-600 dark:hover:text-red-400"
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                              ) : (
                                <span className="text-slate-300 dark:text-slate-700">—</span>
                              )}
                            </td>
                          </tr>

                          {/* Expanded Discriminated Breakdown by Level right inside the Spreadsheet */}
                          {isRowExpanded && (
                            <tr key={`${userRow.ownerId}-details`}>
                              <td
                                colSpan={13}
                                className="bg-slate-50/90 dark:bg-slate-950/80 p-4 border-b border-blue-200 dark:border-blue-900/50"
                              >
                                <div className="space-y-3 max-w-6xl">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div>
                                      <h4 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100">
                                        Pedido Discriminado de {userRow.ownerName} ({userRow.levelsCount}{' '}
                                        {userRow.levelsCount === 1 ? 'nível' : 'níveis'})
                                      </h4>
                                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                        {userRow.ownerEmail} · {formatNumber(userRow.totalPeople)}{' '}
                                        {userRow.totalPeople === 1 ? 'pessoa' : 'pessoas'} ·{' '}
                                        {formatNumber(userRow.totalUnits)} unidades · Total:{' '}
                                        <strong className="text-blue-700 dark:text-blue-400">
                                          {formatBRL(userRow.totalFinalPrice)}
                                        </strong>
                                      </p>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => setExpandedSpreadsheetUserId(null)}
                                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                                    >
                                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>Fechar detalhes</span>
                                    </button>
                                  </div>

                                  <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                                    {userRow.levelGroups.map((lvlGroup) => (
                                      <div
                                        key={lvlGroup.groupKey}
                                        className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-white dark:bg-slate-900 overflow-hidden"
                                      >
                                        <div className="flex items-center justify-between gap-2 border-b border-emerald-100 dark:border-emerald-900/50 bg-emerald-50/70 dark:bg-emerald-950/30 px-3.5 py-2.5">
                                          <div>
                                            <div className="text-xs font-bold text-slate-900 dark:text-slate-100">
                                              {lvlGroup.levelLabel}
                                            </div>
                                            <div className="text-[11px] text-slate-600 dark:text-slate-400">
                                              {lvlGroup.levelMetaName} ·{' '}
                                              {formatNumber(lvlGroup.peopleCount)}{' '}
                                              {lvlGroup.peopleCount === 1 ? 'pessoa' : 'pessoas'} ·{' '}
                                              {formatNumber(lvlGroup.unitsCount)} unidades
                                            </div>
                                          </div>
                                          <div className="text-right">
                                            <div className="font-mono text-xs font-bold text-blue-700 dark:text-blue-400">
                                              {formatBRL(lvlGroup.totalFinalPrice)}
                                            </div>
                                            <div className="text-[10px] text-slate-500 dark:text-slate-400">
                                              Unit.: {formatBRL(lvlGroup.unitListPrice)}
                                            </div>
                                          </div>
                                        </div>
                                        <div className="p-3">
                                          {lvlGroup.items.length === 0 ? (
                                            <p className="text-xs text-slate-500">
                                              Sem materiais discriminados neste nível.
                                            </p>
                                          ) : (
                                            <table className="w-full border-collapse text-left text-[11px]">
                                              <thead>
                                                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                                                  <th className="py-1 pr-2">Material</th>
                                                  <th className="py-1 px-2">Marca</th>
                                                  <th className="py-1 px-2 text-right">Qtd./Criança</th>
                                                  <th className="py-1 pl-2 text-right">Qtd. Total</th>
                                                </tr>
                                              </thead>
                                              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                                {lvlGroup.items.map((it) => (
                                                  <tr key={it.key}>
                                                    <td className="py-1 pr-2 font-medium text-slate-900 dark:text-slate-100">
                                                      {it.name}
                                                    </td>
                                                    <td className="py-1 px-2 text-slate-600 dark:text-slate-400">
                                                      {it.brand !== 'Sem marca' ? it.brand : '—'}
                                                    </td>
                                                    <td className="py-1 px-2 text-right font-mono text-slate-600 dark:text-slate-400">
                                                      {it.quantityPerChild !== undefined
                                                        ? `${formatNumber(it.quantityPerChild)} ${it.unitLabel}`
                                                        : '—'}
                                                    </td>
                                                    <td className="py-1 pl-2 text-right font-mono font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                                                      {formatNumber(it.totalQuantity)} {it.unitLabel}
                                                    </td>
                                                  </tr>
                                                ))}
                                              </tbody>
                                            </table>
                                          )}
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 font-semibold text-slate-900 dark:text-slate-100">
                      <td colSpan={5} className="border-r border-slate-200 dark:border-slate-700 px-3 py-2.5">
                        Totais da Planilha ({spreadsheetUserRows.length}{' '}
                        {spreadsheetUserRows.length === 1 ? 'usuário' : 'usuários'})
                      </td>
                      <td className="border-r border-slate-200 dark:border-slate-700 px-3 py-2.5 text-right font-mono tabular-nums">
                        {formatNumber(totals.people)}
                      </td>
                      <td className="border-r border-slate-200 dark:border-slate-700 px-3 py-2.5 text-right font-mono tabular-nums">
                        {formatNumber(totals.units)}
                      </td>
                      <td colSpan={2} className="border-r border-slate-200 dark:border-slate-700 px-3 py-2.5 text-right text-slate-500 dark:text-slate-400 font-normal">
                        Soma Consolidada
                      </td>
                      <td className="border-r border-slate-200 dark:border-slate-700 px-3 py-2.5 text-right font-mono text-sm font-bold tabular-nums text-blue-700 dark:text-blue-400">
                        {formatBRL(totals.final)}
                      </td>
                      <td colSpan={3} />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: USERS & PERMISSIONS (RBAC) */}
      {subTab === 'users' && isAnyAdmin && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 flex items-start gap-3">
            <ShieldCheck
              className="h-5 w-5 text-blue-700 dark:text-blue-400 shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <div className="text-xs sm:text-sm text-slate-600 dark:text-slate-300">
              {isPleno ? (
                <span>
                  Como <strong className="text-slate-900 dark:text-slate-100">Administrador Pleno</strong>, você pode cadastrar novas pessoas diretamente abaixo e definir quem atua como <strong className="text-slate-900 dark:text-slate-100">Administrador Secundário</strong> ou <strong className="text-slate-900 dark:text-slate-100">Usuário</strong>.
                </span>
              ) : (
                <span>
                  Você está visualizando a lista de participantes como <strong className="text-slate-900 dark:text-slate-100">Administrador Secundário</strong>. Apenas o Administrador Pleno pode cadastrar usuários ou alterar permissões.
                </span>
              )}
            </div>
          </div>

          {/* Admin Pleno: Cadastrar outra pessoa */}
          {isPleno && (
            <form
              onSubmit={handleCreateOtherPerson}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4"
            >
              <div className="flex items-center gap-2">
                <UserPlus className="h-4 w-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
                <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Cadastrar nova pessoa
                </h3>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12 lg:items-end">
                <div className="lg:col-span-3">
                  <label
                    htmlFor="new-person-name"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Nome completo
                  </label>
                  <input
                    id="new-person-name"
                    type="text"
                    required
                    value={newUserName}
                    onChange={(e) => setNewUserName(e.target.value)}
                    placeholder="Ex: Ana Paula Lima"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div className="lg:col-span-3">
                  <label
                    htmlFor="new-person-email"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    E-mail
                  </label>
                  <input
                    id="new-person-email"
                    type="email"
                    required
                    value={newUserEmail}
                    onChange={(e) => setNewUserEmail(e.target.value)}
                    placeholder="pessoa@email.com"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div className="lg:col-span-2">
                  <label
                    htmlFor="new-person-password"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Senha (opcional)
                  </label>
                  <input
                    id="new-person-password"
                    type="password"
                    minLength={6}
                    value={newUserPassword}
                    onChange={(e) => setNewUserPassword(e.target.value)}
                    placeholder="Mín. 6 dígitos ou vazio"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div className="lg:col-span-2">
                  <label
                    htmlFor="new-person-role"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Permissão
                  </label>
                  <select
                    id="new-person-role"
                    value={newUserRole}
                    onChange={(e) =>
                      setNewUserRole(e.target.value as 'admin_secundario' | 'usuario')
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-blue-600 focus:outline-none"
                  >
                    <option value="usuario">Usuário</option>
                    <option value="admin_secundario">Administrador Secundário</option>
                  </select>
                </div>

                <div className="lg:col-span-2">
                  <button
                    type="submit"
                    disabled={creatingUser}
                    className="w-full rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-800 disabled:opacity-60 h-[38px] whitespace-nowrap"
                  >
                    {creatingUser ? 'Cadastrando...' : 'Cadastrar Pessoa'}
                  </button>
                </div>
              </div>

              <p className="text-xs text-slate-500 dark:text-slate-400">
                Preencha a senha para criar o acesso com e-mail e senha imediatamente, ou deixe em branco para pré-cadastrar a permissão (quando a pessoa entrar com Google, ela já assume o cargo escolhido).
              </p>

              {userFormError && (
                <div
                  role="alert"
                  className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 px-3.5 py-2.5 text-xs font-medium text-amber-800 dark:text-amber-300"
                >
                  {userFormError}
                </div>
              )}
            </form>
          )}

          {/* Active Registered Users Table */}
          <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/80 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    <th className="py-3 pl-5 pr-3">Nome</th>
                    <th className="py-3 px-3">E-mail</th>
                    <th className="py-3 px-3 w-56">Nível de Acesso</th>
                    <th className="py-3 px-3 w-32">Situação</th>
                    {isPleno && <th className="py-3 pr-5 text-right w-40">Ações</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {users.map((u) => {
                    const isSelf = u.uid === currentUser.uid;
                    const isPrimarySuperAdmin =
                      u.email.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase();
                    const canDeleteUser = isPleno && !isSelf && !isPrimarySuperAdmin;
                    const isConfirmingDelete = confirmDeleteUserUid === u.uid;
                    const isDeleting = deletingUserUid === u.uid;

                    return (
                      <tr
                        key={u.uid}
                        className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                      >
                        <td className="py-3 pl-5 pr-3 font-medium text-slate-900 dark:text-slate-100">
                          {u.displayName}
                          {isSelf && (
                            <span className="ml-2 text-xs font-normal text-slate-400">
                              (Você)
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-600 dark:text-slate-400">
                          {u.email}
                        </td>
                        <td className="py-3 px-3">
                          {isPleno && !isSelf ? (
                            <select
                              value={u.role}
                              onChange={(e) =>
                                handleChangeUserRole(u, e.target.value as UserRole)
                              }
                              aria-label={`Permissão de ${u.displayName}`}
                              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200 focus:border-blue-600 focus:outline-none"
                            >
                              <option value="admin_pleno">Administrador Pleno</option>
                              <option value="admin_secundario">
                                Administrador Secundário
                              </option>
                              <option value="usuario">Usuário</option>
                            </select>
                          ) : (
                            <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                              {ROLE_LABELS[u.role]}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          {isPleno && !isSelf ? (
                            <button
                              type="button"
                              onClick={() => handleToggleUserActive(u)}
                              className={`text-xs font-semibold hover:underline ${
                                u.active
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-600 dark:text-red-400'
                              }`}
                            >
                              {u.active ? 'Ativo' : 'Suspenso'}
                            </button>
                          ) : (
                            <span
                              className={`text-xs font-semibold ${
                                u.active
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-600 dark:text-red-400'
                              }`}
                            >
                              {u.active ? 'Ativo' : 'Suspenso'}
                            </span>
                          )}
                        </td>
                        {isPleno && (
                          <td className="py-3 pr-5 text-right">
                            {canDeleteUser ? (
                              isConfirmingDelete ? (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={isDeleting}
                                    onClick={() => handleDeleteUser(u)}
                                    className="rounded-md bg-red-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-60 whitespace-nowrap"
                                  >
                                    {isDeleting ? 'Excluindo...' : 'Confirmar'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isDeleting}
                                    onClick={() => setConfirmDeleteUserUid(null)}
                                    className="rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                                  >
                                    Cancelar
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteUserUid(u.uid)}
                                  aria-label={`Excluir usuário ${u.displayName}`}
                                  title={`Excluir ${u.displayName}`}
                                  className="inline-flex items-center gap-1 rounded-md p-1.5 text-slate-400 hover:bg-red-50 dark:hover:bg-red-950/50 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                                >
                                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                                </button>
                              )
                            ) : (
                              <span className="text-xs text-slate-400">—</span>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Pending Pre-registered Invites */}
          {invites.length > 0 && (
            <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div className="border-b border-slate-200 dark:border-slate-800 px-5 py-3.5">
                <h4 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Pré-cadastros aguardando primeiro acesso ({invites.length})
                </h4>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/80 text-xs font-semibold text-slate-600 dark:text-slate-300">
                      <th className="py-2.5 pl-5 pr-3">Nome</th>
                      <th className="py-2.5 px-3">E-mail</th>
                      <th className="py-2.5 px-3">Permissão Atribuída</th>
                      {isPleno && <th className="py-2.5 pr-5 text-right w-20">Ação</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {invites.map((inv) => (
                      <tr key={inv.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 pl-5 pr-3 font-medium text-slate-900 dark:text-slate-100">
                          {inv.displayName}
                        </td>
                        <td className="py-2.5 px-3 text-xs text-slate-600 dark:text-slate-400">
                          {inv.email}
                        </td>
                        <td className="py-2.5 px-3 text-xs font-semibold text-blue-700 dark:text-blue-400">
                          {ROLE_LABELS[inv.role]}
                        </td>
                        {isPleno && (
                          <td className="py-2.5 pr-5 text-right">
                            <button
                              type="button"
                              onClick={() => handleDeleteInvite(inv.id)}
                              aria-label={`Remover pré-cadastro de ${inv.displayName}`}
                              className="rounded p-1 text-slate-400 hover:bg-red-50 dark:hover:bg-red-950/50 hover:text-red-600 dark:hover:text-red-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
