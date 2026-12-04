import { Minus, Plus, Trash2, Users } from 'lucide-react';
import { GRADE_LEVEL_META } from '../data/catalog';
import {
  DiscountConfig,
  GradeLevelKey,
  GradeList,
  SpreadsheetOrder,
} from '../types/stationery';
import {
  calculateListSummary,
  formatBRL,
  formatNumber,
  getActiveDiscountTier,
  getNextDiscountTier,
} from '../utils/calculations';
import { buildAdminMasterPurchaseData } from '../utils/orderAggregation';

interface GroupControlsBarProps {
  lists: GradeList[];
  activeListId: string;
  discountPercent: number;
  discountConfig: DiscountConfig;
  isAdmin?: boolean;
  orders?: SpreadsheetOrder[];
  onSelectList: (id: string) => void;
  onAddList: (levelKey: GradeLevelKey) => void;
  onRemoveList: (id: string) => void;
  onChangeLevelKey: (listId: string, levelKey: GradeLevelKey, applyPreset: boolean) => void;
  onChangeLevelLabel: (listId: string, label: string) => void;
  onChangePeopleCount: (listId: string, count: number) => void;
  onOpenDiscounts?: () => void;
}

export function GroupControlsBar({
  lists,
  activeListId,
  discountPercent,
  discountConfig,
  isAdmin = false,
  orders = [],
  onSelectList,
  onAddList,
  onRemoveList,
  onChangeLevelKey,
  onChangeLevelLabel,
  onChangePeopleCount,
  onOpenDiscounts,
}: GroupControlsBarProps) {
  const activeList = lists.find((l) => l.id === activeListId) ?? lists[0];
  const totalPeopleAllLists = lists.reduce((acc, l) => acc + l.peopleCount, 0);

  const activeTier = getActiveDiscountTier(totalPeopleAllLists, discountConfig.tiers);
  const nextTier =
    discountConfig.mode === 'tiers'
      ? getNextDiscountTier(totalPeopleAllLists, discountConfig.tiers)
      : null;

  const activeSummary = calculateListSummary(activeList, discountPercent);
  const allSummaries = lists.map((l) => calculateListSummary(l, discountPercent));
  const grandTotalFinal = allSummaries.reduce((acc, s) => acc + s.groupFinalTotal, 0);
  const grandTotalBase = allSummaries.reduce((acc, s) => acc + s.groupBaseTotal, 0);
  const grandTotalUnits = allSummaries.reduce((acc, s) => acc + s.totalPhysicalUnits, 0);
  const grandSavings = grandTotalBase - grandTotalFinal;

  const masterLevels = isAdmin && orders.length > 0
    ? buildAdminMasterPurchaseData(lists, orders, discountPercent).levels
    : [];
  const normLabel = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

  return (
    <section aria-label="Configuração do grupo e cálculo de valores" className="space-y-6">
      {/* Multi-level selector strip */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900/90 p-1.5">
          {lists.map((list) => {
            const isSelected = list.id === activeList.id;
            const fedLevel = masterLevels.find(
              (ml) =>
                ml.linkedListId === list.id ||
                (ml.levelKey === list.levelKey &&
                  normLabel(ml.levelLabel) === normLabel(list.levelLabel))
            );
            const hasFedOrders = Boolean(
              fedLevel && (fedLevel.usersCount > 0 || fedLevel.unitsCount > 0)
            );
            return (
              <button
                key={list.id}
                type="button"
                onClick={() => onSelectList(list.id)}
                className={`inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-xs transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                  isSelected
                    ? 'bg-emerald-400 text-slate-950 border border-emerald-600 dark:border-emerald-200 font-bold shadow-xs ring-2 ring-emerald-500/40'
                    : 'bg-emerald-700 dark:bg-emerald-800/95 text-emerald-50 border border-emerald-600 dark:border-emerald-600/80 font-medium hover:bg-emerald-600 dark:hover:bg-emerald-700'
                }`}
              >
                <span className="max-w-[180px] truncate">{list.levelLabel}</span>
                <span
                  aria-hidden="true"
                  className={isSelected ? 'text-emerald-950/70' : 'text-emerald-200/80'}
                >
                  ·
                </span>
                <span
                  className={`font-mono tabular-nums ${
                    isSelected ? 'text-slate-950' : 'text-emerald-100'
                  }`}
                >
                  {hasFedOrders && fedLevel
                    ? `${fedLevel.usersCount} ${fedLevel.usersCount === 1 ? 'pedido' : 'pedidos'} · ${formatNumber(fedLevel.unitsCount)} un`
                    : `${list.peopleCount} ${list.peopleCount === 1 ? 'pessoa' : 'pessoas'}`}
                </span>
              </button>
            );
          })}
        </div>

        {isAdmin && (
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => {
                const usedKeys = new Set(lists.map((l) => l.levelKey));
                const nextOrder: GradeLevelKey[] = ['infantil', 'fund1', 'fund2', 'medio', 'personalizado'];
                const available = nextOrder.find((k) => !usedKeys.has(k)) ?? 'personalizado';
                onAddList(available);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors hover:border-slate-300 dark:hover:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              <Plus className="h-3.5 w-3.5 text-blue-700 dark:text-blue-400" aria-hidden="true" />
              <span>Adicionar outro nível</span>
            </button>
          </div>
        )}
      </div>

      {/* Main Configuration & Live Totals Surface */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        {/* Top half: Active List Level + People Counter */}
        <div className="grid grid-cols-1 gap-6 p-5 sm:p-6 lg:grid-cols-12 lg:items-end">
          {/* Nível Escolar */}
          <div className="lg:col-span-4">
            <label
              htmlFor="grade-level-select"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
            >
              Nível escolar da criança
            </label>
            {isAdmin ? (
              <select
                id="grade-level-select"
                value={activeList.levelKey}
                onChange={(e) =>
                  onChangeLevelKey(activeList.id, e.target.value as GradeLevelKey, true)
                }
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm font-medium text-slate-900 dark:text-slate-100 transition-colors focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              >
                {(Object.keys(GRADE_LEVEL_META) as GradeLevelKey[]).map((key) => (
                  <option key={key} value={key}>
                    {GRADE_LEVEL_META[key].name}
                  </option>
                ))}
              </select>
            ) : (
              <div
                id="grade-level-select"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 px-3.5 py-2.5 text-sm font-medium text-slate-800 dark:text-slate-200"
              >
                {GRADE_LEVEL_META[activeList.levelKey]?.name || activeList.levelKey}
              </div>
            )}
          </div>

          {/* Nome da Lista / Turma */}
          <div className="lg:col-span-4">
            <label
              htmlFor="grade-label-input"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
            >
              Nome da lista / série ou turma
            </label>
            {isAdmin ? (
              <div className="flex items-center gap-2">
                <input
                  id="grade-label-input"
                  type="text"
                  value={activeList.levelLabel}
                  onChange={(e) => onChangeLevelLabel(activeList.id, e.target.value)}
                  placeholder="Ex: 3º Ano B — Manhã"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 transition-colors focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
                {lists.length > 1 && (
                  <button
                    type="button"
                    onClick={() => onRemoveList(activeList.id)}
                    title="Remover este nível do grupo"
                    aria-label="Remover este nível do grupo"
                    className="inline-flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 transition-colors hover:border-red-200 dark:hover:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/50 hover:text-red-600 dark:hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </div>
            ) : (
              <div
                id="grade-label-input"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 px-3.5 py-2.5 text-sm font-semibold text-slate-900 dark:text-slate-100"
              >
                {activeList.levelLabel}
              </div>
            )}
          </div>

          {/* Quantidade de Pessoas */}
          <div className="lg:col-span-4">
            <div className="flex items-center justify-between mb-1.5">
              <label
                htmlFor="people-count-input"
                className="text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Quantidade de pessoas neste nível
              </label>
              {isAdmin && lists.length > 1 && (
                <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  Total grupo: {totalPeopleAllLists}
                </span>
              )}
            </div>
            <div className="flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 p-1">
              <button
                type="button"
                onClick={() =>
                  onChangePeopleCount(activeList.id, Math.max(1, activeList.peopleCount - 1))
                }
                aria-label="Diminuir quantidade de pessoas"
                className="inline-flex h-9 w-10 shrink-0 items-center justify-center rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 transition-colors hover:bg-slate-100 dark:hover:bg-slate-700 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <Minus className="h-4 w-4" aria-hidden="true" />
              </button>
              <div className="flex flex-1 items-center justify-center gap-2 px-3">
                <Users className="h-4 w-4 text-slate-400 shrink-0" aria-hidden="true" />
                <input
                  id="people-count-input"
                  type="number"
                  min={1}
                  max={999}
                  value={activeList.peopleCount}
                  onChange={(e) => {
                    const parsed = parseInt(e.target.value, 10);
                    onChangePeopleCount(
                      activeList.id,
                      Number.isNaN(parsed) ? 1 : Math.max(1, Math.min(999, parsed))
                    );
                  }}
                  className="w-16 bg-transparent text-center font-mono text-base font-semibold tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none"
                />
                <span className="text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                  {activeList.peopleCount === 1 ? 'pessoa' : 'pessoas'}
                </span>
              </div>
              <button
                type="button"
                onClick={() =>
                  onChangePeopleCount(activeList.id, Math.min(999, activeList.peopleCount + 1))
                }
                aria-label="Aumentar quantidade de pessoas"
                className="inline-flex h-9 w-10 shrink-0 items-center justify-center rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 transition-colors hover:bg-slate-100 dark:hover:bg-slate-700 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        {/* Bottom half: 4-column live calculation KPI strip */}
        <div className="grid grid-cols-1 divide-y divide-slate-200 dark:divide-slate-800 border-t border-slate-200 dark:border-slate-800 sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
          {/* Metric 1: Pessoas & Desconto */}
          <div className="p-5 sm:border-b sm:border-r lg:border-b-0 border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Desconto coletivo ativo
              </span>
              {onOpenDiscounts && (
                <button
                  type="button"
                  onClick={onOpenDiscounts}
                  className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
                >
                  Ajustar faixas
                </button>
              )}
            </div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="font-mono text-2xl font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                {discountPercent}%
              </span>
              <span className="text-xs text-slate-600 dark:text-slate-400 truncate">
                {discountConfig.mode === 'manual' ? 'Manual' : activeTier.label}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {nextTier
                ? `Faltam ${nextTier.minPeople - totalPeopleAllLists} ${
                    nextTier.minPeople - totalPeopleAllLists === 1 ? 'pessoa' : 'pessoas'
                  } para ${nextTier.discountPercent}%`
                : discountConfig.mode === 'tiers'
                ? 'Faixa máxima de atacado atingida'
                : `Baseado em ${totalPeopleAllLists} pessoas no grupo`}
            </p>
          </div>

          {/* Metric 2: Itens & Unidades */}
          <div className="p-5 sm:border-b lg:border-b-0 border-slate-200 dark:border-slate-800">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Volume de itens ({activeList.levelLabel})
            </span>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {formatNumber(activeSummary.totalPhysicalUnits)}
              </span>
              <span className="text-xs text-slate-600 dark:text-slate-400">
                unidades no pedido
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              {activeSummary.activeItemsCount} tipos · {activeSummary.unitsPerChild} un/criança
              {isAdmin && lists.length > 1 ? ` · ${formatNumber(grandTotalUnits)} total` : ''}
            </p>
          </div>

          {/* Metric 3: Valor Unitário da Lista */}
          <div className="p-5 sm:border-r lg:border-r border-slate-200 dark:border-slate-800">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Preço unitário da lista (por criança)
            </span>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {activeSummary.perChildBaseTotal > 0
                  ? formatBRL(activeSummary.perChildFinalTotal)
                  : 'A definir'}
              </span>
              {discountPercent > 0 && activeSummary.perChildBaseTotal > 0 && (
                <span className="font-mono text-xs tabular-nums text-slate-400 dark:text-slate-500 line-through">
                  {formatBRL(activeSummary.perChildBaseTotal)}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-emerald-700 dark:text-emerald-400 font-medium tabular-nums">
              {activeSummary.perChildBaseTotal <= 0
                ? 'Preços definidos manualmente pelo administrador'
                : discountPercent > 0
                ? `Economia de ${formatBRL(
                    activeSummary.perChildBaseTotal - activeSummary.perChildFinalTotal
                  )} por lista`
                : 'Adicione 5+ pessoas para ativar desconto'}
            </p>
          </div>

          {/* Metric 4: Valor Final Total */}
          <div className="bg-slate-50/70 dark:bg-slate-800/40 p-5 rounded-b-xl lg:rounded-bl-none lg:rounded-br-xl">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
              {isAdmin && lists.length > 1
                ? `Valor final do grupo (${totalPeopleAllLists} pessoas)`
                : `Valor final da lista (${activeList.peopleCount} ${
                    activeList.peopleCount === 1 ? 'pessoa' : 'pessoas'
                  })`}
            </span>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="font-mono text-2xl font-bold tabular-nums text-blue-700 dark:text-blue-400">
                {(isAdmin && lists.length > 1 ? grandTotalBase : activeSummary.groupBaseTotal) > 0
                  ? formatBRL(isAdmin && lists.length > 1 ? grandTotalFinal : activeSummary.groupFinalTotal)
                  : 'A definir'}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
              {(isAdmin && lists.length > 1 ? grandTotalBase : activeSummary.groupBaseTotal) <= 0 ? (
                'Aguardando definição manual de preços'
              ) : (isAdmin && lists.length > 1 ? grandSavings : activeSummary.groupSavings) > 0 ? (
                <>
                  Economia total:{' '}
                  <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                    {formatBRL(isAdmin && lists.length > 1 ? grandSavings : activeSummary.groupSavings)}
                  </span>
                </>
              ) : (
                `Sem desconto: ${formatBRL(activeSummary.groupBaseTotal)}`
              )}
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
