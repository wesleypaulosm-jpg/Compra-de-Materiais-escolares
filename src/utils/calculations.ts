import { DiscountConfig, DiscountTier, GradeList } from '../types/stationery';

export function formatBRL(value: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(value) ? value : 0);
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat('pt-BR').format(Number.isFinite(value) ? value : 0);
}

export function getActiveDiscountTier(
  totalPeople: number,
  tiers: DiscountTier[]
): DiscountTier {
  const sorted = [...tiers].sort((a, b) => a.minPeople - b.minPeople);
  let matched = sorted[0] ?? {
    id: 'fallback',
    label: 'Compra avulsa',
    minPeople: 1,
    discountPercent: 0,
  };

  for (const tier of sorted) {
    if (totalPeople >= tier.minPeople) {
      matched = tier;
    }
  }
  return matched;
}

export function getNextDiscountTier(
  totalPeople: number,
  tiers: DiscountTier[]
): DiscountTier | null {
  const sorted = [...tiers].sort((a, b) => a.minPeople - b.minPeople);
  for (const tier of sorted) {
    if (tier.minPeople > totalPeople) {
      return tier;
    }
  }
  return null;
}

export function getEffectiveDiscountPercent(
  totalPeople: number,
  config: DiscountConfig
): number {
  if (config.mode === 'manual') {
    return Math.min(90, Math.max(0, config.manualPercent));
  }
  const tier = getActiveDiscountTier(totalPeople, config.tiers);
  return Math.min(90, Math.max(0, tier.discountPercent));
}

export interface ListSummary {
  listId: string;
  levelLabel: string;
  peopleCount: number;
  activeItemsCount: number;
  unitsPerChild: number;
  totalPhysicalUnits: number;
  perChildBaseTotal: number;
  perChildFinalTotal: number;
  groupBaseTotal: number;
  groupFinalTotal: number;
  groupSavings: number;
}

export function calculateListSummary(
  list: GradeList,
  discountPercent: number
): ListSummary {
  const multiplier = 1 - discountPercent / 100;
  let activeItemsCount = 0;
  let unitsPerChild = 0;
  let perChildBaseTotal = 0;

  for (const item of list.items) {
    if (item.quantityPerChild > 0) {
      activeItemsCount += 1;
      unitsPerChild += item.quantityPerChild;
      perChildBaseTotal += item.quantityPerChild * item.unitPrice;
    }
  }

  const perChildFinalTotal = perChildBaseTotal * multiplier;
  const totalPhysicalUnits = unitsPerChild * list.peopleCount;
  const groupBaseTotal = perChildBaseTotal * list.peopleCount;
  const groupFinalTotal = perChildFinalTotal * list.peopleCount;
  const groupSavings = groupBaseTotal - groupFinalTotal;

  return {
    listId: list.id,
    levelLabel: list.levelLabel,
    peopleCount: list.peopleCount,
    activeItemsCount,
    unitsPerChild,
    totalPhysicalUnits,
    perChildBaseTotal,
    perChildFinalTotal,
    groupBaseTotal,
    groupFinalTotal,
    groupSavings,
  };
}

export interface ConsolidatedItemRow {
  key: string;
  name: string;
  brand: string;
  unitLabel: string;
  unitPriceBase: number;
  unitPriceFinal: number;
  totalQuantity: number;
  totalFinalPrice: number;
  totalBasePrice: number;
  levels: { levelLabel: string; peopleCount: number; quantityPerChild: number; subtotalQty: number }[];
}

