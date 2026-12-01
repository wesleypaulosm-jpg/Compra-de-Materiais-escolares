import { Plus, RotateCcw, Trash2 } from 'lucide-react';
import { DEFAULT_DISCOUNT_TIERS } from '../data/catalog';
import { DiscountConfig, DiscountTier, GradeList } from '../types/stationery';
import { calculateListSummary, formatBRL } from '../utils/calculations';

interface DiscountRulesViewProps {
  discountConfig: DiscountConfig;
  totalPeople: number;
  activeList: GradeList;
  onChangeDiscountConfig: (next: DiscountConfig) => void;
}

export function DiscountRulesView({
  discountConfig,
  totalPeople,
  activeList,
  onChangeDiscountConfig,
}: DiscountRulesViewProps) {
  const baseSummary = calculateListSummary(activeList, 0);

  const handleUpdateTier = (id: string, patch: Partial<DiscountTier>) => {
    onChangeDiscountConfig({
      ...discountConfig,
      tiers: discountConfig.tiers.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    });
  };

  const handleAddTier = () => {
    const maxPeople = discountConfig.tiers.reduce(
      (max, t) => Math.max(max, t.minPeople),
      0
    );
    const maxDiscount = discountConfig.tiers.reduce(
      (max, t) => Math.max(max, t.discountPercent),
      0
    );
    onChangeDiscountConfig({
      ...discountConfig,
      tiers: [
        ...discountConfig.tiers,
        {
          id: `tier-${Date.now()}`,
          label: 'Nova faixa coletiva',
          minPeople: maxPeople + 10,
          discountPercent: Math.min(80, maxDiscount + 5),
        },
      ],
    });
  };

  const handleRemoveTier = (id: string) => {
    if (discountConfig.tiers.length <= 1) return;
    onChangeDiscountConfig({
      ...discountConfig,
      tiers: discountConfig.tiers.filter((t) => t.id !== id),
    });
  };

  const sortedTiers = [...discountConfig.tiers].sort(
    (a, b) => a.minPeople - b.minPeople
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Regras de Desconto por Volume
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Configure como o percentual de desconto é aplicado conforme a quantidade de pessoas no grupo.
          </p>
        </div>

        <button
          type="button"
          onClick={() =>
            onChangeDiscountConfig({
              mode: 'tiers',
              manualPercent: 15,
              tiers: DEFAULT_DISCOUNT_TIERS,
            })
          }
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap shrink-0"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Restaurar faixas padrão</span>
        </button>
      </div>

      {/* Mode Switcher */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Modo de cálculo do desconto
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Use faixas progressivas por participantes ou informe um desconto único negociado com a papelaria.
            </p>
          </div>

          <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-1 shrink-0">
            <button
              type="button"
              onClick={() =>
                onChangeDiscountConfig({ ...discountConfig, mode: 'tiers' })
              }
              className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                discountConfig.mode === 'tiers'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Faixas por Volume
            </button>
            <button
              type="button"
              onClick={() =>
                onChangeDiscountConfig({ ...discountConfig, mode: 'manual' })
              }
              className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                discountConfig.mode === 'manual'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Desconto Fixo (%)
            </button>
          </div>
        </div>

        {discountConfig.mode === 'manual' ? (
          <div className="border-t border-slate-200 dark:border-slate-800 pt-5">
            <div className="max-w-xs">
              <label
                htmlFor="manual-discount-input"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Percentual de desconto fixo negociado (%)
              </label>
              <div className="flex items-center gap-3">
                <input
                  id="manual-discount-input"
                  type="number"
                  min={0}
                  max={90}
                  value={discountConfig.manualPercent}
                  onChange={(e) => {
                    const parsed = parseFloat(e.target.value);
                    onChangeDiscountConfig({
                      ...discountConfig,
                      manualPercent: Number.isNaN(parsed)
                        ? 0
                        : Math.max(0, Math.min(90, parsed)),
                    });
                  }}
                  className="w-28 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-right font-mono text-base font-semibold tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-600 focus:outline-none"
                />
                <span className="text-sm font-medium text-slate-600 dark:text-slate-400">
                  % sobre o preço base
                </span>
              </div>
            </div>
          </div>
        ) : (
          <div className="border-t border-slate-200 dark:border-slate-800 pt-5 space-y-4">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    <th className="py-2.5 pr-3">Descrição da Faixa</th>
                    <th className="py-2.5 px-3 text-right">Mín. Pessoas</th>
                    <th className="py-2.5 px-3 text-right">Desconto (%)</th>
                    <th className="py-2.5 px-3 text-right">
                      Lista {activeList.levelLabel} (unit.)
                    </th>
                    <th className="py-2.5 pl-3 text-right w-16">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                  {sortedTiers.map((tier, idx) => {
                    const nextTier = sortedTiers[idx + 1];
                    const isCurrent =
                      totalPeople >= tier.minPeople &&
                      (!nextTier || totalPeople < nextTier.minPeople);
                    const simulatedUnitPrice =
                      baseSummary.perChildBaseTotal * (1 - tier.discountPercent / 100);

                    return (
                      <tr
                        key={tier.id}
                        className={
                          isCurrent
                            ? 'bg-blue-50/50 dark:bg-blue-950/30'
                            : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/40'
                        }
                      >
                        <td className="py-2.5 pr-3">
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              value={tier.label}
                              onChange={(e) =>
                                handleUpdateTier(tier.id, { label: e.target.value })
                              }
                              className="w-full max-w-[220px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-slate-900 dark:text-slate-100 focus:border-blue-600 focus:outline-none"
                            />
                            {isCurrent && (
                              <span className="text-xs font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                                Faixa atual
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <input
                            type="number"
                            min={1}
                            max={999}
                            value={tier.minPeople}
                            onChange={(e) =>
                              handleUpdateTier(tier.id, {
                                minPeople: Math.max(1, parseInt(e.target.value, 10) || 1),
                              })
                            }
                            className="w-20 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-right font-mono text-sm tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-600 focus:outline-none"
                          />
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <div className="inline-flex items-center gap-1">
                            <input
                              type="number"
                              min={0}
                              max={90}
                              value={tier.discountPercent}
                              onChange={(e) =>
                                handleUpdateTier(tier.id, {
                                  discountPercent: Math.max(
                                    0,
                                    Math.min(90, parseFloat(e.target.value) || 0)
                                  ),
                                })
                              }
                              className="w-20 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-right font-mono text-sm font-semibold tabular-nums text-emerald-700 dark:text-emerald-400 focus:border-blue-600 focus:outline-none"
                            />
                            <span className="text-xs text-slate-500 dark:text-slate-400">%</span>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                          {formatBRL(simulatedUnitPrice)}
                        </td>
                        <td className="py-2.5 pl-3 text-right">
                          {discountConfig.tiers.length > 1 && (
                            <button
                              type="button"
                              onClick={() => handleRemoveTier(tier.id)}
                              aria-label={`Remover faixa ${tier.label}`}
                              className="rounded p-1.5 text-slate-400 hover:bg-red-50 dark:hover:bg-red-950/50 hover:text-red-600 dark:hover:text-red-400"
                            >
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <button
              type="button"
              onClick={handleAddTier}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Adicionar nova faixa de desconto</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
