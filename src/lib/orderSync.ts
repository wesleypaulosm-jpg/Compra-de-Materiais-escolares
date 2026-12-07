import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore/lite';
import { compareItemNamesAlpha, GRADE_LEVEL_META } from '../data/catalog';
import {
  GradeLevelKey,
  GradeList,
  OrderLevelEntry,
  OrderLevelItem,
  OrderStatus,
  SpreadsheetOrder,
  UserAccount,
} from '../types/stationery';
import { calculateListSummary } from '../utils/calculations';
import { extractOrderLevelEntries } from '../utils/orderAggregation';
import { liteDb } from './firebase';
import {
  deleteSupabaseOrder,
  fetchSupabaseOrders,
  isSupabaseBackendReady,
  patchSupabaseOrder,
  upsertSupabaseOrder,
} from './supabaseClient';

export function formatFirestoreActionError(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code: string }).code)
      : '';
  const rawMessage = err instanceof Error ? err.message : String(err || '');

  if (
    code === 'permission-denied' ||
    rawMessage.toLowerCase().includes('missing or insufficient permissions')
  ) {
    return 'Permissão negada no banco de dados para esta ação. Verifique se você está conectado com sua conta ativa ou clique em "Sincronizar agora".';
  }
  if (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    rawMessage.toLowerCase().includes('offline') ||
    rawMessage.toLowerCase().includes('network') ||
    rawMessage.toLowerCase().includes('tempo esgotado')
  ) {
    return 'Sem resposta rápida do servidor no momento. Verifique sua conexão e tente novamente.';
  }
  if (code === 'unauthenticated') {
    return 'Sua sessão expirou. Saia e entre novamente para continuar enviando pedidos.';
  }
  if (
    code === 'resource-exhausted' ||
    rawMessage.toLowerCase().includes('quota')
  ) {
    return 'A cota diária gratuita de gravações do Firebase foi atingida hoje. O limite reinicia automaticamente amanhã; pedidos enviados em excesso por abas antigas devem ser evitados mantendo a versão atualizada aberta.';
  }
  if (code === 'invalid-argument') {
    return 'Algum campo do pedido contém valor inválido. Revise os dados da lista e tente novamente.';
  }
  return rawMessage
    ? `Não foi possível salvar no banco de dados: ${rawMessage}`
    : 'Não foi possível salvar no banco de dados. Tente novamente.';
}

export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  timeoutMessage = 'Tempo esgotado ao comunicar com o servidor.'
): Promise<T> {
  let timer: number | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => {
          reject(new Error(timeoutMessage));
        }, ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      window.clearTimeout(timer);
    }
  }
}

const VALID_LEVEL_KEYS: GradeLevelKey[] = [
  'infantil',
  'fund1',
  'fund2',
  'medio',
  'personalizado',
];

function safeLevelKey(key: GradeLevelKey): GradeLevelKey {
  return VALID_LEVEL_KEYS.includes(key) ? key : 'personalizado';
}

function clampNumber(
  val: number,
  min: number,
  max: number,
  decimals?: number
): number {
  const safe = Number.isFinite(val) ? val : min;
  const clamped = Math.max(min, Math.min(max, safe));
  if (typeof decimals === 'number') {
    return Number(clamped.toFixed(decimals));
  }
  return Math.round(clamped);
}

const normalizeClass = (val: string) =>
  val.trim().toLowerCase().replace(/\s+/g, ' ');

const levelEntryKey = (levelKey: GradeLevelKey, levelLabel: string) =>
  `${safeLevelKey(levelKey)}__${normalizeClass(levelLabel)}`;

export interface SendOrderResult {
  ok: boolean;
  mode?: 'created' | 'updated';
  message: string;
}

