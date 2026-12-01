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
  levelKey: GradeLevelKey;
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

const LEVEL_ORDER: GradeLevelKey[] = [
  'infantil',
  'fund1',
  'fund2',
  'medio',
  'personalizado',
];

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

export function aggregateOrdersByGradeLevel(
  orders: SpreadsheetOrder[]
): AggregatedGradeLevel[] {
  const byLevel = new Map<GradeLevelKey, SpreadsheetOrder[]>();

  for (const order of orders) {
    const key: GradeLevelKey = LEVEL_ORDER.includes(order.levelKey)
      ? order.levelKey
      : 'personalizado';
    const list = byLevel.get(key) ?? [];
    list.push(order);
    byLevel.set(key, list);
  }

  const result: AggregatedGradeLevel[] = [];

  for (const levelKey of LEVEL_ORDER) {
    const levelOrders = byLevel.get(levelKey);
    if (!levelOrders || levelOrders.length === 0) continue;

    let peopleCount = 0;
    let unitsCount = 0;
    let totalFinalPrice = 0;
    const itemMap = new Map<string, AggregatedLevelItem>();

    for (const order of levelOrders) {
      peopleCount += order.peopleCount || 0;
      unitsCount += order.unitsCount || 0;
      totalFinalPrice += order.finalTotalPrice || 0;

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

    const items = Array.from(itemMap.values()).sort((a, b) =>
      compareItemNamesAlpha(a.name, b.name)
    );

    result.push({
      levelKey,
      levelName: GRADE_LEVEL_META[levelKey]?.name || levelKey,
      ordersCount: levelOrders.length,
      peopleCount,
      unitsCount,
      totalFinalPrice,
      averagePerPerson: peopleCount > 0 ? totalFinalPrice / peopleCount : 0,
      orders: levelOrders,
      items,
    });
  }

  return result;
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
      GRADE_LEVEL_META[order.levelKey]?.shortName || order.levelLabel || 'Lista';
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
