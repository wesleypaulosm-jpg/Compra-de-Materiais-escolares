import {
  collection,
  doc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { GRADE_LEVEL_META } from '../data/catalog';
import {
  GradeLevelKey,
  GradeList,
  OrderStatus,
  SpreadsheetOrder,
  UserAccount,
} from '../types/stationery';
import { calculateListSummary } from '../utils/calculations';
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

function clampNumber(val: number, min: number, max: number, decimals?: number): number {
  const safe = Number.isFinite(val) ? val : min;
  const clamped = Math.max(min, Math.min(max, safe));
  if (typeof decimals === 'number') {
    return Number(clamped.toFixed(decimals));
  }
  return Math.round(clamped);
}

const normalizeClass = (val: string) =>
  val.trim().toLowerCase().replace(/\s+/g, ' ');

export interface SendOrderResult {
  ok: boolean;
  mode?: 'created' | 'updated';
  message: string;
}

export async function sendListToOrdersDatabase(params: {
  currentUser: UserAccount;
  activeList: GradeList;
  discountPercent: number;
  orders: SpreadsheetOrder[];
}): Promise<SendOrderResult> {
  const { currentUser, activeList, discountPercent, orders } = params;

  const activeItemsList = activeList.items.filter((i) => i.quantityPerChild > 0);
  if (activeItemsList.length === 0) {
    return {
      ok: false,
      message:
        'Adicione pelo menos 1 item com quantidade maior que zero na lista antes de enviar para o administrador.',
    };
  }

  const levelKey = safeLevelKey(activeList.levelKey);
  const safeLevelLabel =
    activeList.levelLabel.trim().slice(0, 120) ||
    GRADE_LEVEL_META[levelKey]?.shortName ||
    'Lista Escolar';
  const safePeopleCount = clampNumber(activeList.peopleCount, 1, 999);
  const safeDiscountPercent = clampNumber(discountPercent, 0, 90, 2);

  const normalizedList: GradeList = {
    ...activeList,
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

  const activeItemsText = normalizedList.items
    .map(
      (i) =>
        `${Math.max(1, Math.round(i.quantityPerChild * safePeopleCount))} ${
          (i.unitLabel || 'un').trim() || 'un'
        } ${i.name.trim()}${i.brand?.trim() ? ` (${i.brand.trim()})` : ''}`
    )
    .join('; ')
    .slice(0, 1900);

  // Check local orders first, then query server owner orders if needed to avoid duplicates
  let ownerOrders = orders.filter((o) => o.ownerId === currentUser.uid);
  if (ownerOrders.length === 0) {
    try {
      const snap = await getDocs(
        query(collection(db, 'orders'), where('ownerId', '==', currentUser.uid))
      );
      ownerOrders = snap.docs.map((d) => d.data() as SpreadsheetOrder);
    } catch {
      // Fall back to empty list if server check fails; create path will still execute
    }
  }

  const existingSameClass = ownerOrders.find(
    (o) =>
      o.ownerId === currentUser.uid &&
      o.status === 'pendente' &&
      o.levelKey === levelKey &&
      normalizeClass(o.levelLabel) === normalizeClass(safeLevelLabel)
  );

  if (existingSameClass) {
    const parseSummary = (text: string) =>
      text
        .split(';')
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => {
          const m = p.match(/^(\d+)\s+(\S+)\s+(.+?)(?:\s+\(([^()]+)\))?$/);
          if (m) {
            return {
              quantity: Math.max(1, parseInt(m[1], 10) || 1),
              unitLabel: m[2].trim(),
              name: m[3].trim(),
              brand: (m[4] || '').trim(),
            };
          }
          return { quantity: 1, unitLabel: 'un', name: p, brand: '' };
        });

    const existingParsed = parseSummary(existingSameClass.itemsSummary || '');
    const activeNamesSet = new Set(
      normalizedList.items.map((i) => i.name.trim().toLowerCase())
    );
    const hasOverlapWithExisting = existingParsed.some((ep) =>
      activeNamesSet.has(ep.name.trim().toLowerCase())
    );

    let nextItemsCount = clampNumber(summary.activeItemsCount, 0, 500);
    let nextUnitsCount = clampNumber(summary.totalPhysicalUnits, 0, 100000);
    let nextUnitListPrice = clampNumber(summary.perChildFinalTotal, 0, 1000000, 2);
    let nextFinalTotalPrice = clampNumber(summary.groupFinalTotal, 0, 100000000, 2);
    let nextPeopleCount = safePeopleCount;
    let nextItemsSummary = activeItemsText;

    if (!hasOverlapWithExisting && existingParsed.length > 0) {
      const merged = new Map<
        string,
        { quantity: number; unitLabel: string; name: string; brand: string }
      >();
      for (const ep of existingParsed) {
        const k = `${ep.name.toLowerCase()}__${ep.brand.toLowerCase()}__${ep.unitLabel.toLowerCase()}`;
        const prev = merged.get(k);
        if (prev) {
          prev.quantity += ep.quantity;
        } else {
          merged.set(k, { ...ep });
        }
      }
      for (const item of normalizedList.items) {
        const k = `${item.name.trim().toLowerCase()}__${(item.brand || '')
          .trim()
          .toLowerCase()}__${(item.unitLabel || 'un').trim().toLowerCase()}`;
        const addQty = Math.max(1, Math.round(item.quantityPerChild * safePeopleCount));
        const prev = merged.get(k);
        if (prev) {
          prev.quantity += addQty;
        } else {
          merged.set(k, {
            quantity: addQty,
            unitLabel: (item.unitLabel || 'un').trim() || 'un',
            name: item.name.trim(),
            brand: (item.brand || '').trim(),
          });
        }
      }

      nextItemsCount = clampNumber(merged.size, 0, 500);
      nextUnitsCount = clampNumber(
        (existingSameClass.unitsCount || 0) + summary.totalPhysicalUnits,
        0,
        100000
      );
      nextUnitListPrice = clampNumber(
        (existingSameClass.unitListPrice || 0) + summary.perChildFinalTotal,
        0,
        1000000,
        2
      );
      nextFinalTotalPrice = clampNumber(
        (existingSameClass.finalTotalPrice || 0) + summary.groupFinalTotal,
        0,
        100000000,
        2
      );
      nextPeopleCount = clampNumber(
        Math.max(existingSameClass.peopleCount || 1, safePeopleCount),
        1,
        999
      );
      nextItemsSummary = Array.from(merged.values())
        .map(
          (m) =>
            `${m.quantity} ${m.unitLabel} ${m.name}${
              m.brand ? ` (${m.brand})` : ''
            }`
        )
        .join('; ')
        .slice(0, 1900);
    }

    const updatePayload = {
      levelKey,
      levelLabel: safeLevelLabel,
      peopleCount: nextPeopleCount,
      itemsCount: nextItemsCount,
      unitsCount: nextUnitsCount,
      unitListPrice: nextUnitListPrice,
      discountPercent: safeDiscountPercent,
      finalTotalPrice: nextFinalTotalPrice,
      itemsSummary: nextItemsSummary,
      updatedAt: serverTimestamp(),
    };

    try {
      await updateDoc(
        doc(db, 'orders', existingSameClass.id),
        updatePayload
      );
      return {
        ok: true,
        mode: 'updated',
        message: `Pedido da turma "${safeLevelLabel}" atualizado e enviado ao administrador.`,
      };
    } catch (err) {
      console.error('Erro ao atualizar pedido na planilha:', err);
      return {
        ok: false,
        message: formatFirestoreActionError(err),
      };
    }
  }

  const orderId = `ord_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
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
    levelLabel: safeLevelLabel,
    peopleCount: safePeopleCount,
    itemsCount: clampNumber(summary.activeItemsCount, 0, 500),
    unitsCount: clampNumber(summary.totalPhysicalUnits, 0, 100000),
    unitListPrice: clampNumber(summary.perChildFinalTotal, 0, 1000000, 2),
    discountPercent: safeDiscountPercent,
    finalTotalPrice: clampNumber(summary.groupFinalTotal, 0, 100000000, 2),
    status: 'pendente' as OrderStatus,
    notes: '',
    itemsSummary: activeItemsText,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'orders', orderId), payload);
    return {
      ok: true,
      mode: 'created',
      message: `Pedido da turma "${safeLevelLabel}" enviado para o administrador com sucesso.`,
    };
  } catch (err) {
    console.error('Erro ao criar pedido na planilha:', err);
    return {
      ok: false,
      message: formatFirestoreActionError(err),
    };
  }
}

export async function sendAllFilledListsToOrdersDatabase(params: {
  currentUser: UserAccount;
  lists: GradeList[];
  discountPercent: number;
  orders: SpreadsheetOrder[];
}): Promise<SendOrderResult> {
  const { currentUser, lists, discountPercent, orders } = params;
  const filledLists = lists.filter((l) =>
    l.items.some((item) => item.quantityPerChild > 0)
  );

  if (filledLists.length === 0) {
    return {
      ok: false,
      message:
        'Adicione pelo menos 1 item em alguma turma antes de enviar seus pedidos para o administrador.',
    };
  }

  let ownerOrders = orders.filter((o) => o.ownerId === currentUser.uid);
  if (ownerOrders.length === 0) {
    try {
      const snap = await getDocs(
        query(collection(db, 'orders'), where('ownerId', '==', currentUser.uid))
      );
      ownerOrders = snap.docs.map((d) => d.data() as SpreadsheetOrder);
    } catch {
      // Non-blocking fallback
    }
  }

  let sentCount = 0;
  let createdCount = 0;
  let updatedCount = 0;
  const sentNames: string[] = [];

  for (const list of filledLists) {
    const res = await sendListToOrdersDatabase({
      currentUser,
      activeList: list,
      discountPercent,
      orders: ownerOrders,
    });
    if (!res.ok) {
      return res;
    }
    sentCount += 1;
    if (res.mode === 'created') createdCount += 1;
    if (res.mode === 'updated') updatedCount += 1;
    sentNames.push(list.levelLabel);
  }

  if (sentCount === 1) {
    return {
      ok: true,
      mode: createdCount > 0 ? 'created' : 'updated',
      message: `Sua lista de "${sentNames[0]}" foi enviada para o administrador com sucesso.`,
    };
  }

  return {
    ok: true,
    mode: createdCount > 0 ? 'created' : 'updated',
    message: `${sentCount} listas enviadas para o administrador (${sentNames.join(', ')}).`,
  };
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