export function buildLevelEntryFromList(
  list: GradeList,
  discountPercent: number
): OrderLevelEntry {
  const activeItemsList = list.items.filter((i) => i.quantityPerChild > 0);
  const levelKey = safeLevelKey(list.levelKey);
  const safeLevelLabel =
    list.levelLabel.trim().slice(0, 120) ||
    GRADE_LEVEL_META[levelKey]?.shortName ||
    'Lista Escolar';
  const safePeopleCount = clampNumber(list.peopleCount, 1, 999);
  const safeDiscountPercent = clampNumber(discountPercent, 0, 90, 2);

  const normalizedList: GradeList = {
    ...list,
    levelKey,
    levelLabel: safeLevelLabel,
    peopleCount: safePeopleCount,
    items: activeItemsList.map((i) => ({
      ...i,
      quantityPerChild: clampNumber(i.quantityPerChild, 0, 999),
      unitPrice: clampNumber(i.unitPrice, 0, 1000000, 2),
    })),
  };

  const summary = calculateListSummary(normalizedList, safeDiscountPercent);

  const items: OrderLevelItem[] = [...normalizedList.items]
    .sort((a, b) => compareItemNamesAlpha(a.name, b.name))
    .map((i) => ({
      name: i.name.trim().slice(0, 180) || 'Material',
      brand: (i.brand || '').trim().slice(0, 80),
      unitLabel: (i.unitLabel || 'un').trim().slice(0, 20) || 'un',
      quantityPerChild: clampNumber(i.quantityPerChild, 1, 999),
      totalQuantity: clampNumber(
        Math.round(i.quantityPerChild * safePeopleCount),
        1,
        999000
      ),
      unitPrice: clampNumber(i.unitPrice, 0, 1000000, 2),
    }));

  return {
    levelKey,
    levelLabel: safeLevelLabel,
    peopleCount: safePeopleCount,
    itemsCount: clampNumber(summary.activeItemsCount, 0, 5000),
    unitsCount: clampNumber(summary.totalPhysicalUnits, 0, 1000000),
    unitListPrice: clampNumber(summary.perChildFinalTotal, 0, 10000000, 2),
    discountPercent: safeDiscountPercent,
    finalTotalPrice: clampNumber(summary.groupFinalTotal, 0, 100000000, 2),
    items,
  };
}

export function areLevelEntriesEqual(
  a: OrderLevelEntry,
  b: OrderLevelEntry
): boolean {
  if (
    a.levelKey !== b.levelKey ||
    normalizeClass(a.levelLabel) !== normalizeClass(b.levelLabel) ||
    a.peopleCount !== b.peopleCount ||
    a.unitsCount !== b.unitsCount ||
    Math.abs(a.unitListPrice - b.unitListPrice) > 0.009 ||
    Math.abs(a.discountPercent - b.discountPercent) > 0.01 ||
    Math.abs(a.finalTotalPrice - b.finalTotalPrice) > 0.009 ||
    a.items.length !== b.items.length
  ) {
    return false;
  }
  for (let i = 0; i < a.items.length; i++) {
    const ia = a.items[i];
    const ib = b.items[i];
    if (
      ia.name !== ib.name ||
      ia.brand !== ib.brand ||
      ia.unitLabel !== ib.unitLabel ||
      ia.quantityPerChild !== ib.quantityPerChild ||
      ia.totalQuantity !== ib.totalQuantity ||
      Math.abs(ia.unitPrice - ib.unitPrice) > 0.009
    ) {
      return false;
    }
  }
  return true;
}

function mergeSameLevelEntries(
  existing: OrderLevelEntry,
  incoming: OrderLevelEntry,
  allowIncrementalSum: boolean
): OrderLevelEntry {
  if (!allowIncrementalSum || existing.items.length === 0) {
    return incoming;
  }

  const incomingNames = new Set(
    incoming.items.map((i) => i.name.trim().toLowerCase())
  );
  const hasOverlap = existing.items.some((ei) =>
    incomingNames.has(ei.name.trim().toLowerCase())
  );

  if (hasOverlap) {
    return incoming;
  }

  const mergedMap = new Map<string, OrderLevelItem>();
  for (const item of [...existing.items, ...incoming.items]) {
    const k = `${item.name.trim().toLowerCase()}__${item.brand
      .trim()
      .toLowerCase()}__${item.unitLabel.trim().toLowerCase()}`;
    const prev = mergedMap.get(k);
    if (prev) {
      prev.totalQuantity += item.totalQuantity;
      prev.quantityPerChild += item.quantityPerChild;
      if (item.unitPrice > 0) prev.unitPrice = item.unitPrice;
    } else {
      mergedMap.set(k, { ...item });
    }
  }

  const mergedItems = Array.from(mergedMap.values()).sort((a, b) =>
    compareItemNamesAlpha(a.name, b.name)
  );
  const mergedPeople = clampNumber(
    Math.max(existing.peopleCount, incoming.peopleCount),
    1,
    10000
  );
  const mergedUnits = clampNumber(
    existing.unitsCount + incoming.unitsCount,
    0,
    1000000
  );
  const mergedUnitListPrice = clampNumber(
    existing.unitListPrice + incoming.unitListPrice,
    0,
    10000000,
    2
  );
  const mergedFinalTotal = clampNumber(
    existing.finalTotalPrice + incoming.finalTotalPrice,
    0,
    100000000,
    2
  );

  return {
    levelKey: incoming.levelKey,
    levelLabel: incoming.levelLabel,
    peopleCount: mergedPeople,
    itemsCount: clampNumber(mergedItems.length, 0, 5000),
    unitsCount: mergedUnits,
    unitListPrice: mergedUnitListPrice,
    discountPercent: incoming.discountPercent,
    finalTotalPrice: mergedFinalTotal,
    items: mergedItems,
  };
}

