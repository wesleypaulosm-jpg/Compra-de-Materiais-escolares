import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileCheck2,
  Layers,
  Trash2,
  Users,
} from 'lucide-react';
import { SendOrderResult } from '../lib/orderSync';
import { GradeLevelKey, GradeList, SpreadsheetOrder } from '../types/stationery';
import { formatBRL, formatNumber } from '../utils/calculations';
import {
  buildAdminMasterPurchaseData,
  buildPurchaseOrderCSV,
  buildPurchaseOrderShareText,
  MasterPurchaseItem,
} from '../utils/orderAggregation';

interface AdminPriceInputProps {
  value: number;
  onChange: (val: number) => void;
  ariaLabel: string;
}

function AdminPriceInput({ value, onChange, ariaLabel }: AdminPriceInputProps) {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(() =>
    value > 0 ? value.toFixed(2).replace('.', ',') : ''
  );

  useEffect(() => {
    if (!focused) {
      setDraft(value > 0 ? value.toFixed(2).replace('.', ',') : '');
    }
  }, [value, focused]);

  const handleChange = (raw: string) => {
    const cleaned = raw.replace(/[^0-9.,]/g, '');
    setDraft(cleaned);
    if (cleaned === '') {
      onChange(0);
      return;
    }
    const normalized = cleaned.replace(',', '.');
    const parsed = parseFloat(normalized);
    if (!Number.isNaN(parsed) && parsed >= 0) {
      onChange(parsed);
    }
  };

  const handleBlur = () => {
    setFocused(false);
    const normalized = draft.replace(',', '.');
    const parsed = parseFloat(normalized);
    const safe = Number.isNaN(parsed) || parsed <= 0 ? 0 : parsed;
    onChange(safe);
    setDraft(safe > 0 ? safe.toFixed(2).replace('.', ',') : '');
  };

  return (
    <div className="relative flex items-center justify-end">
      <span
        aria-hidden="true"
        className="pointer-events-none absolute left-2.5 font-mono text-xs text-slate-400 dark:text-slate-500"
      >
        R$
      </span>
      <input
        type="text"
        inputMode="decimal"
        aria-label={ariaLabel}
        placeholder="0,00"
        value={draft}
        onFocus={(e) => {
          setFocused(true);
          e.target.select();
        }}
        onBlur={handleBlur}
        onChange={(e) => handleChange(e.target.value)}
        className="w-28 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 py-1.5 pl-8 pr-2.5 text-right font-mono text-xs sm:text-sm tabular-nums text-slate-900 dark:text-slate-100 placeholder:text-slate-400 transition-colors focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
      />
    </div>
  );
}

interface AdminLiveMasterListsPanelProps {
  lists: GradeList[];
  activeList: GradeList;
  orders: SpreadsheetOrder[];
  discountPercent: number;
  onSelectList: (listId: string) => void;
  onSetAdminItemPrice?: (
    levelKey: GradeLevelKey,
    levelLabel: string,
    item: MasterPurchaseItem,
    unitPrice: number
  ) => void;
  onDeleteAssembledLevel?: (
    levelKey: GradeLevelKey,
    levelLabel: string
  ) => Promise<SendOrderResult>;
  onEmitPurchaseOrder: () => void;
}

