import { compareItemNamesAlpha, GRADE_LEVEL_META } from '../data/catalog';
import {
  GradeLevelKey,
  OrderLevelEntry,
  OrderLevelItem,
  SpreadsheetOrder,
} from '../types/stationery';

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