function buildUnifiedOrderStats(
  levels: OrderLevelEntry[],
  fallbackDiscountPercent: number
) {
  const rankOrder: GradeLevelKey[] = [
    'infantil',
    'fund1',
    'fund2',
    'medio',
    'personalizado',
  ];
  const sortedLevels = [...levels].sort((a, b) => {
    const ra = rankOrder.indexOf(a.levelKey);
    const rb = rankOrder.indexOf(b.levelKey);
    if (ra !== rb) return ra - rb;
    return a.levelLabel.localeCompare(b.levelLabel, 'pt-BR', {
      sensitivity: 'base',
      numeric: true,
    });
  });

  const totalPeople = clampNumber(
    sortedLevels.reduce((acc, l) => acc + l.peopleCount, 0),
    1,
    10000
  );
  const totalItemsCount = clampNumber(
    sortedLevels.reduce((acc, l) => acc + l.itemsCount, 0),
    0,
    5000
  );
  const totalUnitsCount = clampNumber(
    sortedLevels.reduce((acc, l) => acc + l.unitsCount, 0),
    0,
    1000000
  );
  const totalFinalPrice = clampNumber(
    sortedLevels.reduce((acc, l) => acc + l.finalTotalPrice, 0),
    0,
    100000000,
    2
  );
  const unitListPrice =
    sortedLevels.length === 1
      ? clampNumber(sortedLevels[0].unitListPrice, 0, 10000000, 2)
      : clampNumber(
          totalPeople > 0 ? totalFinalPrice / totalPeople : 0,
          0,
          10000000,
          2
        );
  const safeDiscount = clampNumber(
    sortedLevels[0]?.discountPercent ?? fallbackDiscountPercent,
    0,
    90,
    2
  );

  const uniqueKeys = new Set(sortedLevels.map((l) => l.levelKey));
  const unifiedLevelKey: GradeLevelKey =
    uniqueKeys.size === 1
      ? sortedLevels[0].levelKey
      : 'personalizado';
  const unifiedLevelLabel =
    sortedLevels.map((l) => l.levelLabel).join(' + ').slice(0, 120) ||
    'Lista Escolar';

  const itemsSummary = sortedLevels
    .map((lvl) => {
      const itemsText = lvl.items
        .map(
          (i) =>
            `${i.totalQuantity} ${i.unitLabel} ${i.name}${
              i.brand ? ` (${i.brand})` : ''
            }`
        )
        .join('; ');
      return sortedLevels.length > 1
        ? `[${lvl.levelLabel}] ${itemsText}`
        : itemsText;
    })
    .filter(Boolean)
    .join(' | ')
    .slice(0, 95000);

  return {
    levels: sortedLevels,
    levelKey: unifiedLevelKey,
    levelLabel: unifiedLevelLabel,
    peopleCount: totalPeople,
    itemsCount: totalItemsCount,
    unitsCount: totalUnitsCount,
    unitListPrice,
    discountPercent: safeDiscount,
    finalTotalPrice: totalFinalPrice,
    itemsSummary,
  };
}

async function fetchOwnerOrders(
  ownerId: string,
  fallbackOrders: SpreadsheetOrder[]
): Promise<SpreadsheetOrder[]> {
  if (isSupabaseBackendReady()) {
    try {
      const sbOrders = await withTimeout(fetchSupabaseOrders(), 8000);
      return sbOrders.filter((o) => o.ownerId === ownerId);
    } catch {
      return fallbackOrders.filter((o) => o.ownerId === ownerId);
    }
  }
  const ownerQuery = query(collection(liteDb, 'orders'), where('ownerId', '==', ownerId));
  try {
    const serverSnap = await withTimeout(getDocs(ownerQuery), 6000);
    return serverSnap.docs.map((d) => d.data() as SpreadsheetOrder);
  } catch {
    return fallbackOrders.filter((o) => o.ownerId === ownerId);
  }
}