export function AdminLiveMasterListsPanel({
  lists,
  activeList,
  orders,
  discountPercent,
  onSelectList,
  onSetAdminItemPrice,
  onDeleteAssembledLevel,
  onEmitPurchaseOrder,
}: AdminLiveMasterListsPanelProps) {
  const [copiedOrder, setCopiedOrder] = useState(false);
  const [focusedExtraGroupKey, setFocusedExtraGroupKey] = useState<string | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [deletingLevel, setDeletingLevel] = useState(false);
  const [panelNotice, setPanelNotice] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  const masterData = useMemo(
    () => buildAdminMasterPurchaseData(lists, orders, discountPercent),
    [lists, orders, discountPercent]
  );

  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

  const selectedLevelData = useMemo(() => {
    if (focusedExtraGroupKey) {
      const extraMatch = masterData.levels.find(
        (l) => l.groupKey === focusedExtraGroupKey
      );
      if (extraMatch) return extraMatch;
    }
    return (
      masterData.levels.find(
        (l) =>
          l.linkedListId === activeList.id ||
          (l.levelKey === activeList.levelKey &&
            norm(l.levelLabel) === norm(activeList.levelLabel))
      ) ?? masterData.levels[0]
    );
  }, [masterData.levels, activeList, focusedExtraGroupKey]);

  const unpricedItemsCount = useMemo(
    () =>
      selectedLevelData
        ? selectedLevelData.items.filter((i) => i.unitPriceBase <= 0).length
        : 0,
    [selectedLevelData]
  );

  const handleCopyPurchaseOrder = async () => {
    const text = buildPurchaseOrderShareText(masterData, discountPercent);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopiedOrder(true);
    setTimeout(() => setCopiedOrder(false), 2500);
  };

  const handleDownloadCSV = () => {
    const csv = buildPurchaseOrderCSV(masterData);
    const blob = new Blob(['\uFEFF' + csv], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'lista-principal-pedido-de-compras.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <section
      aria-label="Lista Principal Alimentada pelos Pedidos dos Usuários"
      className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-white dark:bg-slate-900 overflow-hidden"
    >
      {/* Top Header & Emitir Pedido de Compras CTA */}
      <div className="flex flex-col gap-4 border-b border-blue-100 dark:border-blue-900/50 bg-blue-50/60 dark:bg-blue-950/25 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100">
              Lista Principal Alimentada pelos Usuários
            </h2>
            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 dark:bg-emerald-950/60 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">
              {masterData.totalUsers}{' '}
              {masterData.totalUsers === 1 ? 'participante' : 'participantes'} ·{' '}
              {formatNumber(masterData.totalUnits)} un
            </span>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Cada pedido enviado pelos usuários alimenta o seu nível abaixo. Preencha manualmente o preço unitário de cada item para calcular os totais e emitir o pedido de compras.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {masterData.consolidatedItems.length > 0 && (
            <>
              <button
                type="button"
                onClick={handleCopyPurchaseOrder}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                {copiedOrder ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                    <span>Pedido Copiado</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Copiar Pedido</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleDownloadCSV}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Baixar CSV</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={onEmitPurchaseOrder}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 whitespace-nowrap"
          >
            <FileCheck2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Emitir Pedido de Compras</span>
          </button>
        </div>
      </div>

      {/* Per-Level Cards Grid (synchronized with activeListId) */}
      <div className="grid grid-cols-1 gap-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 p-4 sm:grid-cols-2 lg:grid-cols-4">
        {masterData.levels.map((lvl) => {
          const isSelected =
            selectedLevelData?.groupKey === lvl.groupKey;
          const hasOrders = lvl.usersCount > 0 || lvl.unitsCount > 0;
          return (
            <button
              key={lvl.groupKey}
              type="button"
              onClick={() => {
                if (lvl.linkedListId) {
                  setFocusedExtraGroupKey(null);
                  onSelectList(lvl.linkedListId);
                } else {
                  setFocusedExtraGroupKey(lvl.groupKey);
                }
              }}
              className={`rounded-lg border p-3.5 text-left transition-colors ${
                isSelected
                  ? 'border-blue-600 bg-blue-50/80 dark:bg-blue-950/40 ring-1 ring-blue-600/30'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-bold text-slate-900 dark:text-slate-100">
                  {lvl.levelLabel}
                </span>
                <span
                  className={`font-mono text-[11px] font-semibold tabular-nums shrink-0 ${
                    hasOrders
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-slate-400 dark:text-slate-500'
                  }`}
                >
                  {hasOrders
                    ? `${lvl.usersCount} ${lvl.usersCount === 1 ? 'envio' : 'envios'}`
                    : 'Sem envios'}
                </span>
              </div>
              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="font-mono text-sm font-bold tabular-nums text-blue-700 dark:text-blue-400">
                  {lvl.totalFinalPrice > 0
                    ? formatBRL(lvl.totalFinalPrice)
                    : hasOrders
                    ? 'A definir'
                    : formatBRL(0)}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                  {formatNumber(lvl.unitsCount)} un · {lvl.items.length}{' '}
                  {lvl.items.length === 1 ? 'item' : 'itens'}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Selected Level Live Assembled Items Table */}
      {panelNotice && (
        <div
          role={panelNotice.ok ? 'status' : 'alert'}
          className={`flex items-center justify-between gap-2 border-b px-5 py-2.5 text-xs font-medium ${
            panelNotice.ok
              ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
              : 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
          }`}
        >
          <span>{panelNotice.message}</span>
          <button
            type="button"
            onClick={() => setPanelNotice(null)}
            className="underline hover:no-underline shrink-0"
          >
            Fechar
          </button>
        </div>
      )}

      {selectedLevelData && (
        <div>
          <div className="flex flex-col gap-2 border-b border-slate-200 dark:border-slate-800 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <Layers className="h-4 w-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Lista Montada — {selectedLevelData.levelLabel}
              </h3>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                ({selectedLevelData.usersCount}{' '}
                {selectedLevelData.usersCount === 1 ? 'usuário alimentou' : 'usuários alimentaram'} ·{' '}
                {formatNumber(selectedLevelData.peopleCount)}{' '}
                {selectedLevelData.peopleCount === 1 ? 'pessoa' : 'pessoas'})
              </span>
              {unpricedItemsCount > 0 && (
                <span className="rounded bg-amber-100 dark:bg-amber-950/60 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                  {unpricedItemsCount}{' '}
                  {unpricedItemsCount === 1 ? 'item sem preço' : 'itens sem preço'}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {selectedLevelData.contributors.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400">
                  <Users className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                  {selectedLevelData.contributors.map((c, idx) => (
                    <span key={c.ownerId || `${c.ownerName}-${idx}`}>
                      <strong className="font-medium text-slate-800 dark:text-slate-200">
                        {c.ownerName}
                      </strong>{' '}
                      ({formatNumber(c.unitsCount)} un)
                      {idx < selectedLevelData.contributors.length - 1 ? ' · ' : ''}
                    </span>
                  ))}
                </div>
              )}

              {onDeleteAssembledLevel &&
                (selectedLevelData.items.length > 0 || selectedLevelData.usersCount > 0) && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    {confirmDeleteKey === selectedLevelData.groupKey ? (
                      <>
                        <button
                          type="button"
                          disabled={deletingLevel}
                          onClick={async () => {
                            setDeletingLevel(true);
                            try {
                              const res = await onDeleteAssembledLevel(
                                selectedLevelData.levelKey,
                                selectedLevelData.levelLabel
                              );
                              setPanelNotice({ ok: res.ok, message: res.message });
                              if (res.ok) {
                                setConfirmDeleteKey(null);
                                setFocusedExtraGroupKey(null);
                              }
                            } finally {
                              setDeletingLevel(false);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-60 whitespace-nowrap"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{deletingLevel ? 'Deletando...' : 'Confirmar exclusão'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={deletingLevel}
                          onClick={() => setConfirmDeleteKey(null)}
                          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          Cancelar
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteKey(selectedLevelData.groupKey)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/30 px-2.5 py-1.5 text-xs font-semibold text-red-700 dark:text-red-300 transition-colors hover:bg-red-100 dark:hover:bg-red-950/60 whitespace-nowrap"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Deletar lista montada</span>
                      </button>
                    )}
                  </div>
                )}
            </div>
          </div>

          {selectedLevelData.items.length === 0 ? (
            <div className="px-5 py-8 text-center">
              <p className="text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-300">
                Nenhum usuário enviou pedidos para &ldquo;{selectedLevelData.levelLabel}&rdquo; ainda.
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Assim que os participantes enviarem seus pedidos neste nível, os materiais serão somados aqui automaticamente.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[780px] border-collapse text-left text-xs sm:text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/70 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    <th className="py-2.5 pl-5 pr-3">Material & Participantes</th>
                    <th className="py-2.5 px-3">Marca</th>
                    <th className="py-2.5 px-3 text-right">Qtd. Somada</th>
                    <th className="py-2.5 px-3 text-right w-36">Preço Unit. (Manual)</th>
                    <th className="py-2.5 px-3 text-right">Unit. c/ Desc.</th>
                    <th className="py-2.5 pl-3 pr-5 text-right">Subtotal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {selectedLevelData.items.map((item) => (
                    <tr
                      key={item.key}
                      className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40"
                    >
                      <td className="py-2.5 pl-5 pr-3">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {item.name}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          {item.contributors
                            .map((c) => `${c.ownerName}: ${formatNumber(c.quantity)} ${item.unitLabel}`)
                            .join(' · ')}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-xs text-slate-700 dark:text-slate-300">
                        {item.brand}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-semibold tabular-nums text-blue-700 dark:text-blue-400">
                        {formatNumber(item.totalQuantity)} {item.unitLabel}
                      </td>
                      <td className="py-2.5 px-3 align-middle">
                        <AdminPriceInput
                          value={item.unitPriceBase}
                          onChange={(val) =>
                            onSetAdminItemPrice?.(
                              selectedLevelData.levelKey,
                              selectedLevelData.levelLabel,
                              item,
                              val
                            )
                          }
                          ariaLabel={`Preço unitário manual de ${item.name}`}
                        />
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {item.unitPriceFinal > 0 ? formatBRL(item.unitPriceFinal) : '—'}
                      </td>
                      <td className="py-2.5 pl-3 pr-5 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                        {item.totalFinalPrice > 0 ? formatBRL(item.totalFinalPrice) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-800/80 text-xs sm:text-sm font-semibold">
                    <td className="py-3 pl-5 pr-3 text-slate-900 dark:text-slate-100" colSpan={2}>
                      Total em {selectedLevelData.levelLabel} (Geral de Todos os Níveis: {formatBRL(masterData.totalFinalPrice)})
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {formatNumber(selectedLevelData.unitsCount)} un
                    </td>
                    <td className="py-3 px-3 text-right text-slate-400">—</td>
                    <td className="py-3 px-3 text-right text-slate-400">—</td>
                    <td className="py-3 pl-3 pr-5 text-right font-mono font-bold tabular-nums text-blue-700 dark:text-blue-400">
                      {selectedLevelData.totalFinalPrice > 0
                        ? formatBRL(selectedLevelData.totalFinalPrice)
                        : 'A definir'}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
