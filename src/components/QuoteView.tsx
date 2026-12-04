import { useMemo, useState } from 'react';
import {
  Building2,
  Check,
  CheckSquare,
  Copy,
  Download,
  Printer,
  Square,
} from 'lucide-react';
import { compareItemNamesAlpha } from '../data/catalog';
import { GradeList, OrderStatus, SpreadsheetOrder } from '../types/stationery';
import { formatBRL, formatNumber } from '../utils/calculations';
import { extractOrderLevelEntries } from '../utils/orderAggregation';

interface QuoteViewProps {
  orders: SpreadsheetOrder[];
  lists: GradeList[];
  discountPercent: number;
}

interface QuoteLine {
  key: string;
  name: string;
  brand: string;
  unitLabel: string;
  totalQuantity: number;
  estimatedUnitPrice: number | null;
  sources: string[];
}

const STATUS_LABELS: Record<OrderStatus, string> = {
  pendente: 'Pendente',
  confirmado: 'Confirmado',
  pago: 'Pago',
  entregue: 'Entregue',
};

export function QuoteView({ orders, lists, discountPercent }: QuoteViewProps) {
  const [deselectedOrderIds, setDeselectedOrderIds] = useState<string[]>([]);
  const [selectedListIds, setSelectedListIds] = useState<string[]>(() =>
    orders.length === 0 ? lists.map((l) => l.id) : []
  );

  const [buyerTitle, setBuyerTitle] = useState('Compra Coletiva Escolar');
  const [supplierNotes, setSupplierNotes] = useState(
    'Solicitamos orçamento com valores unitários, desconto para compra em volume/atacado, prazo de entrega e condições de pagamento.'
  );
  const [includeRefPrices, setIncludeRefPrices] = useState(false);
  const [copiedQuote, setCopiedQuote] = useState(false);

  const validSelectedOrderIds = useMemo(
    () =>
      orders
        .filter((o) => !deselectedOrderIds.includes(o.id))
        .map((o) => o.id),
    [orders, deselectedOrderIds]
  );

  const validSelectedListIds = useMemo(
    () => selectedListIds.filter((id) => lists.some((l) => l.id === id)),
    [selectedListIds, lists]
  );

  const selectedOrders = useMemo(
    () => orders.filter((o) => validSelectedOrderIds.includes(o.id)),
    [orders, validSelectedOrderIds]
  );

  const selectedLists = useMemo(
    () => lists.filter((l) => validSelectedListIds.includes(l.id)),
    [lists, validSelectedListIds]
  );

  const toggleOrder = (id: string) => {
    setDeselectedOrderIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const toggleList = (id: string) => {
    setSelectedListIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const consolidatedQuoteLines = useMemo(() => {
    const map = new Map<string, QuoteLine>();
    const multiplier = 1 - discountPercent / 100;
    const adminPriceByName = new Map<string, number>();
    for (const l of lists) {
      for (const it of l.items) {
        if (it.unitPrice > 0) {
          const key = it.name.trim().toLowerCase();
          if (!adminPriceByName.has(key)) {
            adminPriceByName.set(key, it.unitPrice);
          }
        }
      }
    }

    const addEntry = (
      name: string,
      brand: string,
      unitLabel: string,
      qty: number,
      sourceLabel: string,
      unitPrice: number | null
    ) => {
      if (qty <= 0 || !name.trim()) return;
      const cleanName = name.trim();
      const cleanBrand = brand.trim() || 'A definir / cotar';
      const cleanUnit = unitLabel.trim() || 'un';
      const key = `${cleanName.toLowerCase()}__${cleanBrand.toLowerCase()}__${cleanUnit.toLowerCase()}`;

      const existing = map.get(key);
      if (existing) {
        existing.totalQuantity += qty;
        if (!existing.sources.includes(sourceLabel)) {
          existing.sources.push(sourceLabel);
        }
        if (existing.estimatedUnitPrice === null && unitPrice !== null) {
          existing.estimatedUnitPrice = unitPrice;
        }
      } else {
        map.set(key, {
          key,
          name: cleanName,
          brand: cleanBrand,
          unitLabel: cleanUnit,
          totalQuantity: qty,
          estimatedUnitPrice: unitPrice,
          sources: [sourceLabel],
        });
      }
    };

    for (const order of selectedOrders) {
      const entries = extractOrderLevelEntries(order);
      for (const entry of entries) {
        const sourceLabel = `${order.ownerName} (${entry.levelLabel})`;
        for (const item of entry.items) {
          const manualAdminPrice = adminPriceByName.get(item.name.trim().toLowerCase()) ?? 0;
          const refUnit =
            manualAdminPrice > 0 ? manualAdminPrice * multiplier : null;
          addEntry(
            item.name,
            item.brand,
            item.unitLabel,
            item.totalQuantity,
            sourceLabel,
            refUnit
          );
        }
      }
    }

    for (const list of selectedLists) {
      if (list.peopleCount <= 0) continue;
      for (const item of list.items) {
        if (item.quantityPerChild <= 0) continue;
        const totalQty = item.quantityPerChild * list.peopleCount;
        const refUnit =
          item.unitPrice > 0 ? item.unitPrice * multiplier : null;
        addEntry(
          item.name,
          item.brand,
          item.unitLabel,
          totalQty,
          list.levelLabel,
          refUnit
        );
      }
    }

    return Array.from(map.values()).sort((a, b) =>
      compareItemNamesAlpha(a.name, b.name)
    );
  }, [selectedOrders, selectedLists, lists, discountPercent]);

  const totalSelectedPeople = useMemo(() => {
    const orderPeople = selectedOrders.reduce(
      (acc, o) => acc + o.peopleCount,
      0
    );
    const listPeople = selectedLists.reduce((acc, l) => acc + l.peopleCount, 0);
    return orderPeople + listPeople;
  }, [selectedOrders, selectedLists]);

  const totalPhysicalUnits = useMemo(
    () =>
      consolidatedQuoteLines.reduce((acc, row) => acc + row.totalQuantity, 0),
    [consolidatedQuoteLines]
  );

  const buildQuoteText = () => {
    const headerTitle = buyerTitle.trim() || 'Compra Coletiva Escolar';
    const lines: string[] = [
      `SOLICITAÇÃO DE ORÇAMENTO — ${headerTitle.toUpperCase()}`,
      `Pedidos incluídos: ${selectedOrders.length + selectedLists.length} (${totalSelectedPeople} ${
        totalSelectedPeople === 1 ? 'pessoa' : 'pessoas'
      })`,
      `Total de itens distintos: ${consolidatedQuoteLines.length} | Volume total: ${formatNumber(
        totalPhysicalUnits
      )} unidades`,
      ``,
      `RELAÇÃO DE MATERIAIS PARA COTAÇÃO:`,
    ];

    consolidatedQuoteLines.forEach((row, idx) => {
      const brandInfo =
        row.brand && row.brand !== 'A definir / cotar'
          ? ` | Marca pref.: ${row.brand}`
          : '';
      const priceInfo =
        includeRefPrices && row.estimatedUnitPrice !== null
          ? ` | Ref. unit.: ${formatBRL(row.estimatedUnitPrice)}`
          : '';
      lines.push(
        `${idx + 1}. ${row.totalQuantity} ${row.unitLabel} — ${row.name}${brandInfo}${priceInfo}`
      );
    });

    if (supplierNotes.trim()) {
      lines.push(``, `OBSERVAÇÕES:`, supplierNotes.trim());
    }

    return lines.join('\n');
  };

  const handleCopyQuote = async () => {
    const text = buildQuoteText();
    try {
      await navigator.clipboard.writeText(text);
      setCopiedQuote(true);
      setTimeout(() => setCopiedQuote(false), 2500);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopiedQuote(true);
      setTimeout(() => setCopiedQuote(false), 2500);
    }
  };

  const handleDownloadQuoteCSV = () => {
    const escape = (v: string | number) =>
      `"${String(v).replace(/"/g, '""')}"`;

    const headers = includeRefPrices
      ? [
          'Item',
          'Material / Especificação',
          'Marca Sugerida',
          'Unidade',
          'Quantidade Total',
          'Preço Ref. Unitário (R$)',
          'Preço Cotado Papelaria Unit. (R$)',
          'Total Cotado (R$)',
        ]
      : [
          'Item',
          'Material / Especificação',
          'Marca Sugerida',
          'Unidade',
          'Quantidade Total',
          'Preço Cotado Unit. (R$)',
          'Total Cotado (R$)',
        ];

    const rows = consolidatedQuoteLines.map((row, idx) => {
      const base = [
        idx + 1,
        escape(row.name),
        escape(row.brand),
        escape(row.unitLabel),
        row.totalQuantity,
      ];
      if (includeRefPrices) {
        base.push(
          row.estimatedUnitPrice !== null
            ? row.estimatedUnitPrice.toFixed(2).replace('.', ',')
            : ''
        );
      }
      base.push('', '');
      return base.join(';');
    });

    const csv = [headers.map(escape).join(';'), ...rows].join('\n');
    const blob = new Blob(['\uFEFF' + csv], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'orcamento-papelaria-empresa.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-8">
      {/* Header & Actions */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Orçamento para Papelarias e Empresas
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Selecione os pedidos da planilha e/ou listas abaixo para gerar uma
            cotação única em ordem alfabética pronta para enviar aos
            fornecedores.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 no-print">
          <button
            type="button"
            disabled={consolidatedQuoteLines.length === 0}
            onClick={handleCopyQuote}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {copiedQuote ? (
              <>
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Orçamento Copiado</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Copiar para WhatsApp / E-mail</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={consolidatedQuoteLines.length === 0}
            onClick={handleDownloadQuoteCSV}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Baixar Planilha Cotação (.csv)</span>
          </button>

          <button
            type="button"
            disabled={consolidatedQuoteLines.length === 0}
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Printer className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Imprimir / PDF</span>
          </button>
        </div>
      </div>

      {/* Selection Panel (Orders + Active Lists) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 no-print">
        {/* Saved Orders Selector */}
        <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 px-5 py-3.5">
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Pedidos salvos na Planilha ({validSelectedOrderIds.length}/
                {orders.length} selecionados)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Marque os pedidos enviados pelas famílias ou turmas que farão
                parte deste orçamento.
              </p>
            </div>
            {orders.length > 0 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDeselectedOrderIds([])}
                  className="text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline"
                >
                  Selecionar todos
                </button>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <button
                  type="button"
                  onClick={() => setDeselectedOrderIds(orders.map((o) => o.id))}
                  className="text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
                >
                  Limpar
                </button>
              </div>
            )}
          </div>

          {orders.length === 0 ? (
            <div className="px-5 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
              Nenhum pedido gravado na aba <strong>Planilha / Banco</strong>{' '}
              ainda. Você pode selecionar suas listas ativas ao lado ou enviar
              listas para a planilha primeiro.
            </div>
          ) : (
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {orders.map((order) => {
                const checked = validSelectedOrderIds.includes(order.id);
                const levelEntries = extractOrderLevelEntries(order);
                const levelsDisplay =
                  levelEntries.map((e) => e.levelLabel).join(' + ') ||
                  order.levelLabel;
                const totalItemsCount = levelEntries.reduce(
                  (acc, e) => acc + e.items.length,
                  0
                );
                return (
                  <label
                    key={order.id}
                    className={`flex cursor-pointer items-start gap-3 px-5 py-3 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/50 ${
                      checked ? 'bg-blue-50/40 dark:bg-blue-950/20' : ''
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleOrder(order.id)}
                      className="sr-only"
                    />
                    <span className="mt-0.5 text-blue-700 dark:text-blue-400 shrink-0">
                      {checked ? (
                        <CheckSquare className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Square
                          className="h-4 w-4 text-slate-400"
                          aria-hidden="true"
                        />
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {order.ownerName} · {levelsDisplay}
                        </span>
                        <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                          {order.peopleCount}{' '}
                          {order.peopleCount === 1 ? 'pessoa' : 'pessoas'} ·{' '}
                          {totalItemsCount} {totalItemsCount === 1 ? 'item' : 'itens'} ·{' '}
                          {formatNumber(order.unitsCount)} un ·{' '}
                          {STATUS_LABELS[order.status]}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {order.itemsSummary || 'Sem itens detalhados'}
                      </p>
                    </div>
                  </label>
                );
              })}
            </div>
          )}
        </div>

        {/* Active Workspace Lists Selector + Quote Options */}
        <div className="lg:col-span-5 space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 px-5 py-3.5">
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Listas em montagem ({validSelectedListIds.length}/
                  {lists.length})
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Opcional: inclua listas que ainda estão sendo montadas.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setSelectedListIds(lists.map((l) => l.id))}
                  className="text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline"
                >
                  Todas
                </button>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <button
                  type="button"
                  onClick={() => setSelectedListIds([])}
                  className="text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
                >
                  Nenhuma
                </button>
              </div>
            </div>

            <div className="max-h-44 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {lists.map((list) => {
                const checked = validSelectedListIds.includes(list.id);
                const activeCount = list.items.filter(
                  (i) => i.quantityPerChild > 0
                ).length;
                return (
                  <label
                    key={list.id}
                    className={`flex cursor-pointer items-center justify-between gap-3 px-5 py-2.5 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/50 ${
                      checked ? 'bg-emerald-50/40 dark:bg-emerald-950/20' : ''
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleList(list.id)}
                        className="sr-only"
                      />
                      <span className="text-emerald-700 dark:text-emerald-400 shrink-0">
                        {checked ? (
                          <CheckSquare className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <Square
                            className="h-4 w-4 text-slate-400"
                            aria-hidden="true"
                          />
                        )}
                      </span>
                      <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {list.levelLabel}
                      </span>
                    </div>
                    <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                      {list.peopleCount}{' '}
                      {list.peopleCount === 1 ? 'pessoa' : 'pessoas'} ·{' '}
                      {activeCount} itens
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Quote customization fields */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
            <div>
              <label
                htmlFor="quote-buyer-title"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Identificação do grupo / escola no orçamento
              </label>
              <input
                id="quote-buyer-title"
                type="text"
                value={buyerTitle}
                onChange={(e) => setBuyerTitle(e.target.value)}
                placeholder="Ex: Grupo Pais Colégio Canção Nova"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs sm:text-sm text-slate-900 dark:text-slate-100 focus:border-blue-600 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="quote-supplier-notes"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Mensagem / condições para a papelaria ou empresa
              </label>
              <textarea
                id="quote-supplier-notes"
                rows={2}
                value={supplierNotes}
                onChange={(e) => setSupplierNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-600 focus:outline-none"
              />
            </div>

            <label className="flex items-center gap-2 cursor-pointer text-xs text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={includeRefPrices}
                onChange={(e) => setIncludeRefPrices(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
              />
              <span>
                Exibir coluna com preços de referência atuais (opcional)
              </span>
            </label>
          </div>
        </div>
      </div>

      {/* Printable Quote Document */}
      <section
        aria-label="Tabela de orçamento consolidado para fornecedores"
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
      >
        <div className="flex flex-col gap-2 border-b border-slate-200 dark:border-slate-800 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-400">
              <Building2 className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h3 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                Solicitação de Orçamento — {buyerTitle || 'Compra Coletiva'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {selectedOrders.length + selectedLists.length}{' '}
                {selectedOrders.length + selectedLists.length === 1
                  ? 'pedido selecionado'
                  : 'pedidos selecionados'}{' '}
                · {totalSelectedPeople}{' '}
                {totalSelectedPeople === 1 ? 'pessoa' : 'pessoas'} ·{' '}
                {consolidatedQuoteLines.length} itens distintos ·{' '}
                {formatNumber(totalPhysicalUnits)} unidades totais
              </p>
            </div>
          </div>
        </div>

        {consolidatedQuoteLines.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
              Nenhum item nos pedidos selecionados.
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Marque pelo menos um pedido da planilha ou uma lista com itens
              cadastrados para gerar o orçamento.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse text-left">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/80 text-xs font-semibold text-slate-600 dark:text-slate-300">
                  <th className="w-12 py-3 pl-5 pr-2 text-center font-mono">
                    #
                  </th>
                  <th className="py-3 px-3">Material / Especificação</th>
                  <th className="py-3 px-3">Marca Sugerida</th>
                  <th className="py-3 px-3">Unidade</th>
                  <th className="py-3 px-3 text-right">Qtd. Total</th>
                  {includeRefPrices && (
                    <th className="py-3 px-3 text-right">Ref. Unitário</th>
                  )}
                  <th className="py-3 pl-3 pr-5 text-right">
                    Valor Cotado (Fornecedor)
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {consolidatedQuoteLines.map((row, idx) => (
                  <tr
                    key={row.key}
                    className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40"
                  >
                    <td className="py-3 pl-5 pr-2 text-center font-mono text-xs tabular-nums text-slate-400">
                      {idx + 1}
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {row.name}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        Origem: {row.sources.join(', ')}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-700 dark:text-slate-300">
                      {row.brand}
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-600 dark:text-slate-400">
                      {row.unitLabel}
                    </td>
                    <td className="py-3 px-3 text-right font-mono font-bold tabular-nums text-blue-700 dark:text-blue-400">
                      {formatNumber(row.totalQuantity)}
                    </td>
                    {includeRefPrices && (
                      <td className="py-3 px-3 text-right font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                        {row.estimatedUnitPrice !== null
                          ? formatBRL(row.estimatedUnitPrice)
                          : '—'}
                      </td>
                    )}
                    <td className="py-3 pl-3 pr-5 text-right font-mono text-xs text-slate-400 dark:text-slate-500">
                      R$ ________
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-800/80 text-xs sm:text-sm font-semibold">
                  <td
                    colSpan={4}
                    className="py-3.5 pl-5 pr-3 text-slate-800 dark:text-slate-200"
                  >
                    Resumo do Orçamento ({consolidatedQuoteLines.length} itens
                    diferentes)
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono font-bold tabular-nums text-blue-700 dark:text-blue-400">
                    {formatNumber(totalPhysicalUnits)} un
                  </td>
                  {includeRefPrices && <td />}
                  <td className="py-3.5 pl-3 pr-5 text-right font-mono text-xs text-slate-500 dark:text-slate-400">
                    Total: R$ ____________
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {supplierNotes.trim() && consolidatedQuoteLines.length > 0 && (
          <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 px-5 py-3.5 text-xs text-slate-600 dark:text-slate-400">
            <strong className="text-slate-800 dark:text-slate-200">
              Observações para cotação:
            </strong>{' '}
            {supplierNotes}
          </div>
        )}
      </section>
    </div>
  );
}
