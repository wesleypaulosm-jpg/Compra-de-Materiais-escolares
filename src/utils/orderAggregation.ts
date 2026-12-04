import { compareItemNamesAlpha, GRADE_LEVEL_META } from '../data/catalog';
import {
  GradeLevelKey,
  GradeList,
  OrderLevelEntry,
  OrderLevelItem,
  SpreadsheetOrder,
} from '../types/stationery';
import { formatBRL, formatNumber } from './calculations';

export interface ParsedSummaryItem {
  quantity: number;
  unitLabel: string;
  name: string;
  brand: string;
}

export interface AggregatedLevelItem {
  key: string;
  name: string;
  brand: string;
  unitLabel: string;
  totalQuantity: number;
  quantityPerChild?: number;
  unitPrice?: number;
}

export interface AggregatedGradeLevel {
  groupKey: string;
  levelKey: GradeLevelKey;
  levelLabel: string;
  levelName: string;
  ordersCount: number;
  peopleCount: number;
  unitsCount: number;
  totalFinalPrice: number;
  averagePerPerson: number;
  orders: SpreadsheetOrder[];
  items: AggregatedLevelItem[];
}

export interface AggregatedOrderItemRow {
  key: string;
  name: string;
  brand: string;
  unitLabel: string;
  totalQuantity: number;
  levelsBreakdown: { levelName: string; quantity: number }[];
}

export interface UserLevelOrdersGroup {
  groupKey: string;
  levelKey: GradeLevelKey;
  levelLabel: string;
  levelMetaName: string;
  ordersCount: number;
  peopleCount: number;
  unitsCount: number;
  unitListPrice: number;
  discountPercent: number;
  totalFinalPrice: number;
  orders: SpreadsheetOrder[];
  items: AggregatedLevelItem[];
}

export interface AggregatedUserOrders {
  ownerId: string;
  ownerName: string;
  ownerEmail: string;
  ordersCount: number;
  levelsCount: number;
  totalPeople: number;
  totalUnits: number;
  totalFinalPrice: number;
  orders: SpreadsheetOrder[];
  primaryOrder: SpreadsheetOrder;
  levelGroups: UserLevelOrdersGroup[];
}

const LEVEL_ORDER: GradeLevelKey[] = [
  'infantil',
  'fund1',
  'fund2',
  'medio',
  'personalizado',
];

function levelRank(key: GradeLevelKey): number {
  const idx = LEVEL_ORDER.indexOf(key);
  return idx === -1 ? LEVEL_ORDER.length : idx;
}

function safeLevelKey(key: GradeLevelKey): GradeLevelKey {
  return LEVEL_ORDER.includes(key) ? key : 'personalizado';
}

export function parseOrderItemsSummary(summary: string): ParsedSummaryItem[] {
  if (!summary || !summary.trim()) return [];
  const cleanedSummary = summary
    .split('|')
    .map((chunk) => chunk.replace(/^\s*\[[^\]]+\]\s*/, '').trim())
    .filter(Boolean)
    .join('; ');

  return cleanedSummary
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const match = part.match(/^(\d+)\s+(\S+)\s+(.+?)(?:\s+\(([^()]+)\))?$/);
      if (match) {
        return {
          quantity: Math.max(1, parseInt(match[1], 10) || 1),
          unitLabel: match[2].trim() || 'un',
          name: match[3].trim(),
          brand: (match[4] || '').trim(),
        };
      }
      return {
        quantity: 1,
        unitLabel: 'un',
        name: part,
        brand: '',
      };
    });
}

