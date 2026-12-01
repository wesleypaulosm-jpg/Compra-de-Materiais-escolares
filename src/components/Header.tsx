import { useState } from 'react';
import { Check, Copy } from 'lucide-react';

export type ActiveTab =
  | 'lists'
  | 'consolidated'
  | 'report'
  | 'quote'
  | 'database'
  | 'discounts';

interface HeaderProps {
  activeTab: ActiveTab;
  onTabChange: (tab: ActiveTab) => void;
  onCopySummary: () => void;
  copied: boolean;
  isAdmin: boolean;
}

export function Header({
  activeTab,
  onTabChange,
  onCopySummary,
  copied,
  isAdmin,
}: HeaderProps) {
  const [logoError, setLogoError] = useState(false);

  const navItems: { id: ActiveTab; label: string }[] = isAdmin
    ? [
        { id: 'lists', label: 'Montar Listas' },
        { id: 'consolidated', label: 'Pedido Consolidado' },
        { id: 'report', label: 'Relatório' },
        { id: 'quote', label: 'Orçamento' },
        { id: 'database', label: 'Planilha / Banco' },
        { id: 'discounts', label: 'Descontos' },
      ]
    : [
        { id: 'lists', label: 'Montar Listas' },
        { id: 'database', label: 'Meus Pedidos' },
      ];

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm">
      <div className="mx-auto max-w-7xl px-4 py-2.5 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-center justify-between gap-3 lg:flex-nowrap lg:gap-6">
          {/* Zone 1: Brand Logo + Wordmark */}
          <button
            type="button"
            onClick={() => onTabChange('lists')}
            className="inline-flex items-center gap-2.5 font-display text-lg lg:text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded-lg"
          >
            <span className="inline-flex h-9 w-9 sm:h-10 sm:w-10 items-center justify-center overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700 bg-[#f6f6f3] p-0.5 shrink-0">
              {!logoError ? (
                <img
                  src="/src/assets/images/logo_pilha_escolar_1796143718394.jpg"
                  alt="Logo Lista Coletiva"
                  referrerPolicy="no-referrer"
                  onError={() => setLogoError(true)}
                  className="h-full w-full object-contain"
                />
              ) : (
                <svg
                  viewBox="0 0 64 64"
                  className="h-7 w-7 text-blue-700"
                  fill="none"
                  aria-hidden="true"
                >
                  <rect x="10" y="40" width="44" height="10" rx="2" fill="currentColor" />
                  <rect x="14" y="28" width="36" height="10" rx="2" fill="#D97706" />
                  <rect x="18" y="16" width="28" height="10" rx="2" fill="#0F172A" />
                </svg>
              )}
            </span>
            <span>Lista Coletiva</span>
          </button>

          {/* Zone 3 (mobile top-right, desktop right): Single Primary Action */}
          <div className="shrink-0 lg:order-3">
            <button
              type="button"
              onClick={onCopySummary}
              className="inline-flex items-center gap-1.5 sm:gap-2 rounded-lg bg-blue-700 px-3 sm:px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-800 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Resumo Copiado</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Copiar Pedido</span>
                </>
              )}
            </button>
          </div>

          {/* Zone 2: Clean single-line navigation links (full row on mobile, center on desktop) */}
          <nav
            className="order-3 w-full lg:order-2 lg:w-auto flex items-center gap-4 lg:gap-5 overflow-x-auto pt-1 lg:pt-0 border-t border-slate-100 dark:border-slate-800 lg:border-t-0"
            aria-label="Navegação principal"
          >
            {navItems.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onTabChange(item.id)}
                  className={`relative py-2 lg:py-1.5 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded ${
                    isActive
                      ? 'text-blue-700 dark:text-blue-400'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {item.label}
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 bottom-0 lg:-bottom-[13px] h-0.5 bg-blue-700 dark:bg-blue-400"
                    />
                  )}
                </button>
              );
            })}
          </nav>
        </div>
      </div>
    </header>
  );
}