async function upsertUnifiedUserOrder(params: {
  currentUser: UserAccount;
  listsToSend: GradeList[];
  discountPercent: number;
  orders: SpreadsheetOrder[];
  allowIncrementalSum: boolean;
}): Promise<SendOrderResult> {
  const { currentUser, listsToSend, discountPercent, orders, allowIncrementalSum } =
    params;

  const filled = listsToSend.filter((l) =>
    l.items.some((i) => i.quantityPerChild > 0)
  );

  if (filled.length === 0) {
    return {
      ok: false,
      message:
        'Adicione pelo menos 1 item com quantidade maior que zero na lista antes de enviar para o administrador.',
    };
  }

  const safeDiscountPercent = clampNumber(discountPercent, 0, 90, 2);
  const ownerOrders = await fetchOwnerOrders(currentUser.uid, orders);
  const pendingOrders = ownerOrders.filter((o) => o.status === 'pendente');

  const isAdmin =
    currentUser.active &&
    (currentUser.role === 'admin_pleno' ||
      currentUser.role === 'admin_secundario');

  const safeUid =
    currentUser.uid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100) || 'user';
  const deterministicId = `ord_user_${safeUid}`;

  const editableOrders = isAdmin ? ownerOrders : pendingOrders;

  if (!isAdmin && pendingOrders.length === 0 && ownerOrders.length > 0) {
    const existingStatus = ownerOrders[0].status;
    return {
      ok: false,
      message: `Seu pedido único já está com status "${existingStatus}" e não pode ser alterado diretamente. Peça ao administrador para voltar o status para Pendente se precisar editar.`,
    };
  }

  // Build map of existing level entries from all editable orders of this user
  const mergedLevelsMap = new Map<string, OrderLevelEntry>();
  for (const existingOrder of editableOrders) {
    const extracted = extractOrderLevelEntries(existingOrder);
    for (const entry of extracted) {
      if (entry.items.length === 0 && entry.unitsCount === 0) continue;
      const key = levelEntryKey(entry.levelKey, entry.levelLabel);
      const prev = mergedLevelsMap.get(key);
      if (prev) {
        mergedLevelsMap.set(key, mergeSameLevelEntries(prev, entry, true));
      } else {
        mergedLevelsMap.set(key, entry);
      }
    }
  }

  const sentNames: string[] = [];
  for (const list of filled) {
    const incomingEntry = buildLevelEntryFromList(list, safeDiscountPercent);
    sentNames.push(incomingEntry.levelLabel);
    const key = levelEntryKey(incomingEntry.levelKey, incomingEntry.levelLabel);
    const existingEntry = mergedLevelsMap.get(key);
    if (existingEntry) {
      mergedLevelsMap.set(
        key,
        mergeSameLevelEntries(existingEntry, incomingEntry, allowIncrementalSum)
      );
    } else {
      mergedLevelsMap.set(key, incomingEntry);
    }
  }

  const unified = buildUnifiedOrderStats(
    Array.from(mergedLevelsMap.values()),
    safeDiscountPercent
  );

  const safeOwnerName =
    (currentUser.displayName || '').trim().slice(0, 100) || 'Participante';
  const rawEmail = (currentUser.email || '').trim().slice(0, 150);
  const safeOwnerEmail =
    rawEmail.length >= 3 ? rawEmail : 'participante@listacoletiva.local';

  if (editableOrders.length > 0) {
    const primaryOrder =
      editableOrders.find((o) => o.id === deterministicId) ?? editableOrders[0];
    const extraEditableOrders = editableOrders.filter(
      (o) => o.id !== primaryOrder.id
    );

    const updatePayload = {
      levelKey: unified.levelKey,
      levelLabel: unified.levelLabel,
      peopleCount: unified.peopleCount,
      itemsCount: unified.itemsCount,
      unitsCount: unified.unitsCount,
      unitListPrice: unified.unitListPrice,
      discountPercent: unified.discountPercent,
      finalTotalPrice: unified.finalTotalPrice,
      itemsSummary: unified.itemsSummary,
      levels: unified.levels,
      updatedAt: serverTimestamp(),
    };

    const successMsg =
      unified.levels.length > 1
        ? `Pedido único atualizado com ${unified.levels.length} níveis (${unified.levels
            .map((l) => l.levelLabel)
            .join(', ')}) e enviado ao administrador.`
        : `Pedido de "${sentNames[0]}" atualizado e enviado ao administrador.`;

    if (isSupabaseBackendReady()) {
      try {
        await withTimeout(
          upsertSupabaseOrder({
            id: primaryOrder.id,
            ownerId: primaryOrder.ownerId || currentUser.uid,
            ownerName: primaryOrder.ownerName || safeOwnerName,
            ownerEmail: primaryOrder.ownerEmail || safeOwnerEmail,
            status: primaryOrder.status || 'pendente',
            notes: primaryOrder.notes || '',
            levelKey: unified.levelKey,
            levelLabel: unified.levelLabel,
            peopleCount: unified.peopleCount,
            itemsCount: unified.itemsCount,
            unitsCount: unified.unitsCount,
            unitListPrice: unified.unitListPrice,
            discountPercent: unified.discountPercent,
            finalTotalPrice: unified.finalTotalPrice,
            itemsSummary: unified.itemsSummary,
            levels: unified.levels,
          }),
          12000,
          'Tempo esgotado ao atualizar seu pedido no Supabase.'
        );
        for (const extra of extraEditableOrders) {
          if (isAdmin || extra.status === 'pendente') {
            await deleteSupabaseOrder(extra.id).catch(() => {});
          }
        }
        // Best-effort Firestore mirror (never fails Supabase save if Firestore quota is exceeded)
        updateDoc(doc(liteDb, 'orders', primaryOrder.id), updatePayload).catch(() => {});
        return {
          ok: true,
          mode: 'updated',
          message: successMsg,
        };
      } catch (err) {
        console.error('Erro ao atualizar pedido único no Supabase:', err);
        return {
          ok: false,
          message: formatFirestoreActionError(err),
        };
      }
    }

    try {
      await withTimeout(
        updateDoc(doc(liteDb, 'orders', primaryOrder.id), updatePayload),
        12000,
        'Tempo esgotado ao atualizar seu pedido no servidor. Verifique sua conexão e tente novamente.'
      );
      for (const extra of extraEditableOrders) {
        if (isAdmin || extra.status === 'pendente') {
          await deleteDoc(doc(liteDb, 'orders', extra.id)).catch(() => {});
        }
      }
      return {
        ok: true,
        mode: 'updated',
        message: successMsg,
      };
    } catch (err) {
      console.error('Erro ao atualizar pedido único na planilha:', err);
      return {
        ok: false,
        message: formatFirestoreActionError(err),
      };
    }
  }

  const newOrderId = deterministicId;

  const createPayload = {
    id: newOrderId,
    ownerId: currentUser.uid,
    ownerName: safeOwnerName,
    ownerEmail: safeOwnerEmail,
    levelKey: unified.levelKey,
    levelLabel: unified.levelLabel,
    peopleCount: unified.peopleCount,
    itemsCount: unified.itemsCount,
    unitsCount: unified.unitsCount,
    unitListPrice: unified.unitListPrice,
    discountPercent: unified.discountPercent,
    finalTotalPrice: unified.finalTotalPrice,
    status: 'pendente' as OrderStatus,
    notes: '',
    itemsSummary: unified.itemsSummary,
    levels: unified.levels,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  const createdMsg =
    unified.levels.length > 1
      ? `Pedido único criado com ${unified.levels.length} níveis (${sentNames.join(
          ', '
        )}) e enviado para o administrador.`
      : `Pedido de "${sentNames[0]}" enviado para o administrador com sucesso.`;

  if (isSupabaseBackendReady()) {
    try {
      await withTimeout(
        upsertSupabaseOrder({
          ...createPayload,
          createdAt: undefined,
          updatedAt: undefined,
        }),
        12000,
        'Tempo esgotado ao enviar seu pedido para o Supabase.'
      );
      setDoc(doc(liteDb, 'orders', newOrderId), createPayload).catch(() => {});
      return {
        ok: true,
        mode: 'created',
        message: createdMsg,
      };
    } catch (err) {
      console.error('Erro ao criar pedido único no Supabase:', err);
      return {
        ok: false,
        message: formatFirestoreActionError(err),
      };
    }
  }

  try {
    await withTimeout(
      setDoc(doc(liteDb, 'orders', newOrderId), createPayload),
      12000,
      'Tempo esgotado ao enviar seu pedido para o servidor. Verifique sua conexão e tente novamente.'
    );
    return {
      ok: true,
      mode: 'created',
      message: createdMsg,
    };
  } catch (err) {
    console.error('Erro ao criar pedido único na planilha:', err);
    return {
      ok: false,
      message: formatFirestoreActionError(err),
    };
  }
}