export function extractOrderLevelEntries(order: SpreadsheetOrder): OrderLevelEntry[] {
  if (Array.isArray(order.levels) && order.levels.length > 0) {
    return order.levels.map((lvl) => {
      const safeKey = safeLevelKey(lvl.levelKey);
      const cleanLabel =
        (lvl.levelLabel || '').trim() ||
        GRADE_LEVEL_META[safeKey]?.shortName ||
        'Lista Escolar';
      const items: OrderLevelItem[] = Array.isArray(lvl.items)
        ? lvl.items
            .filter((it) => it && typeof it.name === 'string' && it.name.trim())
            .map((it) => ({
              name: it.name.trim(),
              brand: (it.brand || '').trim(),
              unitLabel: (it.unitLabel || 'un').trim() || 'un',
              quantityPerChild: Number(it.quantityPerChild) || 0,
              totalQuantity: Math.max(1, Number(it.totalQuantity) || 1),
              unitPrice: Number(it.unitPrice) || 0,
            }))
        : [];
      return {
        levelKey: safeKey,
        levelLabel: cleanLabel,
        peopleCount: Math.max(1, Number(lvl.peopleCount) || 1),
        itemsCount: Number(lvl.itemsCount) || items.length,
        unitsCount:
          Number(lvl.unitsCount) ||
          items.reduce((acc, it) => acc + it.totalQuantity, 0),
        unitListPrice: Number(lvl.unitListPrice) || 0,
        discountPercent: Number(lvl.discountPercent) || 0,
        finalTotalPrice: Number(lvl.finalTotalPrice) || 0,
        items,
      };
    });
  }

  if (
    Array.isArray(order.levels) &&
    order.levels.length === 0 &&
    (order.unitsCount || 0) === 0 &&
    !(order.itemsSummary || '').trim()
  ) {
    return [];
  }

  // Fallback for legacy single-level orders without structured `levels` array
  const safeKey = safeLevelKey(order.levelKey);
  const cleanLabel =
    order.levelLabel?.trim() ||
    GRADE_LEVEL_META[safeKey]?.shortName ||
    'Lista Escolar';
  const people = Math.max(1, order.peopleCount || 1);
  const parsedItems = parseOrderItemsSummary(order.itemsSummary || '');
  const items: OrderLevelItem[] = parsedItems.map((p) => ({
    name: p.name,
    brand: p.brand,
    unitLabel: p.unitLabel,
    quantityPerChild: Math.max(1, Math.round(p.quantity / people)),
    totalQuantity: p.quantity,
    unitPrice: 0,
  }));

  return [
    {
      levelKey: safeKey,
      levelLabel: cleanLabel,
      peopleCount: people,
      itemsCount: order.itemsCount || items.length,
      unitsCount:
        order.unitsCount || items.reduce((acc, it) => acc + it.totalQuantity, 0),
      unitListPrice: order.unitListPrice || 0,
      discountPercent: order.discountPercent || 0,
      finalTotalPrice: order.finalTotalPrice || 0,
      items,
    },
  ];
}

function mergeItemsList(itemsList: OrderLevelItem[]): AggregatedLevelItem[] {
  const itemMap = new Map<string, AggregatedLevelItem>();
  for (const item of itemsList) {
    const cleanBrand = item.brand || 'Sem marca';
    const itemKey = `${item.name.toLowerCase()}__${cleanBrand.toLowerCase()}__${item.unitLabel.toLowerCase()}`;
    const existing = itemMap.get(itemKey);
    if (existing) {
      existing.totalQuantity += item.totalQuantity;
      if (item.quantityPerChild > 0 && !existing.quantityPerChild) {
        existing.quantityPerChild = item.quantityPerChild;
      }
      if (item.unitPrice > 0 && !existing.unitPrice) {
        existing.unitPrice = item.unitPrice;
      }
    } else {
      itemMap.set(itemKey, {
        key: itemKey,
        name: item.name,
        brand: cleanBrand,
        unitLabel: item.unitLabel,
        totalQuantity: item.totalQuantity,
        quantityPerChild: item.quantityPerChild > 0 ? item.quantityPerChild : undefined,
        unitPrice: item.unitPrice > 0 ? item.unitPrice : undefined,
      });
    }
  }
  return Array.from(itemMap.values()).sort((a, b) =>
    compareItemNamesAlpha(a.name, b.name)
  );
}

