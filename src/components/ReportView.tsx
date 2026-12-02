import { useMemo, useState } from 'react';
import { Download, Printer, User, Users } from 'lucide-react';
import { GRADE_LEVEL_META } from '../data/catalog';
import { GradeList, SpreadsheetOrder } from '../types/stationery';
import {
  calculateListSummary,
  formatBRL,
  formatNumber,
} from '../utils/calculations';
import {
  aggregateOrdersByGradeLevel,
  aggregateOrdersByUser,
} from '../utils/orderAggregation';

interface ReportViewProps {
  lists: GradeList[];
  orders?: SpreadsheetOrder[];
  discountPercent: number;
}

export function ReportView({ lists, orders = [], discountPercent }: ReportViewProps) {
  const [selectedListFilter, setSelectedListFilter] = useState<string>('all');

  const aggregatedOrdersByLevel = useMemo(
    () => aggregateOrdersByGradeLevel(orders),
    [orders]
  );

  const aggregatedOrdersByUser = useMemo(
    () => aggregateOrdersByUser(orders),
    [orders]
  );

  const userLevelOrderRows = useMemo(
    () =>
      aggregatedOrdersByUser.flatMap((u) =>
        u.levelGroups.map((lg) => ({
          key: `${u.ownerId}__${lg.groupKey}`,
          ownerName: u.ownerName,
          ownerEmail: u.ownerEmail,
          levelKey: lg.levelKey,
          levelMetaName: lg.levelMetaName,
          levelLabel: lg.levelLabel,
          peopleCount: lg.peopleCount,
          unitsCount: lg.unitsCount,
          unitListPrice: lg.unitListPrice,
          finalTotalPrice: lg.totalFinalPrice,
        }))
      ),
    [aggregatedOrdersByUser]
  );

  const ordersGrandTotals = useMemo(
    () =>
      aggregatedOrdersByUser.reduce(
        (acc, u) => {
          acc.people += u.totalPeople;
          acc.units += u.totalUnits;
          acc.final += u.totalFinalPrice;
          return acc;
        },
        { people: 0, units: 0, final: 0 }
      ),
    [aggregatedOrdersByUser]
  );

  const listSummaries = useMemo(
    () =>
      lists.map((list) => ({
        list,
        summary: calculateListSummary(list, discountPercent),
      })),
    [lists, discountPercent]
  );

  const totals = useMemo(() => {
    return listSummaries.reduce(
      (acc, { summary }) => {
        acc.people += summary.peopleCount;
        acc.unitsPerChild += summary.unitsPerChild;
        acc.totalUnits += summary.totalPhysicalUnits;
        acc.perChildBaseSum += summary.perChildBaseTotal;
        acc.perChildFinalSum += summary.perChildFinalTotal;
        acc.groupBase += summary.groupBaseTotal;
        acc.groupFinal += summary.groupFinalTotal;
        acc.groupSavings += summary.groupSavings;
        return acc;
      },
      {
        people: 0,
        unitsPerChild: 0,
        totalUnits: 0,
        perChildBaseSum: 0,
        perChildFinalSum: 0,
        groupBase: 0,
        groupFinal: 0,
        groupSavings: 0,
      }
    );
  }, [listSummaries]);

  const filteredDetailLists = useMemo(() => {
    if (selectedListFilter === 'all') return listSummaries;
    return listSummaries.filter(({ list }) => list.id === selectedListFilter);
  }, [listSummaries, selectedListFilter]);

  const discountMultiplier = 1 - discountPercent / 100;

  const handleDownloadReportCSV = () => {
    const escape = (val: string | number) =>
      `"${String(val).replace(/"/g, '""')}"`;

    const lines: string[] = [];

    lines.push('CAMPO 1 - VALORES INDIVIDUAIS POR PESSOA E POR LISTA');
    lines.push(
      [
        'Lista / Turma',
        'Nível Escolar',
        'Tipos de Itens',
        'Unidades por Pessoa',
        'Valor Individual Sem Desconto (R$)',
        'Economia Individual (R$)',
        'Valor Individual Final por Pessoa (R$)',
      ]
        .map(escape)
        .join(';')
    );

    for (const { list, summary } of listSummaries) {
      const individualSavings =
        summary.perChildBaseTotal - summary.perChildFinalTotal;
      lines.push(
        [
          escape(list.levelLabel),
          escape(GRADE_LEVEL_META[list.levelKey]?.shortName || list.levelKey),
          summary.activeItemsCount,
          summary.unitsPerChild,
          summary.perChildBaseTotal.toFixed(2).replace('.', ','),
          individualSavings.toFixed(2).replace('.', ','),
          summary.perChildFinalTotal.toFixed(2).replace('.', ','),
        ].join(';')
      );
    }

    lines.push('');
    lines.push('CAMPO 2 - VALORES EM GRUPO POR LISTAS');
    lines.push(
      [
        'Lista / Turma',
        'Nível Escolar',
        'Pessoas no Grupo',
        'Total Unidades do Grupo',
        'Desconto Aplicado (%)',
        'Total Grupo Sem Desconto (R$)',
        'Economia do Grupo (R$)',
        'Valor Final do Grupo (R$)',
      ]
        .map(escape)
        .join(';')
    );

    for (const { list, summary } of listSummaries) {
      lines.push(
        [
          escape(list.levelLabel),
          escape(GRADE_LEVEL_META[list.levelKey]?.shortName || list.levelKey),
          summary.peopleCount,
          summary.totalPhysicalUnits,
          discountPercent.toFixed(1).replace('.', ','),
          summary.groupBaseTotal.toFixed(2).replace('.', ','),
          summary.groupSavings.toFixed(2).replace('.', ','),
          summary.groupFinalTotal.toFixed(2).replace('.', ','),
        ].join(';')
      );
    }

    lines.push(
      [
        escape('TOTAL GERAL DO GRUPO'),
        escape(`${lists.length} ${lists.length === 1 ? 'lista' : 'listas'}`),
        totals.people,
        totals.totalUnits,
        discountPercent.toFixed(1).replace('.', ','),
        totals.groupBase.toFixed(2).replace('.', ','),
        totals.groupSavings.toFixed(2).replace('.', ','),
        totals.groupFinal.toFixed(2).replace('.', ','),
      ].join(';')
    );

    if (userLevelOrderRows.length > 0) {
      lines.push('');
      lines.push('PEDIDOS RECEBIDOS DOS USUARIOS - DISCRIMINADO POR NIVEL');
      lines.push(
        [
          'Responsavel',
          'Nivel Escolar',
          'Turma / Lista',
          'Pessoas',
          'Unidades Totais',
          'Valor Unitario p/ Pessoa (R$)',
          'Valor Total do Nivel (R$)',
        ]
          .map(escape)
          .join(';')
      );
      for (const row of userLevelOrderRows) {
        lines.push(
          [
            escape(row.ownerName),
            escape(row.levelMetaName),
            escape(row.levelLabel),
            row.peopleCount,
            row.unitsCount,
            row.unitListPrice.toFixed(2).replace('.', ','),
            row.finalTotalPrice.toFixed(2).replace('.', ','),
          ].join(';')
        );
      }

      lines.push('');
      lines.push('PEDIDOS RECEBIDOS DOS USUARIOS - AGREGADO EM GRUPO POR NIVEL');
      lines.push(
        [
          'Nivel Escolar',
          'Qtd Pedidos',
          'Pessoas no Nivel',
          'Total Unidades',
          'Media p/ Pessoa (R$)',
          'Total Agregado do Nivel (R$)',
        ]
          .map(escape)
          .join(';')
      );
      for (const lvl of aggregatedOrdersByLevel) {
        lines.push(
          [
            escape(lvl.levelName),
            lvl.ordersCount,
            lvl.peopleCount,
            lvl.unitsCount,
            lvl.averagePerPerson.toFixed(2).replace('.', ','),
            lvl.totalFinalPrice.toFixed(2).replace('.', ','),
          ].join(';')
        );
      }
    }

    const csv = lines.join('\n');
    const blob = new Blob(['\uFEFF' + csv], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'relatorio-valores-individuais-e-grupo.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-8">
      {/* Report Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Relatório de Valores
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Comparativo completo entre os valores individuais por pessoa em cada
            lista e os totais consolidados em grupo ({lists.length}{' '}
            {lists.length === 1 ? 'lista' : 'listas'} · {totals.people}{' '}
            {totals.people === 1 ? 'pessoa' : 'pessoas'} ·{' '}
            <span className="font-semibold text-emerald-700 dark:text-emerald-400">
              {discountPercent}% de desconto
            </span>
            ).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 no-print">
          <button
            type="button"
            onClick={handleDownloadReportCSV}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Exportar Relatório (.csv)</span>
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-800 whitespace-nowrap shrink-0"
          >
            <Printer className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Imprimir Relatório</span>
          </button>
        </div>
      </div>

      {/* CAMPO 1: Valores Individuais por Pessoa e por Lista */}
      <section
        aria-labelledby="campo-individual-title"
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
      >
        <div className="flex flex-col gap-3 border-b border-slate-200 dark:border-slate-800 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400">
              <User className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h3
                id="campo-individual-title"
                className="font-display text-base font-semibold text-slate-900 dark:text-slate-100"
              >
                1. Valores Individuais por Pessoa e por Lista
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Quanto cada pessoa/família paga individualmente em cada lista
                escolar, já considerando o desconto do grupo.
              </p>
            </div>
          </div>

          <div className="shrink-0">
            <label htmlFor="report-list-filter" className="sr-only">
              Filtrar detalhamento por lista
            </label>
            <select
              id="report-list-filter"
              value={selectedListFilter}
              onChange={(e) => setSelectedListFilter(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 focus:border-blue-600 focus:outline-none"
            >
              <option value="all">Todas as listas ({lists.length})</option>
              {lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.levelLabel}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Summary table per person per list */}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/80 text-xs font-semibold text-slate-600 dark:text-slate-300">
                <th className="py-3 pl-5 pr-3">Lista / Turma</th>
                <th className="py-3 px-3">Nível Escolar</th>
                <th className="py-3 px-3 text-right">Itens na Lista</th>
                <th className="py-3 px-3 text-right">Unidades / Pessoa</th>
                <th className="py-3 px-3 text-right">Valor Indiv. Base</th>
                <th className="py-3 px-3 text-right">Economia / Pessoa</th>
                <th className="py-3 pl-3 pr-5 text-right">
                  Valor Individual p/ Pessoa
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              {filteredDetailLists.map(({ list, summary }) => {
                const individualSavings =
                  summary.perChildBaseTotal - summary.perChildFinalTotal;
                return (
                  <tr
                    key={list.id}
                    className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40"
                  >
                    <td className="py-3.5 pl-5 pr-3 font-semibold text-slate-900 dark:text-slate-100">
                      {list.levelLabel}
                    </td>
                    <td className="py-3.5 px-3 text-xs text-slate-600 dark:text-slate-400">
                      {GRADE_LEVEL_META[list.levelKey]?.shortName ||
                        list.levelKey}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {formatNumber(summary.activeItemsCount)}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {formatNumber(summary.unitsPerChild)} un
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {formatBRL(summary.perChildBaseTotal)}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                      {individualSavings > 0
                        ? `-${formatBRL(individualSavings)}`
                        : formatBRL(0)}
                    </td>
                    <td className="py-3.5 pl-3 pr-5 text-right font-mono text-base font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                      {formatBRL(summary.perChildFinalTotal)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            {filteredDetailLists.length > 1 && (
              <tfoot>
                <tr className="border-t border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-800/80 text-xs sm:text-sm font-semibold">
                  <td
                    colSpan={4}
                    className="py-3 pl-5 pr-3 text-slate-700 dark:text-slate-300"
                  >
                    Soma de 1 lista de cada nível selecionado
                  </td>
                  <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    {formatBRL(
                      filteredDetailLists.reduce(
                        (acc, r) => acc + r.summary.perChildBaseTotal,
                        0
                      )
                    )}
                  </td>
                  <td className="py-3 px-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                    -
                    {formatBRL(
                      filteredDetailLists.reduce(
                        (acc, r) =>
                          acc +
                          (r.summary.perChildBaseTotal -
                            r.summary.perChildFinalTotal),
                        0
                      )
                    )}
                  </td>
                  <td className="py-3 pl-3 pr-5 text-right font-mono text-base font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                    {formatBRL(
                      filteredDetailLists.reduce(
                        (acc, r) => acc + r.summary.perChildFinalTotal,
                        0
                      )
                    )}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>

        {/* Itemized individual cost breakdown per list */}
        <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 p-5 space-y-4">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Detalhamento individual por item em cada lista
          </h4>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {filteredDetailLists.map(({ list, summary }) => {
              const activeItems = list.items.filter(
                (item) => item.quantityPerChild > 0
              );
              return (
                <div
                  key={list.id}
                  className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
                >
                  <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-4 py-2.5 bg-slate-50/70 dark:bg-slate-800/60">
                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {list.levelLabel}
                    </span>
                    <span className="font-mono text-xs font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                      {formatBRL(summary.perChildFinalTotal)} / pessoa
                    </span>
                  </div>

                  {activeItems.length === 0 ? (
                    <p className="px-4 py-4 text-xs text-slate-500 dark:text-slate-400">
                      Nenhum item adicionado nesta lista ainda.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800">
                      {activeItems.map((item) => {
                        const unitFinal = item.unitPrice * discountMultiplier;
                        const subtotalPerson = item.quantityPerChild * unitFinal;
                        return (
                          <div
                            key={item.id}
                            className="flex items-center justify-between gap-3 px-4 py-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="font-medium text-slate-800 dark:text-slate-200 truncate">
                                {item.name}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                {item.quantityPerChild} {item.unitLabel} ×{' '}
                                {formatBRL(unitFinal)}
                                {item.brand ? ` · ${item.brand}` : ''}
                              </div>
                            </div>
                            <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 shrink-0">
                              {formatBRL(subtotalPerson)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Received Orders by Individual Participant & Discriminated Level */}
        {userLevelOrderRows.length > 0 && (
          <div className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                Pedidos individuais recebidos ({aggregatedOrdersByUser.length}{' '}
                {aggregatedOrdersByUser.length === 1 ? 'participante' : 'participantes'} ·{' '}
                {userLevelOrderRows.length}{' '}
                {userLevelOrderRows.length === 1 ? 'nível' : 'níveis'})
              </h4>
            </div>
            <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
              <table className="w-full min-w-[720px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/80 font-semibold text-slate-600 dark:text-slate-300">
                    <th className="py-2.5 pl-4 pr-3">Responsável</th>
                    <th className="py-2.5 px-3">Nível Escolar</th>
                    <th className="py-2.5 px-3">Lista / Turma</th>
                    <th className="py-2.5 px-3 text-right">Pessoas</th>
                    <th className="py-2.5 px-3 text-right">Unidades</th>
                    <th className="py-2.5 px-3 text-right">Valor Indiv. p/ Pessoa</th>
                    <th className="py-2.5 pl-3 pr-4 text-right">Total do Nível</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {userLevelOrderRows.map((row) => (
                    <tr key={row.key} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 pl-4 pr-3 font-medium text-slate-900 dark:text-slate-100">
                        {row.ownerName}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400">
                        {row.levelMetaName}
                      </td>
                      <td className="py-2.5 px-3 text-slate-800 dark:text-slate-200">
                        {row.levelLabel}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {row.peopleCount}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {formatNumber(row.unitsCount)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                        {formatBRL(row.unitListPrice)}
                      </td>
                      <td className="py-2.5 pl-3 pr-4 text-right font-mono font-bold tabular-nums text-blue-700 dark:text-blue-400">
                        {formatBRL(row.finalTotalPrice)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* CAMPO 2: Valores em Grupo por Listas */}
      <section
        aria-labelledby="campo-grupo-title"
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
      >
        <div className="flex items-start gap-3 border-b border-slate-200 dark:border-slate-800 px-5 py-4">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-400">
            <Users className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <h3
              id="campo-grupo-title"
              className="font-display text-base font-semibold text-slate-900 dark:text-slate-100"
            >
              2. Valores em Grupo por Listas
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Total financeiro e volume de unidades de cada lista multiplicado
              pelo número de pessoas participantes no grupo.
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/80 text-xs font-semibold text-slate-600 dark:text-slate-300">
                <th className="py-3 pl-5 pr-3">Lista / Turma</th>
                <th className="py-3 px-3">Nível Escolar</th>
                <th className="py-3 px-3 text-right">Pessoas no Grupo</th>
                <th className="py-3 px-3 text-right">Total de Unidades</th>
                <th className="py-3 px-3 text-right">Grupo Sem Desconto</th>
                <th className="py-3 px-3 text-right">Economia do Grupo</th>
                <th className="py-3 pl-3 pr-5 text-right">
                  Valor Total em Grupo
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              {listSummaries.map(({ list, summary }) => (
                <tr
                  key={list.id}
                  className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40"
                >
                  <td className="py-3.5 pl-5 pr-3 font-semibold text-slate-900 dark:text-slate-100">
                    {list.levelLabel}
                  </td>
                  <td className="py-3.5 px-3 text-xs text-slate-600 dark:text-slate-400">
                    {GRADE_LEVEL_META[list.levelKey]?.shortName || list.levelKey}
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {summary.peopleCount}{' '}
                    {summary.peopleCount === 1 ? 'pessoa' : 'pessoas'}
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {formatNumber(summary.totalPhysicalUnits)} un
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {formatBRL(summary.groupBaseTotal)}
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                    {summary.groupSavings > 0
                      ? `-${formatBRL(summary.groupSavings)}`
                      : formatBRL(0)}
                  </td>
                  <td className="py-3.5 pl-3 pr-5 text-right font-mono text-base font-bold tabular-nums text-blue-700 dark:text-blue-400">
                    {formatBRL(summary.groupFinalTotal)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/90 text-sm font-semibold">
                <td
                  colSpan={2}
                  className="py-3.5 pl-5 pr-3 text-slate-900 dark:text-slate-100"
                >
                  Total Consolidado de Todas as Listas ({lists.length}{' '}
                  {lists.length === 1 ? 'lista' : 'listas'})
                </td>
                <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {totals.people} {totals.people === 1 ? 'pessoa' : 'pessoas'}
                </td>
                <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {formatNumber(totals.totalUnits)} un
                </td>
                <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                  {formatBRL(totals.groupBase)}
                </td>
                <td className="py-3.5 px-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                  -{formatBRL(totals.groupSavings)}
                </td>
                <td className="py-3.5 pl-3 pr-5 text-right font-mono text-lg font-bold tabular-nums text-blue-700 dark:text-blue-400">
                  {formatBRL(totals.groupFinal)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>

        {/* Aggregated Group Totals by Grade Level from User Submissions */}
        {orders.length > 0 && (
          <div className="border-t border-slate-200 dark:border-slate-800 bg-emerald-50/40 dark:bg-emerald-950/20 p-5 space-y-3">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                Agregado em grupo por nível escolar (Pedidos enviados pelos usuários)
              </h4>
              <span className="font-mono text-xs font-semibold tabular-nums text-slate-600 dark:text-slate-300">
                {aggregatedOrdersByUser.length}{' '}
                {aggregatedOrdersByUser.length === 1 ? 'pedido único' : 'pedidos únicos'} ·{' '}
                {formatNumber(ordersGrandTotals.people)}{' '}
                {ordersGrandTotals.people === 1 ? 'pessoa' : 'pessoas'}
              </span>
            </div>
            <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <table className="w-full min-w-[680px] border-collapse text-left text-xs sm:text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/80 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    <th className="py-3 pl-4 pr-3">Nível Escolar</th>
                    <th className="py-3 px-3 text-right">Pedidos</th>
                    <th className="py-3 px-3 text-right">Pessoas</th>
                    <th className="py-3 px-3 text-right">Total Unidades</th>
                    <th className="py-3 px-3 text-right">Média / Pessoa</th>
                    <th className="py-3 pl-3 pr-4 text-right">Valor Agregado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {aggregatedOrdersByLevel.map((lvl) => (
                    <tr key={lvl.groupKey} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                      <td className="py-3 pl-4 pr-3 font-semibold text-slate-900 dark:text-slate-100">
                        {lvl.levelName}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {lvl.ordersCount}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {formatNumber(lvl.peopleCount)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {formatNumber(lvl.unitsCount)} un
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        {formatBRL(lvl.averagePerPerson)}
                      </td>
                      <td className="py-3 pl-3 pr-4 text-right font-mono font-bold tabular-nums text-blue-700 dark:text-blue-400">
                        {formatBRL(lvl.totalFinalPrice)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-800/80 font-semibold">
                    <td className="py-3 pl-4 pr-3 text-slate-900 dark:text-slate-100">
                      Total Geral Recebido
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {aggregatedOrdersByUser.length}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {formatNumber(ordersGrandTotals.people)}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {formatNumber(ordersGrandTotals.units)} un
                    </td>
                    <td className="py-3 px-3 text-right text-slate-500 dark:text-slate-400 font-normal">
                      —
                    </td>
                    <td className="py-3 pl-3 pr-4 text-right font-mono text-base font-bold tabular-nums text-blue-700 dark:text-blue-400">
                      {formatBRL(ordersGrandTotals.final)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