export async function sendListToOrdersDatabase(params: {
  currentUser: UserAccount;
  activeList: GradeList;
  discountPercent: number;
  orders: SpreadsheetOrder[];
}): Promise<SendOrderResult> {
  return upsertUnifiedUserOrder({
    currentUser: params.currentUser,
    listsToSend: [params.activeList],
    discountPercent: params.discountPercent,
    orders: params.orders,
    allowIncrementalSum: true,
  });
}

export async function sendAllFilledListsToOrdersDatabase(params: {
  currentUser: UserAccount;
  lists: GradeList[];
  discountPercent: number;
  orders: SpreadsheetOrder[];
}): Promise<SendOrderResult> {
  return upsertUnifiedUserOrder({
    currentUser: params.currentUser,
    listsToSend: params.lists,
    discountPercent: params.discountPercent,
    orders: params.orders,
    allowIncrementalSum: false,
  });
}

export async function syncSentListsToOrdersDatabase(params: {
  currentUser: UserAccount;
  listsToSync: GradeList[];
  discountPercent: number;
  orders: SpreadsheetOrder[];
}): Promise<SendOrderResult> {
  return upsertUnifiedUserOrder({
    currentUser: params.currentUser,
    listsToSend: params.listsToSync,
    discountPercent: params.discountPercent,
    orders: params.orders,
    allowIncrementalSum: false,
  });
}