export function aggregateOrdersByGradeLevel(
  orders: SpreadsheetOrder[]
): AggregatedGradeLevel[] {
  const byGroup = new Map<
    string,
    {
      levelKey: GradeLevelKey;
      levelLabel: string;
      peopleCount: number;
      unitsCount: number;
      totalFinalPrice: number;
      orderIds: Set<string>;
      orders: SpreadsheetOrder[];
      rawItems: OrderLevelItem[];
    }
  >();

  for (const order of orders) {
    const entries = extractOrderLevelEntries(order);
    for (const entry of entries) {
      const groupKey = `${entry.levelKey}__${entry.levelLabel.toLowerCase()}`;
      let group = byGroup.get(groupKey);
      if (!group) {
        group = {
          levelKey: entry.levelKey,
          levelLabel: entry.levelLabel,
          peopleCount: 0,
          unitsCount: 0,
          totalFinalPrice: 0,
          orderIds: new Set<string>(),
          orders: [],
          rawItems: [],
        };
        byGroup.set(groupKey, group);
      }
      group.peopleCount += entry.peopleCount;
      group.unitsCount += entry.unitsCount;
      group.totalFinalPrice += entry.finalTotalPrice;
      if (!group.orderIds.has(order.id)) {
        group.orderIds.add(order.id);
        group.orders.push(order);
      }
      group.rawItems.push(...entry.items);
    }
  }

  const result: AggregatedGradeLevel[] = [];

  for (const [groupKey, group] of byGroup.entries()) {
    const metaName = GRADE_LEVEL_META[group.levelKey]?.shortName || group.levelKey;
    const displayLevelName =
      group.levelLabel.toLowerCase() === metaName.toLowerCase()
        ? GRADE_LEVEL_META[group.levelKey]?.name || group.levelLabel
        : `${group.levelLabel} (${metaName})`;

    result.push({
      groupKey,
      levelKey: group.levelKey,
      levelLabel: group.levelLabel,
      levelName: displayLevelName,
      ordersCount: group.orders.length,
      peopleCount: group.peopleCount,
      unitsCount: group.unitsCount,
      totalFinalPrice: group.totalFinalPrice,
      averagePerPerson:
        group.peopleCount > 0 ? group.totalFinalPrice / group.peopleCount : 0,
      orders: group.orders,
      items: mergeItemsList(group.rawItems),
    });
  }

  return result.sort((a, b) => {
    const rankDiff = levelRank(a.levelKey) - levelRank(b.levelKey);
    if (rankDiff !== 0) return rankDiff;
    return a.levelLabel.localeCompare(b.levelLabel, 'pt-BR', {
      sensitivity: 'base',
      numeric: true,
    });
  });
}