export function buildConsolidatedItems(
  lists: GradeList[],
  discountPercent: number
): ConsolidatedItemRow[] {
  const map = new Map<string, ConsolidatedItemRow>();
  const multiplier = 1 - discountPercent / 100;

  for (const list of lists) {
    if (list.peopleCount <= 0) continue;
    for (const item of list.items) {
      if (item.quantityPerChild <= 0) continue;
      const normalizedBrand = (item.brand || 'Sem marca').trim();
      const key = `${item.name.trim().toLowerCase()}__${normalizedBrand.toLowerCase()}__${item.unitPrice.toFixed(2)}`;
      const subtotalQty = item.quantityPerChild * list.peopleCount;
      const unitPriceFinal = item.unitPrice * multiplier;

      const existing = map.get(key);
      if (existing) {
        existing.totalQuantity += subtotalQty;
        existing.totalBasePrice += subtotalQty * item.unitPrice;
        existing.totalFinalPrice += subtotalQty * unitPriceFinal;
        existing.levels.push({
          levelLabel: list.levelLabel,
          peopleCount: list.peopleCount,
          quantityPerChild: item.quantityPerChild,
          subtotalQty,
        });
      } else {
        map.set(key, {
          key,
          name: item.name,
          brand: normalizedBrand,
          unitLabel: item.unitLabel,
          unitPriceBase: item.unitPrice,
          unitPriceFinal,
          totalQuantity: subtotalQty,
          totalBasePrice: subtotalQty * item.unitPrice,
          totalFinalPrice: subtotalQty * unitPriceFinal,
          levels: [
            {
              levelLabel: list.levelLabel,
              peopleCount: list.peopleCount,
              quantityPerChild: item.quantityPerChild,
              subtotalQty,
            },
          ],
        });
      }
    }
  }

  return Array.from(map.values()).sort((a, b) =>
    a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base', numeric: true })
  );
}

export function buildShareableText(
  lists: GradeList[],
  discountPercent: number
): string {
  const totalPeople = lists.reduce((acc, l) => acc + l.peopleCount, 0);
  const consolidated = buildConsolidatedItems(lists, discountPercent);
  const summaries = lists.map((l) => calculateListSummary(l, discountPercent));
  const grandTotal = summaries.reduce((acc, s) => acc + s.groupFinalTotal, 0);
  const grandBase = summaries.reduce((acc, s) => acc + s.groupBaseTotal, 0);
  const totalUnits = summaries.reduce((acc, s) => acc + s.totalPhysicalUnits, 0);

  const lines: string[] = [
    `COMPRA COLETIVA DE MATERIAIS ESCOLARES`,
    `Participantes agrupados: ${totalPeople} ${totalPeople === 1 ? 'pessoa' : 'pessoas'}`,
    `Desconto coletivo aplicado: ${discountPercent}%`,
    `Total de unidades físicas: ${formatNumber(totalUnits)}`,
    ``,
    `RESUMO POR NÍVEL:`,
  ];

  for (const s of summaries) {
    lines.push(
      `• ${s.levelLabel} (${s.peopleCount} ${s.peopleCount === 1 ? 'criança' : 'crianças'}): ${formatBRL(
        s.perChildFinalTotal
      )}/lista · Total grupo: ${formatBRL(s.groupFinalTotal)}`
    );
  }

  lines.push(``, `ITENS AGRUPADOS PARA ORÇAMENTO:`);
  for (const row of consolidated) {
    lines.push(
      `- ${row.totalQuantity} ${row.unitLabel} | ${row.name} (${row.brand}) | Unit: ${formatBRL(
        row.unitPriceFinal
      )} | Subtotal: ${formatBRL(row.totalFinalPrice)}`
    );
  }

  lines.push(
    ``,
    `Valor sem desconto: ${formatBRL(grandBase)}`,
    `Economia total do grupo: ${formatBRL(grandBase - grandTotal)}`,
    `VALOR FINAL DO PEDIDO COLETIVO: ${formatBRL(grandTotal)}`
  );

  return lines.join('\n');
}

export function buildCSVExport(
  lists: GradeList[],
  discountPercent: number
): string {
  const consolidated = buildConsolidatedItems(lists, discountPercent);
  const headers = [
    'Item',
    'Marca',
    'Unidade',
    'Quantidade Total',
    'Preço Unitário Base (R$)',
    'Preço Unitário c/ Desconto (R$)',
    'Valor Total Item (R$)',
    'Níveis',
  ];

  const escape = (val: string | number) => {
    const str = String(val).replace(/"/g, '""');
    return `"${str}"`;
  };

  const rows = consolidated.map((row) => [
    escape(row.name),
    escape(row.brand),
    escape(row.unitLabel),
    row.totalQuantity,
    row.unitPriceBase.toFixed(2).replace('.', ','),
    row.unitPriceFinal.toFixed(2).replace('.', ','),
    row.totalFinalPrice.toFixed(2).replace('.', ','),
    escape(row.levels.map((l) => `${l.levelLabel} (${l.subtotalQty})`).join('; ')),
  ]);

  return [headers.map(escape).join(';'), ...rows.map((r) => r.join(';'))].join('\n');
}
