import { useEffect, useMemo, useRef, useState } from 'react';
import {
  deleteDoc,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  Download,
  Plus,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { GRADE_LEVEL_META } from '../data/catalog';
import {
  createSecondaryAuthUser,
  db,
  emailToSafeId,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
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
  calculateListSummary,
  formatBRL,
  formatNumber,
} from '../utils/calculations';

interface DatabaseSpreadsheetViewProps {
  currentUser: UserAccount;
  orders: SpreadsheetOrder[];
  users: UserAccount[];
  invites: UserInvite[];
  activeList: GradeList;
  discountPercent: number;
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
  discountPercent,
}: DatabaseSpreadsheetViewProps) {
  const [subTab, setSubTab] = useState<'orders' | 'users'>('orders');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<OrderStatus | 'all'>('all');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [userFormError, setUserFormError] = useState('');
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserRole, setNewUserRole] = useState<'admin_secundario' | 'usuario'>('usuario');
  const [creatingUser, setCreatingUser] = useState(false);

  const isPleno = currentUser.role === 'admin_pleno';
  const isAnyAdmin =
    currentUser.role === 'admin_pleno' ||
    currentUser.role === 'admin_secundario';

  const filteredOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((order) => {
      if (statusFilter !== 'all' && order.status !== statusFilter) return false;
      if (q) {
        const match =
          order.ownerName.toLowerCase().includes(q) ||
          order.ownerEmail.toLowerCase().includes(q) ||
          order.levelLabel.toLowerCase().includes(q) ||
          order.notes.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [orders, search, statusFilter]);

  const totals = useMemo(() => {
    return filteredOrders.reduce(
      (acc, o) => {
        acc.people += o.peopleCount;
        acc.units += o.unitsCount;
        acc.final += o.finalTotalPrice;
        return acc;
      },
      { people: 0, units: 0, final: 0 }
    );
  }, [filteredOrders]);

  const showTempFeedback = (msg: string) => {
    setFeedback(msg);
    setTimeout(() => setFeedback(''), 3500);
  };

  const handleSendCurrentListToDatabase = async () => {
    setSubmitting(true);
    const summary = calculateListSummary(activeList, discountPercent);
    const orderId = `ord_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const activeItems = activeList.items
      .filter((i) => i.quantityPerChild > 0)
      .map((i) => `${i.quantityPerChild * activeList.peopleCount} ${i.unitLabel} ${i.name}${i.brand ? ` (${i.brand})` : ''}`)
      .join('; ')
      .slice(0, 1950);

    const payload = {
      id: orderId,
      ownerId: currentUser.uid,
      ownerName: currentUser.displayName.slice(0, 100) || 'Participante',
      ownerEmail: currentUser.email.slice(0, 150),
      levelKey: activeList.levelKey,
      levelLabel: activeList.levelLabel.slice(0, 120) || 'Lista Escolar',
      peopleCount: Math.max(1, Math.min(999, activeList.peopleCount)),
      itemsCount: summary.activeItemsCount,
      unitsCount: summary.totalPhysicalUnits,
      unitListPrice: Number(summary.perChildFinalTotal.toFixed(2)),
      discountPercent: Number(discountPercent.toFixed(2)),
      finalTotalPrice: Number(summary.groupFinalTotal.toFixed(2)),
      status: 'pendente' as OrderStatus,
      notes: '',
      itemsSummary: activeItems,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      await setDoc(doc(db, 'orders', orderId), payload);
      showTempFeedback('Lista enviada para a planilha do banco de dados.');
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `orders/${orderId}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddManualRow = async () => {
    if (!isAnyAdmin) return;
    setSubmitting(true);
    const orderId = `ord_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const payload = {
      id: orderId,
      ownerId: currentUser.uid,
      ownerName: 'Novo Participante',
      ownerEmail: currentUser.email.slice(0, 150),
      levelKey: 'fund1' as GradeLevelKey,
      levelLabel: 'Fundamental I',
      peopleCount: 1,
      itemsCount: 0,
      unitsCount: 0,
      unitListPrice: 0,
      discountPercent: 0,
      finalTotalPrice: 0,
      status: 'pendente' as OrderStatus,
      notes: 'Lançamento manual na planilha',
      itemsSummary: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      await setDoc(doc(db, 'orders', orderId), payload);
      showTempFeedback('Nova linha adicionada à planilha.');
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `orders/${orderId}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateOrderCell = async (
    order: SpreadsheetOrder,
    patch: Partial<SpreadsheetOrder>
  ) => {
    const path = `orders/${order.id}`;
    try {
      const nextPayload: Record<string, unknown> = {
        updatedAt: serverTimestamp(),
      };
      if (patch.ownerName !== undefined && isPleno) {
        nextPayload.ownerName = patch.ownerName.trim().slice(0, 100) || 'Participante';
      }
      if (patch.levelKey !== undefined) {
        nextPayload.levelKey = patch.levelKey;
      }
      if (patch.levelLabel !== undefined) {
        nextPayload.levelLabel = patch.levelLabel.trim().slice(0, 120) || 'Lista';
      }
      if (patch.peopleCount !== undefined) {
        const people = Math.max(1, Math.min(999, patch.peopleCount));
        nextPayload.peopleCount = people;
        nextPayload.finalTotalPrice = Number((order.unitListPrice * people).toFixed(2));
      }
      if (patch.unitListPrice !== undefined) {
        const unit = Math.max(0, Math.min(1000000, patch.unitListPrice));
        nextPayload.unitListPrice = unit;
        nextPayload.finalTotalPrice = Number((unit * order.peopleCount).toFixed(2));
      }
      if (patch.status !== undefined && isAnyAdmin) {
        nextPayload.status = patch.status;
      }
      if (patch.notes !== undefined) {
        nextPayload.notes = patch.notes.slice(0, 500);
      }

      await updateDoc(doc(db, 'orders', order.id), nextPayload);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  };

  const handleDeleteOrder = async (orderId: string) => {
    const path = `orders/${orderId}`;
    try {
      await deleteDoc(doc(db, 'orders', orderId));
      showTempFeedback('Registro removido da planilha.');
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  };

  const handleChangeUserRole = async (targetUser: UserAccount, nextRole: UserRole) => {
    if (!isPleno || targetUser.uid === currentUser.uid) return;
    const path = `users/${targetUser.uid}`;
    try {
      await updateDoc(doc(db, 'users', targetUser.uid), {
        role: nextRole,
        updatedAt: serverTimestamp(),
      });
      showTempFeedback(
        `Permissão de ${targetUser.displayName} atualizada para ${ROLE_LABELS[nextRole]}.`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  };

  const handleToggleUserActive = async (targetUser: UserAccount) => {
    if (!isPleno || targetUser.uid === currentUser.uid) return;
    const path = `users/${targetUser.uid}`;
    try {
      await updateDoc(doc(db, 'users', targetUser.uid), {
        active: !targetUser.active,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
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
          try {
            await setDoc(doc(db, 'users', created.uid), {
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

          setNewUserName('');
          setNewUserEmail('');
          setNewUserPassword('');
          setNewUserRole('usuario');
          showTempFeedback(
            `Conta criada para ${trimmedName} (${ROLE_LABELS[newUserRole]}). A pessoa já pode entrar com e-mail e senha.`
          );
          return;
        } catch (authErr: unknown) {
          const code =
            typeof authErr === 'object' && authErr !== null && 'code' in authErr
              ? String((authErr as { code: string }).code)
              : '';

          if (code === 'auth/email-already-in-use') {
            setUserFormError('Este e-mail já possui conta no Firebase Auth.');
            return;
          }
          if (code !== 'auth/operation-not-allowed') {
            setUserFormError(
              'Não foi possível criar login com senha. Verifique os dados ou deixe a senha em branco para pré-cadastrar.'
            );
            return;
          }
          // If auth/operation-not-allowed, fall through to create invite + inform admin clearly
          const inviteId = emailToSafeId(trimmedEmail);
          await setDoc(doc(db, 'invites', inviteId), {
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
      try {
        await setDoc(doc(db, 'invites', inviteId), {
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
      await deleteDoc(doc(db, 'invites', inviteId));
      showTempFeedback('Pré-cadastro removido.');
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `invites/${inviteId}`);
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
      'Unit. Lista (R$)',
      'Desconto (%)',
      'Valor Final (R$)',
      'Status',
      'Observacoes',
    ];
    const escape = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const rows = filteredOrders.map((o, idx) => [
      idx + 1,
      escape(o.ownerName),
      escape(o.ownerEmail),
      escape(GRADE_LEVEL_META[o.levelKey]?.shortName || o.levelKey),
      escape(o.levelLabel),
      o.peopleCount,
      o.unitsCount,
      o.unitListPrice.toFixed(2).replace('.', ','),
      o.discountPercent.toFixed(1).replace('.', ','),
      o.finalTotalPrice.toFixed(2).replace('.', ','),
      escape(STATUS_LABELS[o.status]),
      escape(o.notes),
    ]);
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
            Planilha e Banco de Dados Coletivo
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
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={submitting}
            onClick={handleSendCurrentListToDatabase}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Enviar Lista Atual para Planilha</span>
          </button>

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
            <span>Planilha de Pedidos ({orders.length})</span>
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

            {isAnyAdmin && (
              <button
                type="button"
                disabled={submitting}
                onClick={handleAddManualRow}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Nova Linha Manual</span>
              </button>
            )}
          </div>

          {/* Spreadsheet Grid */}
          <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            {filteredOrders.length === 0 ? (
              <div className="px-6 py-12 text-center">
                <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                  Nenhum registro encontrado na planilha.
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Clique em &quot;Enviar Lista Atual para Planilha&quot; para gravar sua lista no banco de dados.
                </p>
              </div>
            ) : (
              <div className="spreadsheet-scroll overflow-x-auto overflow-y-auto max-h-[70vh]">
                <table className="w-full min-w-[1780px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-100/95 dark:bg-slate-800/95 font-semibold text-slate-600 dark:text-slate-300">
                      <th className="w-12 min-w-[48px] border-r border-slate-200 dark:border-slate-700 py-3 text-center font-mono">
                        #
                      </th>
                      <th className="min-w-[210px] border-r border-slate-200 dark:border-slate-700 px-3.5 py-3">
                        Responsável
                      </th>
                      <th className="min-w-[250px] border-r border-slate-200 dark:border-slate-700 px-3.5 py-3">
                        E-mail
                      </th>
                      <th className="min-w-[180px] border-r border-slate-200 dark:border-slate-700 px-3.5 py-3">
                        Nível
                      </th>
                      <th className="min-w-[175px] border-r border-slate-200 dark:border-slate-700 px-3.5 py-3">
                        Turma / Lista
                      </th>
                      <th className="min-w-[100px] border-r border-slate-200 dark:border-slate-700 px-3.5 py-3 text-right">
                        Pessoas
                      </th>
                      <th className="min-w-[105px] border-r border-slate-200 dark:border-slate-700 px-3.5 py-3 text-right">
                        Unidades
                      </th>
                      <th className="min-w-[125px] border-r border-slate-200 dark:border-slate-700 px-3.5 py-3 text-right">
                        Unit. Lista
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
                      <th className="min-w-[260px] border-r border-slate-200 dark:border-slate-700 px-3.5 py-3">
                        Observações
                      </th>
                      <th className="w-16 min-w-[64px] px-2 py-3 text-center">Ação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {filteredOrders.map((order, idx) => {
                      const canEditRow =
                        isAnyAdmin ||
                        (order.ownerId === currentUser.uid &&
                          order.status === 'pendente');
                      const canDeleteRow =
                        isPleno ||
                        (order.ownerId === currentUser.uid &&
                          order.status === 'pendente');

                      return (
                        <tr
                          key={order.id}
                          className="hover:bg-blue-50/30 dark:hover:bg-slate-800/50"
                        >
                          <td className="border-r border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 py-2.5 text-center font-mono tabular-nums text-slate-400">
                            {idx + 1}
                          </td>

                          {/* Responsável */}
                          <td className="border-r border-slate-200 dark:border-slate-800 px-2.5 py-2">
                            {isPleno ? (
                              <SpreadsheetCellInput
                                value={order.ownerName}
                                onCommit={(val) =>
                                  handleUpdateOrderCell(order, {
                                    ownerName: val,
                                  })
                                }
                                ariaLabel={`Responsável linha ${idx + 1}`}
                                className="w-full rounded px-2 py-1.5 bg-transparent font-medium text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-1 focus:ring-blue-600"
                              />
                            ) : (
                              <span className="px-2 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                {order.ownerName}
                              </span>
                            )}
                          </td>

                          {/* E-mail */}
                          <td className="border-r border-slate-200 dark:border-slate-800 px-3.5 py-2 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {order.ownerEmail}
                          </td>

                          {/* Nível */}
                          <td className="border-r border-slate-200 dark:border-slate-800 px-2.5 py-2">
                            {canEditRow ? (
                              <select
                                value={order.levelKey}
                                onChange={(e) =>
                                  handleUpdateOrderCell(order, {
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
                              <span className="px-2 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                                {GRADE_LEVEL_META[order.levelKey]?.shortName ||
                                  order.levelKey}
                              </span>
                            )}
                          </td>

                          {/* Turma / Lista */}
                          <td className="border-r border-slate-200 dark:border-slate-800 px-2.5 py-2">
                            {canEditRow ? (
                              <SpreadsheetCellInput
                                value={order.levelLabel}
                                onCommit={(val) =>
                                  handleUpdateOrderCell(order, {
                                    levelLabel: val,
                                  })
                                }
                                ariaLabel={`Turma linha ${idx + 1}`}
                                className="w-full rounded bg-transparent px-2 py-1.5 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-1 focus:ring-blue-600"
                              />
                            ) : (
                              <span className="px-2 text-slate-800 dark:text-slate-200 whitespace-nowrap">
                                {order.levelLabel}
                              </span>
                            )}
                          </td>

                          {/* Pessoas */}
                          <td className="border-r border-slate-200 dark:border-slate-800 px-2.5 py-2 text-right font-mono tabular-nums">
                            {canEditRow ? (
                              <SpreadsheetCellInput
                                type="number"
                                min={1}
                                max={999}
                                value={order.peopleCount}
                                onCommit={(val) => {
                                  const v = parseInt(val, 10);
                                  if (!Number.isNaN(v)) {
                                    handleUpdateOrderCell(order, { peopleCount: v });
                                  }
                                }}
                                ariaLabel={`Pessoas linha ${idx + 1}`}
                                className="w-20 rounded bg-transparent px-2 py-1.5 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-1 focus:ring-blue-600"
                              />
                            ) : (
                              <span className="text-slate-900 dark:text-slate-100">
                                {order.peopleCount}
                              </span>
                            )}
                          </td>

                          {/* Unidades */}
                          <td className="border-r border-slate-200 dark:border-slate-800 px-3.5 py-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            {formatNumber(order.unitsCount)}
                          </td>

                          {/* Unit. Lista */}
                          <td className="border-r border-slate-200 dark:border-slate-800 px-2.5 py-2 text-right font-mono tabular-nums">
                            {isAnyAdmin ? (
                              <SpreadsheetCellInput
                                type="number"
                                step="0.01"
                                min={0}
                                value={order.unitListPrice}
                                onCommit={(val) => {
                                  const v = parseFloat(val);
                                  if (!Number.isNaN(v)) {
                                    handleUpdateOrderCell(order, {
                                      unitListPrice: v,
                                    });
                                  }
                                }}
                                ariaLabel={`Preço unitário lista linha ${idx + 1}`}
                                className="w-24 rounded bg-transparent px-2 py-1.5 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-950 focus:outline-none focus:ring-1 focus:ring-blue-600"
                              />
                            ) : (
                              <span className="text-slate-900 dark:text-slate-100">
                                {formatBRL(order.unitListPrice)}
                              </span>
                            )}
                          </td>

                          {/* Desconto */}
                          <td className="border-r border-slate-200 dark:border-slate-800 px-3.5 py-2 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                            {order.discountPercent}%
                          </td>

                          {/* Valor Final */}
                          <td className="border-r border-slate-200 dark:border-slate-800 px-3.5 py-2 text-right font-mono font-semibold tabular-nums text-blue-700 dark:text-blue-400 whitespace-nowrap">
                            {formatBRL(order.finalTotalPrice)}
                          </td>

                          {/* Status */}
                          <td className="border-r border-slate-200 dark:border-slate-800 px-2.5 py-2">
                            {isAnyAdmin ? (
                              <select
                                value={order.status}
                                onChange={(e) =>
                                  handleUpdateOrderCell(order, {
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
                          <td className="border-r border-slate-200 dark:border-slate-800 px-2 py-1.5">
                            {canEditRow ? (
                              <SpreadsheetCellInput
                                value={order.notes}
                                onCommit={(val) =>
                                  handleUpdateOrderCell(order, {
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
                          <td className="px-2 py-1.5 text-center">
                            {canDeleteRow ? (
                              <button
                                type="button"
                                onClick={() => handleDeleteOrder(order.id)}
                                title="Excluir linha"
                                aria-label={`Excluir linha ${idx + 1}`}
                                className="rounded p-1 text-slate-400 hover:bg-red-50 dark:hover:bg-red-950/50 hover:text-red-600 dark:hover:text-red-400"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            ) : (
                              <span className="text-slate-300 dark:text-slate-700">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 font-semibold text-slate-900 dark:text-slate-100">
                      <td colSpan={5} className="border-r border-slate-200 dark:border-slate-700 px-3 py-2.5">
                        Totais da Planilha ({filteredOrders.length} registros)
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
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {users.map((u) => {
                    const isSelf = u.uid === currentUser.uid;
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