export function aggregateOrdersByUser(
  orders: SpreadsheetOrder[]
): AggregatedUserOrders[] {
  const byUser = new Map<
    string,
    {
      ownerId: string;
      ownerName: string;
      ownerEmail: string;
      orders: SpreadsheetOrder[];
    }
  >();

  for (const order of orders) {
    const userKey = order.ownerId || order.ownerEmail || order.ownerName;
    const existing = byUser.get(userKey);
    if (existing) {
      existing.orders.push(order);
    } else {
      byUser.set(userKey, {
        ownerId: order.ownerId,
        ownerName: order.ownerName || 'Participante',
        ownerEmail: order.ownerEmail || '',
        orders: [order],
      });
    }
  }

  const users: AggregatedUserOrders[] = [];

  for (const userEntry of byUser.values()) {
    const levelMap = new Map<
      string,
      {
        levelKey: GradeLevelKey;
        levelLabel: string;
        peopleCount: number;
        unitsCount: number;
        unitListPriceSum: number;
        unitListPriceEntries: number;
        discountPercent: number;
        totalFinalPrice: number;
        orderIds: Set<string>;
        orders: SpreadsheetOrder[];
        rawItems: OrderLevelItem[];
      }
    >();

    let totalPeople = 0;
    let totalUnits = 0;
    let totalFinalPrice = 0;

    for (const order of userEntry.orders) {
      const entries = extractOrderLevelEntries(order);
      for (const entry of entries) {
        totalPeople += entry.peopleCount;
        totalUnits += entry.unitsCount;
        totalFinalPrice += entry.finalTotalPrice;

        const groupKey = `${entry.levelKey}__${entry.levelLabel.toLowerCase()}`;
        let lvl = levelMap.get(groupKey);
        if (!lvl) {
          lvl = {
            levelKey: entry.levelKey,
            levelLabel: entry.levelLabel,
            peopleCount: 0,
            unitsCount: 0,
            unitListPriceSum: 0,
            unitListPriceEntries: 0,
            discountPercent: entry.discountPercent,
            totalFinalPrice: 0,
            orderIds: new Set<string>(),
            orders: [],
            rawItems: [],
          };
          levelMap.set(groupKey, lvl);
        }
        lvl.peopleCount += entry.peopleCount;
        lvl.unitsCount += entry.unitsCount;
        lvl.unitListPriceSum += entry.unitListPrice;
        lvl.unitListPriceEntries += 1;
        lvl.discountPercent = entry.discountPercent;
        lvl.totalFinalPrice += entry.finalTotalPrice;
        if (!lvl.orderIds.has(order.id)) {
          lvl.orderIds.add(order.id);
          lvl.orders.push(order);
        }
        lvl.rawItems.push(...entry.items);
      }
    }

    const levelGroups: UserLevelOrdersGroup[] = Array.from(levelMap.entries())
      .map(([groupKey, grp]) => ({
        groupKey,
        levelKey: grp.levelKey,
        levelLabel: grp.levelLabel,
        levelMetaName:
          GRADE_LEVEL_META[grp.levelKey]?.shortName || grp.levelKey,
        ordersCount: grp.orders.length,
        peopleCount: grp.peopleCount,
        unitsCount: grp.unitsCount,
        unitListPrice:
          grp.unitListPriceEntries > 0
            ? grp.unitListPriceSum / grp.unitListPriceEntries
            : 0,
        discountPercent: grp.discountPercent,
        totalFinalPrice: grp.totalFinalPrice,
        orders: grp.orders,
        items: mergeItemsList(grp.rawItems),
      }))
      .sort((a, b) => {
        const rankDiff = levelRank(a.levelKey) - levelRank(b.levelKey);
        if (rankDiff !== 0) return rankDiff;
        return a.levelLabel.localeCompare(b.levelLabel, 'pt-BR', {
          sensitivity: 'base',
          numeric: true,
        });
      });

    users.push({
      ownerId: userEntry.ownerId,
      ownerName: userEntry.ownerName,
      ownerEmail: userEntry.ownerEmail,
      ordersCount: userEntry.orders.length,
      levelsCount: levelGroups.length,
      totalPeople,
      totalUnits,
      totalFinalPrice,
      orders: userEntry.orders,
      primaryOrder: userEntry.orders[0],
      levelGroups,
    });
  }

  return users.sort((a, b) =>
    a.ownerName.localeCompare(b.ownerName, 'pt-BR', { sensitivity: 'base' })
  );
}

export function aggregateAllOrderItems(
  orders: SpreadsheetOrder[]
): AggregatedOrderItemRow[] {
  const map = new Map<
    string,
    {
      key: string;
      name: string;
      brand: string;
      unitLabel: string;
      totalQuantity: number;
      byLevel: Map<string, number>;
    }
  >();

  for (const order of orders) {
    const entries = extractOrderLevelEntries(order);
    for (const entry of entries) {
      const levelName = entry.levelLabel;
      for (const item of entry.items) {
        const cleanBrand = item.brand || 'Sem marca';
        const key = `${item.name.toLowerCase()}__${cleanBrand.toLowerCase()}__${item.unitLabel.toLowerCase()}`;
        let bucket = map.get(key);
        if (!bucket) {
          bucket = {
            key,
            name: item.name,
            brand: cleanBrand,
            unitLabel: item.unitLabel,
            totalQuantity: 0,
            byLevel: new Map<string, number>(),
          };
          map.set(key, bucket);
        }
        bucket.totalQuantity += item.totalQuantity;
        bucket.byLevel.set(
          levelName,
          (bucket.byLevel.get(levelName) ?? 0) + item.totalQuantity
        );
      }
    }
  }

  return Array.from(map.values())
    .map((entry) => ({
      key: entry.key,
      name: entry.name,
      brand: entry.brand,
      unitLabel: entry.unitLabel,
      totalQuantity: entry.totalQuantity,
      levelsBreakdown: Array.from(entry.byLevel.entries()).map(
        ([levelName, quantity]) => ({ levelName, quantity })
      ),
    }))
    .sort((a, b) => compareItemNamesAlpha(a.name, b.name));
}