export async function createManualOrderRow(params: {
  currentUser: UserAccount;
  activeList?: GradeList;
}): Promise<SendOrderResult> {
  const { currentUser, activeList } = params;
  const orderId = `ord_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const levelKey = safeLevelKey(activeList?.levelKey ?? 'fund1');
  const levelLabel =
    activeList?.levelLabel?.trim().slice(0, 120) ||
    GRADE_LEVEL_META[levelKey]?.shortName ||
    'Fundamental I';
  const safeOwnerName =
    (currentUser.displayName || '').trim().slice(0, 100) || 'Participante';
  const rawEmail = (currentUser.email || '').trim().slice(0, 150);
  const safeOwnerEmail =
    rawEmail.length >= 3 ? rawEmail : 'participante@listacoletiva.local';

  const payload = {
    id: orderId,
    ownerId: currentUser.uid,
    ownerName: safeOwnerName,
    ownerEmail: safeOwnerEmail,
    levelKey,
    levelLabel,
    peopleCount: 1,
    itemsCount: 0,
    unitsCount: 0,
    unitListPrice: 0,
    discountPercent: 0,
    finalTotalPrice: 0,
    status: 'pendente' as OrderStatus,
    notes: 'Pedido manual na planilha',
    itemsSummary: '',
    levels: [],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (isSupabaseBackendReady()) {
    try {
      await withTimeout(
        upsertSupabaseOrder({
          ...payload,
          createdAt: undefined,
          updatedAt: undefined,
        }),
        12000,
        'Tempo esgotado ao adicionar linha manual no Supabase.'
      );
      setDoc(doc(liteDb, 'orders', orderId), payload).catch(() => {});
      return {
        ok: true,
        mode: 'created',
        message: 'Nova linha de pedido adicionada à planilha.',
      };
    } catch (err) {
      console.error('Erro ao adicionar linha manual no Supabase:', err);
      return {
        ok: false,
        message: formatFirestoreActionError(err),
      };
    }
  }

  try {
    await withTimeout(
      setDoc(doc(liteDb, 'orders', orderId), payload),
      12000,
      'Tempo esgotado ao adicionar linha manual. Verifique sua conexão e tente novamente.'
    );
    return {
      ok: true,
      mode: 'created',
      message: 'Nova linha de pedido adicionada à planilha.',
    };
  } catch (err) {
    console.error('Erro ao adicionar linha manual:', err);
    return {
      ok: false,
      message: formatFirestoreActionError(err),
    };
  }
}

export async function updateOrderRowInDatabase(
  orderId: string,
  patch: Record<string, unknown>
): Promise<void> {
  if (isSupabaseBackendReady()) {
    await withTimeout(patchSupabaseOrder(orderId, patch), 10000);
    updateDoc(doc(liteDb, 'orders', orderId), {
      ...patch,
      updatedAt: serverTimestamp(),
    }).catch(() => {});
    return;
  }
  await updateDoc(doc(liteDb, 'orders', orderId), {
    ...patch,
    updatedAt: serverTimestamp(),
  });
}

export async function deleteOrderRowInDatabase(orderId: string): Promise<void> {
  if (isSupabaseBackendReady()) {
    await withTimeout(deleteSupabaseOrder(orderId), 10000);
    deleteDoc(doc(liteDb, 'orders', orderId)).catch(() => {});
    return;
  }
  await deleteDoc(doc(liteDb, 'orders', orderId));
}

export async function deleteAssembledLevelFromOrders(params: {
  currentUser: UserAccount;
  orders: SpreadsheetOrder[];
  levelKey: GradeLevelKey;
  levelLabel: string;
  discountPercent: number;
}): Promise<SendOrderResult> {
  const { currentUser, orders, levelKey, levelLabel, discountPercent } = params;
  const targetKey = levelEntryKey(levelKey, levelLabel);
  let affected = 0;

  try {
    for (const order of orders) {
      const entries = extractOrderLevelEntries(order);
      const hasTarget = entries.some(
        (lvl) => levelEntryKey(lvl.levelKey, lvl.levelLabel) === targetKey
      );
      if (!hasTarget) continue;

      const remaining = entries.filter(
        (lvl) => levelEntryKey(lvl.levelKey, lvl.levelLabel) !== targetKey
      );
      affected += 1;

      if (remaining.length === 0) {
        if (currentUser.role === 'admin_pleno') {
          if (isSupabaseBackendReady()) {
            await withTimeout(
              deleteSupabaseOrder(order.id),
              10000,
              'Tempo esgotado ao excluir a lista montada no Supabase.'
            );
            deleteDoc(doc(liteDb, 'orders', order.id)).catch(() => {});
          } else {
            await withTimeout(
              deleteDoc(doc(liteDb, 'orders', order.id)),
              10000,
              'Tempo esgotado ao excluir a lista montada no servidor.'
            );
          }
        } else {
          const emptyPatch = {
            levels: [],
            itemsCount: 0,
            unitsCount: 0,
            unitListPrice: 0,
            finalTotalPrice: 0,
            itemsSummary: '',
          };
          if (isSupabaseBackendReady()) {
            await withTimeout(
              patchSupabaseOrder(order.id, emptyPatch),
              10000,
              'Tempo esgotado ao limpar a lista montada no Supabase.'
            );
            updateDoc(doc(liteDb, 'orders', order.id), {
              ...emptyPatch,
              updatedAt: serverTimestamp(),
            }).catch(() => {});
          } else {
            await withTimeout(
              updateDoc(doc(liteDb, 'orders', order.id), {
                ...emptyPatch,
                updatedAt: serverTimestamp(),
              }),
              10000,
              'Tempo esgotado ao limpar a lista montada no servidor.'
            );
          }
        }
      } else {
        const unified = buildUnifiedOrderStats(remaining, discountPercent);
        if (isSupabaseBackendReady()) {
          await withTimeout(
            patchSupabaseOrder(order.id, unified),
            10000,
            'Tempo esgotado ao atualizar os pedidos da lista montada no Supabase.'
          );
          updateDoc(doc(liteDb, 'orders', order.id), {
            ...unified,
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        } else {
          await withTimeout(
            updateDoc(doc(liteDb, 'orders', order.id), {
              ...unified,
              updatedAt: serverTimestamp(),
            }),
            10000,
            'Tempo esgotado ao atualizar os pedidos da lista montada.'
          );
        }
      }
    }

    return {
      ok: true,
      mode: 'updated',
      message:
        affected > 0
          ? `Lista montada de "${levelLabel}" deletada com sucesso.`
          : `Nenhum pedido encontrado para "${levelLabel}".`,
    };
  } catch (err) {
    console.error('Erro ao deletar lista montada:', err);
    return {
      ok: false,
      message: formatFirestoreActionError(err),
    };
  }
}
