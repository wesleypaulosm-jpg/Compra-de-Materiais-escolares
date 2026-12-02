import { compareItemNamesAlpha, GRADE_LEVEL_META } from '../data/catalog';
import { GradeLevelKey, SpreadsheetOrder } from '../types/stationery';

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

export function parseOrderItemsSummary(summary: string): ParsedSummaryItem[] {
  if (!summary || !summary.trim()) return [];
  return summary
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

function buildItemsForOrders(orders: SpreadsheetOrder[]): AggregatedLevelItem[] {
  const itemMap = new Map<string, AggregatedLevelItem>();
  for (const order of orders) {
    const parsedItems = parseOrderItemsSummary(order.itemsSummary);
    for (const item of parsedItems) {
      const cleanBrand = item.brand || 'Sem marca';
      const itemKey = `${item.name.toLowerCase()}__${cleanBrand.toLowerCase()}__${item.unitLabel.toLowerCase()}`;
      const existing = itemMap.get(itemKey);
      if (existing) {
        existing.totalQuantity += item.quantity;
      } else {
        itemMap.set(itemKey, {
          key: itemKey,
          name: item.name,
          brand: cleanBrand,
          unitLabel: item.unitLabel,
          totalQuantity: item.quantity,
        });
      }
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
      orders: SpreadsheetOrder[];
    }
  >();

  for (const order of orders) {
    const safeKey: GradeLevelKey = LEVEL_ORDER.includes(order.levelKey)
      ? order.levelKey
      : 'personalizado';
    const cleanLabel =
      order.levelLabel?.trim() ||
      GRADE_LEVEL_META[safeKey]?.shortName ||
      'Lista Escolar';
    const groupKey = `${safeKey}__${cleanLabel.toLowerCase()}`;
    const entry = byGroup.get(groupKey);
    if (entry) {
      entry.orders.push(order);
    } else {
      byGroup.set(groupKey, {
        levelKey: safeKey,
        levelLabel: cleanLabel,
        orders: [order],
      });
    }
  }

  const result: AggregatedGradeLevel[] = [];

  for (const [groupKey, group] of byGroup.entries()) {
    let peopleCount = 0;
    let unitsCount = 0;
    let totalFinalPrice = 0;

    for (const order of group.orders) {
      peopleCount += order.peopleCount || 0;
      unitsCount += order.unitsCount || 0;
      totalFinalPrice += order.finalTotalPrice || 0;
    }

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
      peopleCount,
      unitsCount,
      totalFinalPrice,
      averagePerPerson: peopleCount > 0 ? totalFinalPrice / peopleCount : 0,
      orders: group.orders,
      items: buildItemsForOrders(group.orders),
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
        orders: SpreadsheetOrder[];
      }
    >();

    let totalPeople = 0;
    let totalUnits = 0;
    let totalFinalPrice = 0;

    for (const order of userEntry.orders) {
      totalPeople += order.peopleCount || 0;
      totalUnits += order.unitsCount || 0;
      totalFinalPrice += order.finalTotalPrice || 0;

      const safeKey: GradeLevelKey = LEVEL_ORDER.includes(order.levelKey)
        ? order.levelKey
        : 'personalizado';
      const cleanLabel =
        order.levelLabel?.trim() ||
        GRADE_LEVEL_META[safeKey]?.shortName ||
        'Lista Escolar';
      const groupKey = `${safeKey}__${cleanLabel.toLowerCase()}`;

      const lvl = levelMap.get(groupKey);
      if (lvl) {
        lvl.orders.push(order);
      } else {
        levelMap.set(groupKey, {
          levelKey: safeKey,
          levelLabel: cleanLabel,
          orders: [order],
        });
      }
    }

    const levelGroups: UserLevelOrdersGroup[] = Array.from(levelMap.entries())
      .map(([groupKey, grp]) => {
        const people = grp.orders.reduce((acc, o) => acc + (o.peopleCount || 0), 0);
        const units = grp.orders.reduce((acc, o) => acc + (o.unitsCount || 0), 0);
        const finalPrice = grp.orders.reduce(
          (acc, o) => acc + (o.finalTotalPrice || 0),
          0
        );
        return {
          groupKey,
          levelKey: grp.levelKey,
          levelLabel: grp.levelLabel,
          levelMetaName:
            GRADE_LEVEL_META[grp.levelKey]?.shortName || grp.levelKey,
          ordersCount: grp.orders.length,
          peopleCount: people,
          unitsCount: units,
          totalFinalPrice: finalPrice,
          orders: grp.orders,
          items: buildItemsForOrders(grp.orders),
        };
      })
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
    const levelName =
      order.levelLabel?.trim() ||
      GRADE_LEVEL_META[order.levelKey]?.shortName ||
      'Lista';
    const parsedItems = parseOrderItemsSummary(order.itemsSummary);
    for (const item of parsedItems) {
      const cleanBrand = item.brand || 'Sem marca';
      const key = `${item.name.toLowerCase()}__${cleanBrand.toLowerCase()}__${item.unitLabel.toLowerCase()}`;
      let entry = map.get(key);
      if (!entry) {
        entry = {
          key,
          name: item.name,
          brand: cleanBrand,
          unitLabel: item.unitLabel,
          totalQuantity: 0,
          byLevel: new Map<string, number>(),
        };
        map.set(key, entry);
      }
      entry.totalQuantity += item.quantity;
      entry.byLevel.set(
        levelName,
        (entry.byLevel.get(levelName) ?? 0) + item.quantity
      );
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