export interface MasterPurchaseItem {
  key: string;
  name: string;
  brand: string;
  unitLabel: string;
  totalQuantity: number;
  unitPriceBase: number;
  unitPriceFinal: number;
  totalBasePrice: number;
  totalFinalPrice: number;
  contributors: { ownerName: string; quantity: number }[];
  levelsBreakdown: { levelLabel: string; quantity: number }[];
}

export interface MasterPurchaseContributor {
  ownerId: string;
  ownerName: string;
  peopleCount: number;
  unitsCount: number;
  finalTotalPrice: number;
  status: string;
}

export interface MasterPurchaseLevel {
  groupKey: string;
  linkedListId?: string;
  levelKey: GradeLevelKey;
  levelLabel: string;
  levelMetaName: string;
  usersCount: number;
  peopleCount: number;
  unitsCount: number;
  totalBasePrice: number;
  totalFinalPrice: number;
  items: MasterPurchaseItem[];
  contributors: MasterPurchaseContributor[];
}

export interface MasterPurchaseData {
  levels: MasterPurchaseLevel[];
  consolidatedItems: MasterPurchaseItem[];
  totalUsers: number;
  totalPeople: number;
  totalUnits: number;
  totalBasePrice: number;
  totalFinalPrice: number;
  totalSavings: number;
}

