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
} from 'firebase/firestore';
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
import { db } from './firebase';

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
    rawMessage.toLowerCase().includes('offline') ||
    rawMessage.toLowerCase().includes('network')
  ) {
    return 'Sem conexão com o servidor do banco de dados no momento. Verifique sua internet e tente novamente.';
  }
  if (code === 'unauthenticated') {
    return 'Sua sessão expirou. Saia e entre novamente para continuar enviando pedidos.';
  }
  if (code === 'invalid-argument') {
    return 'Algum campo do pedido contém valor inválido. Revise os dados da lista e tente novamente.';
  }
  return rawMessage
    ? `Não foi possível salvar no banco de dados: ${rawMessage}`
    : 'Não foi possível salvar no banco de dados. Tente novamente.';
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

function buildLevelEntryFromList(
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
  try {
    const snap = await getDocs(
      query(collection(db, 'orders'), where('ownerId', '==', ownerId))
    );
    return snap.docs.map((d) => d.data() as SpreadsheetOrder);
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

  const safeUid =
    currentUser.uid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100) || 'user';
  const deterministicId = `ord_user_${safeUid}`;

  // Build map of existing level entries from all pending orders of this user
  const mergedLevelsMap = new Map<string, OrderLevelEntry>();
  for (const existingOrder of pendingOrders) {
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

  if (pendingOrders.length > 0) {
    const primaryOrder =
      pendingOrders.find((o) => o.id === deterministicId) ?? pendingOrders[0];
    const extraPendingOrders = pendingOrders.filter(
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

    try {
      await updateDoc(doc(db, 'orders', primaryOrder.id), updatePayload);
      for (const extra of extraPendingOrders) {
        await deleteDoc(doc(db, 'orders', extra.id)).catch(() => {});
      }
      return {
        ok: true,
        mode: 'updated',
        message:
          unified.levels.length > 1
            ? `Pedido único atualizado com ${unified.levels.length} níveis (${unified.levels
                .map((l) => l.levelLabel)
                .join(', ')}) e enviado ao administrador.`
            : `Pedido de "${sentNames[0]}" atualizado e enviado ao administrador.`,
      };
    } catch (err) {
      console.error('Erro ao atualizar pedido único na planilha:', err);
      return {
        ok: false,
        message: formatFirestoreActionError(err),
      };
    }
  }

  const idTakenByNonPending = ownerOrders.some((o) => o.id === deterministicId);
  const newOrderId = idTakenByNonPending
    ? `${deterministicId.slice(0, 110)}_${Date.now()}`
    : deterministicId;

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

  try {
    await setDoc(doc(db, 'orders', newOrderId), createPayload);
    return {
      ok: true,
      mode: 'created',
      message:
        unified.levels.length > 1
          ? `Pedido único criado com ${unified.levels.length} níveis (${sentNames.join(
              ', '
            )}) e enviado para o administrador.`
          : `Pedido de "${sentNames[0]}" enviado para o administrador com sucesso.`,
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

  try {
    await setDoc(doc(db, 'orders', orderId), payload);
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
