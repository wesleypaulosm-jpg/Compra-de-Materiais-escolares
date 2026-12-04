import { Check, Copy, Download, Printer } from 'lucide-react';
import { GradeList, SpreadsheetOrder } from '../types/stationery';
import {
  buildConsolidatedItems,
  buildCSVExport,
  calculateListSummary,
  formatBRL,
  formatNumber,
} from '../utils/calculations';
import {
  aggregateAllOrderItems,
  aggregateOrdersByUser,
  buildAdminMasterPurchaseData,
  buildPurchaseOrderCSV,
} from '../utils/orderAggregation';

interface ConsolidatedOrderViewProps {
  lists: GradeList[];
  orders?: SpreadsheetOrder[];
  discountPercent: number;
  onCopySummary: () => void;
  copied: boolean;
  onBackToLists: () => void;
}

export function ConsolidatedOrderView({
  lists,
  orders = [],
  discountPercent,
  onCopySummary,
  copied,
  onBackToLists,
}: ConsolidatedOrderViewProps) {
  const summaries = lists.map((l) => calculateListSummary(l, discountPercent));
  const consolidatedRows = buildConsolidatedItems(lists, discountPercent);

  const aggregatedOrdersByUser = aggregateOrdersByUser(orders);
  const aggregatedOrderItems = aggregateAllOrderItems(orders);
  const totalOrderCount = aggregatedOrdersByUser.length;
  const totalOrderPeople = aggregatedOrdersByUser.reduce(
    (acc, u) => acc + u.totalPeople,
    0
  );

  const totalPeople = summaries.reduce((acc, s) => acc + s.peopleCount, 0);
  const totalUnits = summaries.reduce((acc, s) => acc + s.totalPhysicalUnits, 0);
  const totalBase = summaries.reduce((acc, s) => acc + s.groupBaseTotal, 0);
  const totalFinal = summaries.reduce((acc, s) => acc + s.groupFinalTotal, 0);
  const totalSavings = totalBase - totalFinal;

  const masterData = buildAdminMasterPurchaseData(lists, orders, discountPercent);
  const usingFedOrders = orders.length > 0;
  const activeMasterLevels = masterData.levels.filter(
    (l) => l.usersCount > 0 || l.unitsCount > 0
  );

  const handleDownloadCSV = () => {
    const csv = usingFedOrders
      ? buildPurchaseOrderCSV(masterData)
      : buildCSVExport(lists, discountPercent);
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pedido-coletivo-papelaria.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Pedido Consolidado para Compra
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {usingFedOrders ? (
              <>
                Alimentado por {masterData.totalUsers}{' '}
                {masterData.totalUsers === 1 ? 'usuário' : 'usuários'} ({masterData.totalPeople}{' '}
                {masterData.totalPeople === 1 ? 'pessoa' : 'pessoas'} ·{' '}
                {formatNumber(masterData.totalUnits)} unidades) com{' '}
                <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                  {discountPercent}% de desconto
                </span>
                .
              </>
            ) : (
              <>
                Agrupamento automático de {totalPeople}{' '}
                {totalPeople === 1 ? 'pessoa' : 'pessoas'} em {lists.length}{' '}
                {lists.length === 1 ? 'nível escolar' : 'níveis escolares'} com{' '}
                <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                  {discountPercent}% de desconto
                </span>
                .
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 no-print">
          <button
            type="button"
            onClick={onCopySummary}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-800 whitespace-nowrap shrink-0"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Texto Copiado</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Copiar para WhatsApp</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDownloadCSV}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Baixar CSV</span>
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 whitespace-nowrap shrink-0"
          >
            <Printer className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Emitir / Imprimir Pedido</span>
          </button>
        </div>
      </div>

      {/* Real-time Aggregated Orders from All Users by Grade Level (Admin Only) */}
      {orders.length > 0 && (
        <div className="space-y-6">
          <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="flex flex-col gap-1 border-b border-emerald-100 dark:border-emerald-900/50 bg-emerald-50/70 dark:bg-emerald-950/30 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                  Pedidos Recebidos dos Usuários — Agregado por Nível Escolar
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Soma automática em tempo real de todos os pedidos enviados pelos participantes via navegador ou celular.
                </p>
              </div>
              <span className="font-mono text-xs font-semibold tabular-nums text-emerald-700 dark:text-emerald-400 shrink-0">
                {totalOrderCount} {totalOrderCount === 1 ? 'pedido' : 'pedidos'} · {totalOrderPeople}{' '}
                {totalOrderPeople === 1 ? 'pessoa' : 'pessoas'}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/80 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    <th className="py-3 pl-5 pr-3">Nível Escolar</th>
                    <th className="py-3 px-3 text-right">Pedidos</th>
                    <th className="py-3 px-3 text-right">Pessoas</th>
                    <th className="py-3 px-3 text-right">Total Unidades</th>
                    <th className="py-3 px-3 text-right">Média / Pessoa</th>
                    <th className="py-3 pl-3 pr-5 text-right">Total Agregado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                  {activeMasterLevels.map((lvl) => (
                    <tr key={lvl.groupKey} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                      <td className="py-3.5 pl-5 pr-3 font-semibold text-slate-900 dark:text-slate-100">
                        {lvl.levelLabel}
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {lvl.usersCount}
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {formatNumber(lvl.peopleCount)}
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {formatNumber(lvl.unitsCount)} un
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        {lvl.totalFinalPrice > 0 && lvl.peopleCount > 0
                          ? formatBRL(lvl.totalFinalPrice / lvl.peopleCount)
                          : '—'}
                      </td>
                      <td className="py-3.5 pl-3 pr-5 text-right font-mono font-bold tabular-nums text-blue-700 dark:text-blue-400">
                        {lvl.totalFinalPrice > 0 ? formatBRL(lvl.totalFinalPrice) : 'A definir'}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-800/80 text-sm font-semibold">
                    <td className="py-3.5 pl-5 pr-3 text-slate-900 dark:text-slate-100">
                      Total Geral dos Pedidos Recebidos
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {masterData.totalUsers}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {formatNumber(masterData.totalPeople)}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {formatNumber(masterData.totalUnits)} un
                    </td>
                    <td className="py-3.5 px-3 text-right text-slate-500 dark:text-slate-400 font-normal">
                      —
                    </td>
                    <td className="py-3.5 pl-3 pr-5 text-right font-mono text-base font-bold tabular-nums text-blue-700 dark:text-blue-400">
                      {masterData.totalFinalPrice > 0 ? formatBRL(masterData.totalFinalPrice) : 'A definir'}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>

          {aggregatedOrderItems.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-5 py-4">
                <div>
                  <h3 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                    Itens Somados de Todos os Pedidos Recebidos
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Quantidades totais consolidadas em todos os níveis escolares enviados pelos usuários.
                  </p>
                </div>
                <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                  {aggregatedOrderItems.length} itens
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[600px] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/80 text-xs font-semibold text-slate-600 dark:text-slate-300">
                      <th className="py-3 pl-5 pr-3">Material & Níveis</th>
                      <th className="py-3 px-3">Marca</th>
                      <th className="py-3 pl-3 pr-5 text-right">Qtd. Total Somada</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                    {aggregatedOrderItems.map((row) => (
                      <tr key={row.key} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                        <td className="py-3 pl-5 pr-3">
                          <div className="font-medium text-slate-900 dark:text-slate-100">
                            {row.name}
                          </div>
                          <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                            {row.levelsBreakdown
                              .map((l) => `${l.levelName}: ${formatNumber(l.quantity)} ${row.unitLabel}`)
                              .join(' · ')}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-700 dark:text-slate-300">
                          {row.brand}
                        </td>
                        <td className="py-3 pl-3 pr-5 text-right font-mono font-semibold tabular-nums text-blue-700 dark:text-blue-400">
                          {formatNumber(row.totalQuantity)} {row.unitLabel}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Breakdown by Grade Level */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="border-b border-slate-200 dark:border-slate-800 px-5 py-4">
          <h3 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
            Valores por Nível Escolar
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/80 text-xs font-semibold text-slate-600 dark:text-slate-300">
                <th className="py-3 pl-5 pr-3">Nível / Turma</th>
                <th className="py-3 px-3 text-right">Pessoas</th>
                <th className="py-3 px-3 text-right">Itens / Criança</th>
                <th className="py-3 px-3 text-right">Total Unidades</th>
                <th className="py-3 px-3 text-right">Valor Unit. da Lista</th>
                <th className="py-3 pl-3 pr-5 text-right">Valor Final do Nível</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              {summaries.map((s) => (
                <tr key={s.listId} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                  <td className="py-3.5 pl-5 pr-3 font-medium text-slate-900 dark:text-slate-100">
                    {s.levelLabel}
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {s.peopleCount}
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    {s.unitsPerChild} un ({s.activeItemsCount} tipos)
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {formatNumber(s.totalPhysicalUnits)}
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    <div>{formatBRL(s.perChildFinalTotal)}</div>
                    {discountPercent > 0 && (
                      <div className="text-[11px] text-slate-400 dark:text-slate-500 line-through">
                        {formatBRL(s.perChildBaseTotal)}
                      </div>
                    )}
                  </td>
                  <td className="py-3.5 pl-3 pr-5 text-right font-mono font-semibold tabular-nums text-blue-700 dark:text-blue-400">
                    {formatBRL(s.groupFinalTotal)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-800/80 text-sm font-semibold">
                <td className="py-3.5 pl-5 pr-3 text-slate-900 dark:text-slate-100">
                  Total Geral Agrupado
                </td>
                <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {totalPeople}
                </td>
                <td className="py-3.5 px-3 text-right text-slate-500 dark:text-slate-400 font-normal">
                  —
                </td>
                <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {formatNumber(totalUnits)}
                </td>
                <td className="py-3.5 px-3 text-right font-mono text-xs tabular-nums text-emerald-700 dark:text-emerald-400">
                  {totalSavings > 0 ? `Economia: ${formatBRL(totalSavings)}` : 'Sem desconto'}
                </td>
                <td className="py-3.5 pl-3 pr-5 text-right font-mono text-base font-bold tabular-nums text-blue-700 dark:text-blue-400">
                  {formatBRL(totalFinal)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      {/* Consolidated Wholesale Shopping List */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-5 py-4">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
              Lista Unificada de Compra para Fornecedor
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {usingFedOrders
                ? 'Consolidado final alimentado diretamente pelos pedidos enviados pelos usuários em todos os níveis.'
                : 'Itens iguais de mesma marca e preço somados automaticamente entre todos os níveis.'}
            </p>
          </div>
          <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
            {usingFedOrders
              ? `${masterData.consolidatedItems.length} linhas`
              : `${consolidatedRows.length} linhas`}
          </span>
        </div>

        {(usingFedOrders
          ? masterData.consolidatedItems.length === 0
          : consolidatedRows.length === 0) ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
              Nenhum item com quantidade maior que zero nas listas atuais.
            </p>
            <button
              type="button"
              onClick={onBackToLists}
              className="mt-4 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
            >
              Voltar e selecionar quantidades
            </button>
          </div>
        ) : usingFedOrders ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] border-collapse text-left">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/80 text-xs font-semibold text-slate-600 dark:text-slate-300">
                  <th className="py-3 pl-5 pr-3">Produto & Níveis</th>
                  <th className="py-3 px-3">Marca</th>
                  <th className="py-3 px-3 text-right">Qtd. Total</th>
                  <th className="py-3 px-3 text-right">Unit. Base</th>
                  <th className="py-3 px-3 text-right">Unit. c/ Desc.</th>
                  <th className="py-3 pl-3 pr-5 text-right">Total Final</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {masterData.consolidatedItems.map((row) => (
                  <tr key={row.key} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                    <td className="py-3 pl-5 pr-3">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {row.name}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        {row.levelsBreakdown
                          .map(
                            (lvl) =>
                              `${lvl.levelLabel}: ${formatNumber(lvl.quantity)} ${row.unitLabel}`
                          )
                          .join(' · ')}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-xs font-medium text-slate-700 dark:text-slate-300">
                      {row.brand}
                    </td>
                    <td className="py-3 px-3 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                      {formatNumber(row.totalQuantity)} {row.unitLabel}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {row.unitPriceBase > 0 ? formatBRL(row.unitPriceBase) : '—'}
                    </td>
                    <td className="py-3 px-3 text-right font-mono font-medium tabular-nums text-emerald-700 dark:text-emerald-400">
                      {row.unitPriceFinal > 0 ? formatBRL(row.unitPriceFinal) : '—'}
                    </td>
                    <td className="py-3 pl-3 pr-5 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                      {row.totalFinalPrice > 0 ? formatBRL(row.totalFinalPrice) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-slate-200 dark:border-slate-700 bg-slate-50/90 dark:bg-slate-800/80 text-sm font-semibold">
                  <td className="py-3.5 pl-5 pr-3 text-slate-900 dark:text-slate-100" colSpan={2}>
                    Total Final do Pedido de Compras
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {formatNumber(masterData.totalUnits)} un
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {formatBRL(masterData.totalBasePrice)}
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono text-xs tabular-nums text-emerald-700 dark:text-emerald-400">
                    {masterData.totalSavings > 0
                      ? `-${formatBRL(masterData.totalSavings)}`
                      : '—'}
                  </td>
                  <td className="py-3.5 pl-3 pr-5 text-right font-mono text-base font-bold tabular-nums text-blue-700 dark:text-blue-400">
                    {formatBRL(masterData.totalFinalPrice)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] border-collapse text-left">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/80 text-xs font-semibold text-slate-600 dark:text-slate-300">
                  <th className="py-3 pl-5 pr-3">Produto & Níveis</th>
                  <th className="py-3 px-3">Marca</th>
                  <th className="py-3 px-3 text-right">Qtd. Total</th>
                  <th className="py-3 px-3 text-right">Unit. Base</th>
                  <th className="py-3 px-3 text-right">Unit. c/ Desc.</th>
                  <th className="py-3 pl-3 pr-5 text-right">Total Final</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {consolidatedRows.map((row) => (
                  <tr key={row.key} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                    <td className="py-3 pl-5 pr-3">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {row.name}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        {row.levels
                          .map((lvl) => `${lvl.levelLabel}: ${lvl.subtotalQty} ${row.unitLabel}`)
                          .join(' · ')}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-xs font-medium text-slate-700 dark:text-slate-300">
                      {row.brand}
                    </td>
                    <td className="py-3 px-3 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                      {formatNumber(row.totalQuantity)} {row.unitLabel}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {formatBRL(row.unitPriceBase)}
                    </td>
                    <td className="py-3 px-3 text-right font-mono font-medium tabular-nums text-emerald-700 dark:text-emerald-400">
                      {formatBRL(row.unitPriceFinal)}
                    </td>
                    <td className="py-3 pl-3 pr-5 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                      {formatBRL(row.totalFinalPrice)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