export function buildAdminMasterPurchaseData(
  adminLists: GradeList[],
  orders: SpreadsheetOrder[],
  discountPercent: number
): MasterPurchaseData {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  const multiplier = 1 - Math.min(90, Math.max(0, discountPercent)) / 100;

  // Manual unit prices defined strictly by the administrator in adminLists
  const adminPriceByLevelAndName = new Map<string, number>();
  const adminPriceByName = new Map<string, number>();
  for (const list of adminLists) {
    const safeKey = safeLevelKey(list.levelKey);
    const cleanLabel =
      list.levelLabel.trim() ||
      GRADE_LEVEL_META[safeKey]?.shortName ||
      'Lista Escolar';
    const lvlKey = `${safeKey}__${norm(cleanLabel)}`;
    for (const item of list.items) {
      if (item.unitPrice > 0) {
        const itemNameKey = norm(item.name);
        adminPriceByLevelAndName.set(`${lvlKey}__${itemNameKey}`, item.unitPrice);
        if (!adminPriceByName.has(itemNameKey)) {
          adminPriceByName.set(itemNameKey, item.unitPrice);
        }
      }
    }
  }

  const levelBuckets = new Map<
    string,
    {
      groupKey: string;
      linkedListId?: string;
      levelKey: GradeLevelKey;
      levelLabel: string;
      userIds: Set<string>;
      peopleCount: number;
      unitsCount: number;
      submittedFinalSum: number;
      itemsMap: Map<
        string,
        {
          key: string;
          name: string;
          brand: string;
          unitLabel: string;
          totalQuantity: number;
          priceAccumulator: number;
          pricedQty: number;
          fallbackUnitPrice: number;
          byOwner: Map<string, number>;
        }
      >;
      contributorsMap: Map<string, MasterPurchaseContributor>;
    }
  >();

  // Seed buckets with all levels configured by the admin so empty levels remain visible
  for (const list of adminLists) {
    const safeKey = safeLevelKey(list.levelKey);
    const cleanLabel =
      list.levelLabel.trim() ||
      GRADE_LEVEL_META[safeKey]?.shortName ||
      'Lista Escolar';
    const groupKey = `${safeKey}__${norm(cleanLabel)}`;
    if (!levelBuckets.has(groupKey)) {
      levelBuckets.set(groupKey, {
        groupKey,
        linkedListId: list.id,
        levelKey: safeKey,
        levelLabel: cleanLabel,
        userIds: new Set<string>(),
        peopleCount: 0,
        unitsCount: 0,
        submittedFinalSum: 0,
        itemsMap: new Map(),
        contributorsMap: new Map(),
      });
    }
  }

  const globalUserIds = new Set<string>();

  for (const order of orders) {
    const ownerKey = order.ownerId || order.ownerEmail || order.ownerName;
    const ownerName = order.ownerName || 'Participante';
    globalUserIds.add(ownerKey);

    const entries = extractOrderLevelEntries(order);
    for (const entry of entries) {
      const safeKey = safeLevelKey(entry.levelKey);
      const cleanLabel =
        entry.levelLabel.trim() ||
        GRADE_LEVEL_META[safeKey]?.shortName ||
        'Lista Escolar';
      const groupKey = `${safeKey}__${norm(cleanLabel)}`;

      let bucket = levelBuckets.get(groupKey);
      if (!bucket) {
        bucket = {
          groupKey,
          levelKey: safeKey,
          levelLabel: cleanLabel,
          userIds: new Set<string>(),
          peopleCount: 0,
          unitsCount: 0,
          submittedFinalSum: 0,
          itemsMap: new Map(),
          contributorsMap: new Map(),
        };
        levelBuckets.set(groupKey, bucket);
      }

      bucket.userIds.add(ownerKey);
      bucket.peopleCount += entry.peopleCount;
      const entryUnits =
        entry.items.length > 0
          ? entry.items.reduce((acc, it) => acc + it.totalQuantity, 0)
          : entry.unitsCount;
      bucket.unitsCount += entryUnits;
      bucket.submittedFinalSum += entry.finalTotalPrice;

      const prevContrib = bucket.contributorsMap.get(ownerKey);
      if (prevContrib) {
        prevContrib.peopleCount += entry.peopleCount;
        prevContrib.unitsCount += entryUnits;
        prevContrib.finalTotalPrice += entry.finalTotalPrice;
      } else {
        bucket.contributorsMap.set(ownerKey, {
          ownerId: order.ownerId,
          ownerName,
          peopleCount: entry.peopleCount,
          unitsCount: entryUnits,
          finalTotalPrice: entry.finalTotalPrice,
          status: order.status,
        });
      }

      for (const item of entry.items) {
        const cleanBrand = (item.brand || 'Sem marca').trim();
        const itemKey = `${norm(item.name)}__${norm(cleanBrand)}__${norm(
          item.unitLabel || 'un'
        )}`;
        const itemNameNorm = norm(item.name);
        const effectiveUnitPrice =
          adminPriceByLevelAndName.get(`${groupKey}__${itemNameNorm}`) ??
          adminPriceByName.get(itemNameNorm) ??
          0;

        let itemBucket = bucket.itemsMap.get(itemKey);
        if (!itemBucket) {
          itemBucket = {
            key: itemKey,
            name: item.name,
            brand: cleanBrand,
            unitLabel: item.unitLabel || 'un',
            totalQuantity: 0,
            priceAccumulator: 0,
            pricedQty: 0,
            fallbackUnitPrice: effectiveUnitPrice,
            byOwner: new Map<string, number>(),
          };
          bucket.itemsMap.set(itemKey, itemBucket);
        }

        itemBucket.totalQuantity += item.totalQuantity;
        if (effectiveUnitPrice > 0) {
          itemBucket.priceAccumulator += effectiveUnitPrice * item.totalQuantity;
          itemBucket.pricedQty += item.totalQuantity;
          itemBucket.fallbackUnitPrice = effectiveUnitPrice;
        }
        itemBucket.byOwner.set(
          ownerName,
          (itemBucket.byOwner.get(ownerName) ?? 0) + item.totalQuantity
        );
      }
    }
  }

  const globalItemsMap = new Map<
    string,
    {
      key: string;
      name: string;
      brand: string;
      unitLabel: string;
      totalQuantity: number;
      priceAccumulator: number;
      pricedQty: number;
      fallbackUnitPrice: number;
      byOwner: Map<string, number>;
      byLevel: Map<string, number>;
    }
  >();

  const levels: MasterPurchaseLevel[] = [];

  for (const bucket of levelBuckets.values()) {
    const levelItems: MasterPurchaseItem[] = [];
    let levelBaseTotal = 0;

    for (const ib of bucket.itemsMap.values()) {
      const unitPriceBase =
        ib.pricedQty > 0
          ? ib.priceAccumulator / ib.pricedQty
          : ib.fallbackUnitPrice;
      const unitPriceFinal = unitPriceBase * multiplier;
      const itemBase = ib.totalQuantity * unitPriceBase;
      const itemFinal = ib.totalQuantity * unitPriceFinal;
      levelBaseTotal += itemBase;

      const contributors = Array.from(ib.byOwner.entries())
        .map(([ownerName, quantity]) => ({ ownerName, quantity }))
        .sort((a, b) =>
          a.ownerName.localeCompare(b.ownerName, 'pt-BR', { sensitivity: 'base' })
        );

      levelItems.push({
        key: ib.key,
        name: ib.name,
        brand: ib.brand,
        unitLabel: ib.unitLabel,
        totalQuantity: ib.totalQuantity,
        unitPriceBase,
        unitPriceFinal,
        totalBasePrice: itemBase,
        totalFinalPrice: itemFinal,
        contributors,
        levelsBreakdown: [
          { levelLabel: bucket.levelLabel, quantity: ib.totalQuantity },
        ],
      });

      // Accumulate into global consolidated purchase items across all levels
      let g = globalItemsMap.get(ib.key);
      if (!g) {
        g = {
          key: ib.key,
          name: ib.name,
          brand: ib.brand,
          unitLabel: ib.unitLabel,
          totalQuantity: 0,
          priceAccumulator: 0,
          pricedQty: 0,
          fallbackUnitPrice: unitPriceBase,
          byOwner: new Map<string, number>(),
          byLevel: new Map<string, number>(),
        };
        globalItemsMap.set(ib.key, g);
      }
      g.totalQuantity += ib.totalQuantity;
      if (unitPriceBase > 0) {
        g.priceAccumulator += unitPriceBase * ib.totalQuantity;
        g.pricedQty += ib.totalQuantity;
        g.fallbackUnitPrice = unitPriceBase;
      }
      for (const [ownerName, qty] of ib.byOwner.entries()) {
        g.byOwner.set(ownerName, (g.byOwner.get(ownerName) ?? 0) + qty);
      }
      g.byLevel.set(
        bucket.levelLabel,
        (g.byLevel.get(bucket.levelLabel) ?? 0) + ib.totalQuantity
      );
    }

    levelItems.sort((a, b) => compareItemNamesAlpha(a.name, b.name));

    const totalBasePrice = levelBaseTotal;
    const totalFinalPrice = levelBaseTotal * multiplier;

    levels.push({
      groupKey: bucket.groupKey,
      linkedListId: bucket.linkedListId,
      levelKey: bucket.levelKey,
      levelLabel: bucket.levelLabel,
      levelMetaName:
        GRADE_LEVEL_META[bucket.levelKey]?.shortName || bucket.levelKey,
      usersCount: bucket.userIds.size,
      peopleCount: bucket.peopleCount,
      unitsCount: bucket.unitsCount,
      totalBasePrice,
      totalFinalPrice,
      items: levelItems,
      contributors: Array.from(bucket.contributorsMap.values()).sort((a, b) =>
        a.ownerName.localeCompare(b.ownerName, 'pt-BR', { sensitivity: 'base' })
      ),
    });
  }

  levels.sort((a, b) => {
    const rankDiff = levelRank(a.levelKey) - levelRank(b.levelKey);
    if (rankDiff !== 0) return rankDiff;
    return a.levelLabel.localeCompare(b.levelLabel, 'pt-BR', {
      sensitivity: 'base',
      numeric: true,
    });
  });

  const consolidatedItems: MasterPurchaseItem[] = Array.from(
    globalItemsMap.values()
  )
    .map((g) => {
      const unitPriceBase =
        g.pricedQty > 0
          ? g.priceAccumulator / g.pricedQty
          : g.fallbackUnitPrice;
      const unitPriceFinal = unitPriceBase * multiplier;
      const totalBasePrice = g.totalQuantity * unitPriceBase;
      const totalFinalPrice = g.totalQuantity * unitPriceFinal;

      return {
        key: g.key,
        name: g.name,
        brand: g.brand,
        unitLabel: g.unitLabel,
        totalQuantity: g.totalQuantity,
        unitPriceBase,
        unitPriceFinal,
        totalBasePrice,
        totalFinalPrice,
        contributors: Array.from(g.byOwner.entries())
          .map(([ownerName, quantity]) => ({ ownerName, quantity }))
          .sort((a, b) =>
            a.ownerName.localeCompare(b.ownerName, 'pt-BR', {
              sensitivity: 'base',
            })
          ),
        levelsBreakdown: Array.from(g.byLevel.entries()).map(
          ([levelLabel, quantity]) => ({ levelLabel, quantity })
        ),
      };
    })
    .sort((a, b) => compareItemNamesAlpha(a.name, b.name));

  const totalPeople = levels.reduce((acc, l) => acc + l.peopleCount, 0);
  const totalUnits = levels.reduce((acc, l) => acc + l.unitsCount, 0);
  const totalBasePrice = levels.reduce((acc, l) => acc + l.totalBasePrice, 0);
  const totalFinalPrice = levels.reduce((acc, l) => acc + l.totalFinalPrice, 0);

  return {
    levels,
    consolidatedItems,
    totalUsers: globalUserIds.size,
    totalPeople,
    totalUnits,
    totalBasePrice,
    totalFinalPrice,
    totalSavings: Math.max(0, totalBasePrice - totalFinalPrice),
  };
}

export function buildPurchaseOrderShareText(
  masterData: MasterPurchaseData,
  discountPercent: number
): string {
  const activeLevels = masterData.levels.filter(
    (l) => l.usersCount > 0 || l.unitsCount > 0
  );
  const lines: string[] = [
    'PEDIDO DE COMPRAS COLETIVO — LISTA PRINCIPAL',
    `Participantes que enviaram pedido: ${masterData.totalUsers}`,
    `Total de crianças/pessoas agrupadas: ${masterData.totalPeople}`,
    `Desconto coletivo aplicado: ${discountPercent}%`,
    `Total de unidades físicas: ${formatNumber(masterData.totalUnits)}`,
    '',
    'RESUMO POR NÍVEL ESCOLAR:',
  ];

  for (const lvl of activeLevels) {
    lines.push(
      `• ${lvl.levelLabel} (${lvl.usersCount} ${
        lvl.usersCount === 1 ? 'participante' : 'participantes'
      } · ${lvl.peopleCount} ${
        lvl.peopleCount === 1 ? 'pessoa' : 'pessoas'
      } · ${formatNumber(lvl.unitsCount)} un): ${formatBRL(lvl.totalFinalPrice)}`
    );
  }

  lines.push('', 'ITENS CONSOLIDADOS PARA ORÇAMENTO / COMPRA:');
  for (const item of masterData.consolidatedItems) {
    lines.push(
      `- ${formatNumber(item.totalQuantity)} ${item.unitLabel} | ${item.name} (${
        item.brand
      }) | Unit: ${formatBRL(item.unitPriceFinal)} | Subtotal: ${formatBRL(
        item.totalFinalPrice
      )}`
    );
  }

  lines.push(
    '',
    `Valor sem desconto: ${formatBRL(masterData.totalBasePrice)}`,
    `Economia total do grupo: ${formatBRL(masterData.totalSavings)}`,
    `VALOR FINAL DO PEDIDO DE COMPRAS: ${formatBRL(masterData.totalFinalPrice)}`
  );

  return lines.join('\n');
}

export function buildPurchaseOrderCSV(masterData: MasterPurchaseData): string {
  const headers = [
    'Item',
    'Marca',
    'Unidade',
    'Quantidade Total',
    'Preço Unitário Base (R$)',
    'Preço Unitário c/ Desconto (R$)',
    'Valor Total Item (R$)',
    'Níveis',
    'Participantes',
  ];

  const escape = (val: string | number) => {
    const str = String(val).replace(/"/g, '""');
    return `"${str}"`;
  };

  const rows = masterData.consolidatedItems.map((row) => [
    escape(row.name),
    escape(row.brand),
    escape(row.unitLabel),
    row.totalQuantity,
    row.unitPriceBase.toFixed(2).replace('.', ','),
    row.unitPriceFinal.toFixed(2).replace('.', ','),
    row.totalFinalPrice.toFixed(2).replace('.', ','),
    escape(
      row.levelsBreakdown
        .map((l) => `${l.levelLabel} (${l.quantity})`)
        .join('; ')
    ),
    escape(
      row.contributors
        .map((c) => `${c.ownerName} (${c.quantity})`)
        .join('; ')
    ),
  ]);

  return [headers.map(escape).join(';'), ...rows.map((r) => r.join(';'))].join(
    '\n'
  );
}
