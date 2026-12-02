import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  CheckSquare,
  Minus,
  Plus,
  Search,
  Send,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  MASTER_CATALOG,
  SUGGESTED_BRANDS,
} from '../data/catalog';
import { formatFirestoreActionError, SendOrderResult } from '../lib/orderSync';
import {
  CategoryId,
  GradeList,
  SpreadsheetOrder,
  StationeryItem,
} from '../types/stationery';
import { formatBRL, formatNumber } from '../utils/calculations';
import { extractOrderLevelEntries } from '../utils/orderAggregation';

interface PriceInputProps {
  value: number;
  onChange: (val: number) => void;
  ariaLabel: string;
}

function PriceInput({ value, onChange, ariaLabel }: PriceInputProps) {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(() => value.toFixed(2).replace('.', ','));

  useEffect(() => {
    if (!focused) {
      setDraft(value.toFixed(2).replace('.', ','));
    }
  }, [value, focused]);

  const handleChange = (raw: string) => {
    const cleaned = raw.replace(/[^0-9.,]/g, '');
    setDraft(cleaned);
    const normalized = cleaned.replace(',', '.');
    const parsed = parseFloat(normalized);
    if (!Number.isNaN(parsed) && parsed >= 0) {
      onChange(parsed);
    } else if (cleaned === '') {
      onChange(0);
    }
  };

  const handleBlur = () => {
    setFocused(false);
    const normalized = draft.replace(',', '.');
    const parsed = parseFloat(normalized);
    const safe = Number.isNaN(parsed) || parsed < 0 ? 0 : parsed;
    onChange(safe);
    setDraft(safe.toFixed(2).replace('.', ','));
  };

  return (
    <div className="relative flex items-center">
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
        value={draft}
        onFocus={(e) => {
          setFocused(true);
          e.target.select();
        }}
        onBlur={handleBlur}
        onChange={(e) => handleChange(e.target.value)}
        className="w-28 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 py-1.5 pl-8 pr-2.5 text-right font-mono text-sm tabular-nums text-slate-900 dark:text-slate-100 transition-colors focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
      />
    </div>
  );
}

interface StationeryTableProps {
  list: GradeList;
  allLists?: GradeList[];
  orders?: SpreadsheetOrder[];
  discountPercent: number;
  onUpdateItem: (
    listId: string,
    itemId: string,
    patch: Partial<StationeryItem>
  ) => void;
  onAddCustomItem: (
    listId: string,
    item: Omit<StationeryItem, 'id' | 'custom'>
  ) => void;
  onAddMultipleItems?: (
    listId: string,
    items: Omit<StationeryItem, 'id' | 'custom'>[]
  ) => void;
  onDeleteItem: (listId: string, itemId: string) => void;
  onLoadLevelSuggestions: (listId: string) => void;
  onClearList: (listId: string) => void;
  onSendOrderToSpreadsheet?: () => Promise<SendOrderResult>;
  onSendAllOrdersToSpreadsheet?: () => Promise<SendOrderResult>;
  onOpenSpreadsheet?: () => void;
}

const UNIT_OPTIONS = ['un', 'cx', 'pct', 'bloco', 'kit', 'rl', 'resma', 'fr'];

export function StationeryTable({
  list,
  allLists,
  orders = [],
  discountPercent,
  onUpdateItem,
  onAddCustomItem,
  onAddMultipleItems,
  onDeleteItem,
  onLoadLevelSuggestions,
  onClearList,
  onSendOrderToSpreadsheet,
  onSendAllOrdersToSpreadsheet,
  onOpenSpreadsheet,
}: StationeryTableProps) {
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<CategoryId | 'all'>('all');

  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState<CategoryId>('cadernos');
  const [newUnit, setNewUnit] = useState('un');
  const [newBrand, setNewBrand] = useState('');
  const [newQtyText, setNewQtyText] = useState('1');
  const [newPrice, setNewPrice] = useState('');
  const [showNameDropdown, setShowNameDropdown] = useState(false);
  const [showCatalogPicker, setShowCatalogPicker] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogCategory, setCatalogCategory] = useState<CategoryId | 'all'>('all');
  const [selectedCatalogIds, setSelectedCatalogIds] = useState<string[]>([]);
  const [sendingOrder, setSendingOrder] = useState(false);
  const [actionStatus, setActionStatus] = useState<{
    ok: boolean;
    message: string;
    fromSend?: boolean;
  } | null>(null);

  const nameInputRef = useRef<HTMLInputElement | null>(null);

  const parsedNewQty = Math.max(1, Math.min(999, parseInt(newQtyText, 10) || 1));

  const showActionStatus = (ok: boolean, message: string, fromSend = false) => {
    setActionStatus({ ok, message, fromSend });
  };

  const nameSuggestions = useMemo(() => {
    const q = newName.trim().toLowerCase();
    if (!q) return MASTER_CATALOG.slice(0, 8);
    return MASTER_CATALOG.filter((c) =>
      c.name.toLowerCase().includes(q)
    ).slice(0, 10);
  }, [newName]);

  const applyCatalogSuggestion = (match: (typeof MASTER_CATALOG)[number]) => {
    setNewName(match.name);
    setNewCategory(match.category);
    setNewUnit(match.unitLabel);
    setNewBrand(match.defaultBrand);
    setNewPrice(match.defaultPrice.toFixed(2).replace('.', ','));
    setShowNameDropdown(false);
  };

  const handleNameChange = (val: string) => {
    setNewName(val);
    setShowNameDropdown(true);
    const match = MASTER_CATALOG.find(
      (c) => c.name.toLowerCase() === val.trim().toLowerCase()
    );
    if (match) {
      setNewCategory(match.category);
      setNewUnit(match.unitLabel);
      if (!newBrand.trim()) {
        setNewBrand(match.defaultBrand);
      }
      if (!newPrice.trim()) {
        setNewPrice(match.defaultPrice.toFixed(2).replace('.', ','));
      }
    }
  };

  const handleAddItemSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      showActionStatus(false, 'Digite o nome do item de papelaria para acrescentar.');
      nameInputRef.current?.focus();
      return;
    }
    const parsedPrice = parseFloat(newPrice.replace(',', '.'));
    onAddCustomItem(list.id, {
      name: trimmed,
      category: newCategory,
      unitLabel: newUnit.trim() || 'un',
      brand: newBrand.trim(),
      quantityPerChild: parsedNewQty,
      unitPrice: Number.isNaN(parsedPrice) || parsedPrice < 0 ? 0 : parsedPrice,
    });
    setSearch('');
    setSelectedCategory('all');
    setNewName('');
    setNewBrand('');
    setNewUnit('un');
    setNewQtyText('1');
    setNewPrice('');
    setShowNameDropdown(false);
    showActionStatus(true, `"${trimmed}" acrescentado na lista ${list.levelLabel}.`);
    nameInputRef.current?.focus();
  };

  const existingNamesSet = useMemo(
    () => new Set(list.items.map((i) => i.name.trim().toLowerCase())),
    [list.items]
  );

  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    return MASTER_CATALOG.filter((item) => {
      if (catalogCategory !== 'all' && item.category !== catalogCategory) {
        return false;
      }
      if (q) {
        return (
          item.name.toLowerCase().includes(q) ||
          item.defaultBrand.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [catalogSearch, catalogCategory]);

  const handleAddSingleFromCatalog = (item: (typeof MASTER_CATALOG)[number]) => {
    onAddCustomItem(list.id, {
      name: item.name,
      category: item.category,
      unitLabel: item.unitLabel,
      brand: item.defaultBrand,
      quantityPerChild: Math.max(1, item.presets[list.levelKey] || 1),
      unitPrice: item.defaultPrice,
    });
    showActionStatus(true, `"${item.name}" acrescentado na lista ${list.levelLabel}.`);
  };

  const handleAddSelectedCatalogItems = () => {
    const chosen = MASTER_CATALOG.filter((c) => selectedCatalogIds.includes(c.id));
    if (chosen.length === 0) return;
    const payloads = chosen.map((item) => ({
      name: item.name,
      category: item.category,
      unitLabel: item.unitLabel,
      brand: item.defaultBrand,
      quantityPerChild: Math.max(1, item.presets[list.levelKey] || 1),
      unitPrice: item.defaultPrice,
    }));
    if (onAddMultipleItems) {
      onAddMultipleItems(list.id, payloads);
    } else {
      payloads.forEach((p) => onAddCustomItem(list.id, p));
    }
    setSelectedCatalogIds([]);
    showActionStatus(
      true,
      `${payloads.length} ${
        payloads.length === 1 ? 'material acrescentado' : 'materiais acrescentados'
      } na lista ${list.levelLabel}.`
    );
  };

  const handleAddAllMissingCatalogItems = () => {
    const missing = MASTER_CATALOG.filter(
      (c) => !existingNamesSet.has(c.name.trim().toLowerCase())
    );
    if (missing.length === 0) {
      showActionStatus(true, `Todos os itens do catálogo já estão na lista ${list.levelLabel}.`);
      return;
    }
    const payloads = missing.map((item) => ({
      name: item.name,
      category: item.category,
      unitLabel: item.unitLabel,
      brand: item.defaultBrand,
      quantityPerChild: Math.max(1, item.presets[list.levelKey] || 1),
      unitPrice: item.defaultPrice,
    }));
    if (onAddMultipleItems) {
      onAddMultipleItems(list.id, payloads);
    } else {
      payloads.forEach((p) => onAddCustomItem(list.id, p));
    }
    setSelectedCatalogIds([]);
    showActionStatus(
      true,
      `${payloads.length} materiais do catálogo adicionados na lista ${list.levelLabel}.`
    );
  };

  const handleSendOrderClick = async () => {
    if (!onSendOrderToSpreadsheet || sendingOrder) return;
    setSendingOrder(true);
    try {
      const result = await onSendOrderToSpreadsheet();
      showActionStatus(result.ok, result.message, result.ok);
    } catch (err) {
      showActionStatus(false, formatFirestoreActionError(err), false);
    } finally {
      setSendingOrder(false);
    }
  };

  const handleSendAllOrdersClick = async () => {
    if (!onSendAllOrdersToSpreadsheet || sendingOrder) return;
    setSendingOrder(true);
    try {
      const result = await onSendAllOrdersToSpreadsheet();
      showActionStatus(result.ok, result.message, result.ok);
    } catch (err) {
      showActionStatus(false, formatFirestoreActionError(err), false);
    } finally {
      setSendingOrder(false);
    }
  };

  const filledLists = useMemo(
    () =>
      (allLists ?? [list]).filter((l) =>
        l.items.some((item) => item.quantityPerChild > 0)
      ),
    [allLists, list]
  );

  const isCurrentListSent = useMemo(
    () =>
      orders.some((o) => {
        const normalizedTarget = list.levelLabel.trim().toLowerCase();
        if (
          o.levelKey === list.levelKey &&
          o.levelLabel.trim().toLowerCase() === normalizedTarget
        ) {
          return true;
        }
        return extractOrderLevelEntries(o).some(
          (lvl) =>
            lvl.levelKey === list.levelKey &&
            lvl.levelLabel.trim().toLowerCase() === normalizedTarget
        );
      }),
    [orders, list.levelKey, list.levelLabel]
  );

  const currentListHasItems = list.items.some((i) => i.quantityPerChild > 0);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return list.items
      .filter((item) => {
        if (selectedCategory !== 'all' && item.category !== selectedCategory) {
          return false;
        }
        if (q) {
          const matchName = item.name.toLowerCase().includes(q);
          const matchBrand = item.brand.toLowerCase().includes(q);
          if (!matchName && !matchBrand) return false;
        }
        return true;
      })
      .sort((a, b) =>
        a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base', numeric: true })
      );
  }, [list.items, selectedCategory, search]);

  const discountMultiplier = 1 - discountPercent / 100;

  return (
    <section aria-label="Adicionar e editar materiais da lista" className="space-y-4">
      <datalist id="item-suggestions">
        {MASTER_CATALOG.map((item) => (
          <option key={item.id} value={item.name} />
        ))}
      </datalist>

      <datalist id="brand-suggestions">
        {SUGGESTED_BRANDS.map((brand) => (
          <option key={brand} value={brand} />
        ))}
      </datalist>

      {/* Always-visible Add Item Bar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                Acrescentar item na lista ({list.levelLabel})
              </h2>
              {currentListHasItems && (
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 rounded ${
                    isCurrentListSent
                      ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300'
                      : 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                  }`}
                >
                  {isCurrentListSent ? 'Enviada ao administrador' : 'Ainda não enviada'}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Digite o nome do material, informe a marca, quantidade por criança e preço unitário para adicionar à lista abaixo.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {onSendOrderToSpreadsheet && (
              <button
                type="button"
                disabled={sendingOrder}
                onClick={handleSendOrderClick}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{sendingOrder ? 'Enviando...' : 'Enviar Lista Atual'}</span>
              </button>
            )}
            {onSendAllOrdersToSpreadsheet && filledLists.length > 1 && (
              <button
                type="button"
                disabled={sendingOrder}
                onClick={handleSendAllOrdersClick}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {sendingOrder
                    ? 'Enviando...'
                    : `Enviar Todas (${filledLists.length} níveis)`}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowCatalogPicker((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                showCatalogPicker
                  ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5 text-blue-700 dark:text-blue-400" aria-hidden="true" />
              <span>Catálogo completo ({MASTER_CATALOG.length})</span>
            </button>
            <button
              type="button"
              onClick={() => onLoadLevelSuggestions(list.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5 text-blue-700 dark:text-blue-400" aria-hidden="true" />
              <span>Sugestões do nível</span>
            </button>
            {list.items.length > 0 && (
              <button
                type="button"
                onClick={() => onClearList(list.id)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 transition-colors hover:border-red-200 dark:hover:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-600 dark:hover:text-red-400 whitespace-nowrap"
              >
                Limpar lista
              </button>
            )}
          </div>
        </div>

        {actionStatus && (
          <div
            role={actionStatus.ok ? 'status' : 'alert'}
            className={`flex flex-col gap-2 rounded-lg border px-3.5 py-2.5 text-xs font-medium sm:flex-row sm:items-center sm:justify-between ${
              actionStatus.ok
                ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                : 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
            }`}
          >
            <span>{actionStatus.message}</span>
            <div className="flex items-center gap-3 shrink-0">
              {actionStatus.fromSend && onOpenSpreadsheet && (
                <button
                  type="button"
                  onClick={onOpenSpreadsheet}
                  className="font-semibold underline hover:no-underline"
                >
                  Abrir Planilha
                </button>
              )}
              <button
                type="button"
                onClick={() => setActionStatus(null)}
                aria-label="Fechar mensagem"
                className="opacity-75 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        <form
          noValidate
          onSubmit={handleAddItemSubmit}
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12 lg:items-end"
        >
          <div className="relative lg:col-span-4">
            <label
              htmlFor="add-item-name"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Item de papelaria
            </label>
            <input
              ref={nameInputRef}
              id="add-item-name"
              type="text"
              autoComplete="off"
              list="item-suggestions"
              value={newName}
              onFocus={() => setShowNameDropdown(true)}
              onBlur={() => {
                window.setTimeout(() => setShowNameDropdown(false), 160);
              }}
              onChange={(e) => handleNameChange(e.target.value)}
              placeholder="Ex: Caderno 10 Matérias, Lápis Preto..."
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
            {showNameDropdown && newName.trim().length > 0 && nameSuggestions.length > 0 && (
              <div className="absolute left-0 right-0 top-full z-20 mt-1 max-h-56 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg divide-y divide-slate-100 dark:divide-slate-800">
                {nameSuggestions.map((match) => (
                  <button
                    key={match.id}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyCatalogSuggestion(match);
                    }}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-blue-50 dark:hover:bg-blue-950/50"
                  >
                    <span className="font-medium text-slate-900 dark:text-slate-100 truncate">
                      {match.name}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                      {match.defaultBrand} · {formatBRL(match.defaultPrice)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-2">
            <label
              htmlFor="add-item-brand"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Marca do produto
            </label>
            <input
              id="add-item-brand"
              type="text"
              list="brand-suggestions"
              value={newBrand}
              onChange={(e) => setNewBrand(e.target.value)}
              placeholder="Ex: Faber-Castell"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
          </div>

          <div className="lg:col-span-2 grid grid-cols-3 gap-2">
            <div className="col-span-2">
              <label
                htmlFor="add-item-category"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Categoria
              </label>
              <select
                id="add-item-category"
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value as CategoryId)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-2.5 text-xs sm:text-sm text-slate-900 dark:text-slate-100 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              >
                {CATEGORY_ORDER.map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="add-item-unit"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Unid.
              </label>
              <select
                id="add-item-unit"
                value={UNIT_OPTIONS.includes(newUnit) ? newUnit : 'un'}
                onChange={(e) => setNewUnit(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-1.5 py-2.5 text-xs sm:text-sm text-slate-900 dark:text-slate-100 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              >
                {UNIT_OPTIONS.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="lg:col-span-2">
            <label
              htmlFor="add-item-qty"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Qtd. por criança
            </label>
            <div className="flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-0.5">
              <button
                type="button"
                onClick={() => setNewQtyText(String(Math.max(1, parsedNewQty - 1)))}
                aria-label="Diminuir quantidade do novo item"
                className="inline-flex h-9 w-9 items-center justify-center rounded-md bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 shadow-2xs hover:bg-slate-100 dark:hover:bg-slate-700"
              >
                <Minus className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <input
                id="add-item-qty"
                type="number"
                min={1}
                max={999}
                value={newQtyText}
                onChange={(e) => setNewQtyText(e.target.value)}
                onBlur={() => setNewQtyText(String(parsedNewQty))}
                className="w-full bg-transparent text-center font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setNewQtyText(String(Math.min(999, parsedNewQty + 1)))}
                aria-label="Aumentar quantidade do novo item"
                className="inline-flex h-9 w-9 items-center justify-center rounded-md bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 shadow-2xs hover:bg-slate-100 dark:hover:bg-slate-700"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="lg:col-span-2 flex items-end gap-2">
            <div className="flex-1">
              <label
                htmlFor="add-item-price"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Preço unit. (R$)
              </label>
              <input
                id="add-item-price"
                type="text"
                inputMode="decimal"
                value={newPrice}
                onChange={(e) => setNewPrice(e.target.value.replace(/[^0-9.,]/g, ''))}
                placeholder="0,00"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2.5 text-right font-mono text-sm tabular-nums text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              />
            </div>

            <button
              type="submit"
              className="inline-flex h-[42px] items-center gap-1.5 rounded-lg bg-blue-700 px-4 text-xs font-semibold text-white transition-colors hover:bg-blue-800 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Acrescentar</span>
            </button>
          </div>
        </form>

        {/* Expandable Full Catalog Picker so users can select and add all materials quickly */}
        {showCatalogPicker && (
          <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-slate-50/80 dark:bg-slate-950/60 p-4 space-y-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100">
                  Catálogo Completo de Materiais ({MASTER_CATALOG.length} itens)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Marque vários itens e clique em Adicionar selecionados, ou clique no + de cada material para colocar na lista {list.levelLabel}.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {selectedCatalogIds.length > 0 && (
                  <button
                    type="button"
                    onClick={handleAddSelectedCatalogItems}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 whitespace-nowrap"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Adicionar selecionados ({selectedCatalogIds.length})</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleAddAllMissingCatalogItems}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-1.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Adicionar todos faltantes</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowCatalogPicker(false)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Fechar
                </button>
              </div>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={catalogSearch}
                  onChange={(e) => setCatalogSearch(e.target.value)}
                  placeholder="Buscar material no catálogo completo..."
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 py-1.5 pl-8 pr-3 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-600 focus:outline-none"
                />
              </div>
              <select
                value={catalogCategory}
                onChange={(e) =>
                  setCatalogCategory(e.target.value as CategoryId | 'all')
                }
                aria-label="Filtrar catálogo por categoria"
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 focus:border-blue-600 focus:outline-none"
              >
                <option value="all">Todas as categorias ({MASTER_CATALOG.length})</option>
                {CATEGORY_ORDER.map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>
            </div>

            <div className="max-h-72 overflow-y-auto grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 pr-1">
              {filteredCatalog.map((item) => {
                const alreadyInList = existingNamesSet.has(item.name.trim().toLowerCase());
                const checked = selectedCatalogIds.includes(item.id);
                return (
                  <div
                    key={item.id}
                    className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs transition-colors ${
                      alreadyInList
                        ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20'
                        : checked
                        ? 'border-blue-400 bg-blue-50/60 dark:bg-blue-950/40'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedCatalogIds((prev) =>
                          prev.includes(item.id)
                            ? prev.filter((id) => id !== item.id)
                            : [...prev, item.id]
                        )
                      }
                      className="flex min-w-0 flex-1 items-start gap-2 text-left"
                    >
                      <span className="mt-0.5 text-blue-700 dark:text-blue-400 shrink-0">
                        {checked ? (
                          <CheckSquare className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <Square className="h-4 w-4 text-slate-400" aria-hidden="true" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900 dark:text-slate-100 leading-snug">
                          {item.name}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {item.defaultBrand} · {formatBRL(item.defaultPrice)} / {item.unitLabel}
                          {alreadyInList ? ' · Na lista' : ''}
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAddSingleFromCatalog(item)}
                      title={`Acrescentar ${item.name}`}
                      aria-label={`Acrescentar ${item.name}`}
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-blue-700 text-white hover:bg-blue-800"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Added Items Table (only shown when items exist, or clean empty prompt) */}
      {list.items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-6 py-12 text-center">
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
            Nenhum item adicionado ainda na lista {list.levelLabel}.
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Digite o nome do material no campo acima e clique em <strong>Acrescentar</strong> para montar a lista sob medida, ou carregue sugestões prontas para o nível.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          {/* Search & Filter inside added list */}
          <div className="flex flex-col gap-3 border-b border-slate-200 dark:border-slate-800 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1 max-w-sm">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filtrar itens adicionados..."
                aria-label="Filtrar itens adicionados"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 py-1.5 pl-9 pr-8 text-xs sm:text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-600 focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Limpar busca"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1 overflow-x-auto">
              <button
                type="button"
                onClick={() => setSelectedCategory('all')}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  selectedCategory === 'all'
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700'
                }`}
              >
                Todos ({list.items.length})
              </button>
              {CATEGORY_ORDER.map((catId) => {
                const count = list.items.filter((i) => i.category === catId).length;
                if (count === 0) return null;
                const isSelected = selectedCategory === catId;
                return (
                  <button
                    key={catId}
                    type="button"
                    onClick={() => setSelectedCategory(catId)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      isSelected
                        ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700'
                    }`}
                  >
                    {CATEGORY_LABELS[catId]} ({count})
                  </button>
                );
              })}
            </div>
          </div>

          {filteredItems.length === 0 ? (
            <div className="px-6 py-10 text-center">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                Nenhum item adicionado corresponde ao filtro atual.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setSelectedCategory('all');
                }}
                className="mt-3 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Limpar filtros
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[940px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/80 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    <th className="py-3 pl-5 pr-3">Item Adicionado</th>
                    <th className="py-3 px-3 w-44">Marca do Produto</th>
                    <th className="py-3 px-3 text-center w-40">Qtd. por Criança</th>
                    <th className="py-3 px-3 text-right w-28">Qtd. Grupo</th>
                    <th className="py-3 px-3 text-right w-36">Preço Unitário</th>
                    <th className="py-3 px-3 text-right w-32">Unit. c/ Desc.</th>
                    <th className="py-3 px-3 text-right w-36">Subtotal Final</th>
                    <th className="py-3 pl-2 pr-4 text-center w-12"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                  {filteredItems.map((item) => {
                    const isActive = item.quantityPerChild > 0;
                    const totalQty = item.quantityPerChild * list.peopleCount;
                    const discountedUnitPrice = item.unitPrice * discountMultiplier;
                    const subtotalPerChild = item.quantityPerChild * discountedUnitPrice;
                    const subtotalGroup = totalQty * discountedUnitPrice;

                    return (
                      <tr
                        key={item.id}
                        className={`transition-colors hover:bg-slate-50/80 dark:hover:bg-slate-800/50 ${
                          !isActive ? 'opacity-60 hover:opacity-100' : ''
                        }`}
                      >
                        <td className="py-3 pl-5 pr-3 align-middle">
                          <div className="font-medium text-slate-900 dark:text-slate-100 leading-snug">
                            {item.name}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                            <span>{CATEGORY_LABELS[item.category]}</span>
                            <span aria-hidden="true">·</span>
                            <span>Unidade: {item.unitLabel}</span>
                          </div>
                        </td>

                        <td className="py-3 px-3 align-middle">
                          <input
                            type="text"
                            list="brand-suggestions"
                            value={item.brand}
                            onChange={(e) =>
                              onUpdateItem(list.id, item.id, { brand: e.target.value })
                            }
                            placeholder="Digitar marca..."
                            aria-label={`Marca para ${item.name}`}
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200 placeholder:text-slate-400 dark:placeholder:text-slate-500 transition-colors focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                          />
                        </td>

                        <td className="py-3 px-3 align-middle">
                          <div className="mx-auto flex w-fit items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-0.5">
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateItem(list.id, item.id, {
                                  quantityPerChild: Math.max(0, item.quantityPerChild - 1),
                                })
                              }
                              aria-label={`Diminuir quantidade de ${item.name}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 shadow-2xs transition-colors hover:bg-slate-100 dark:hover:bg-slate-700 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                            >
                              <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <input
                              type="number"
                              min={0}
                              max={999}
                              value={item.quantityPerChild}
                              onChange={(e) => {
                                const parsed = parseInt(e.target.value, 10);
                                onUpdateItem(list.id, item.id, {
                                  quantityPerChild: Number.isNaN(parsed)
                                    ? 0
                                    : Math.max(0, Math.min(999, parsed)),
                                });
                              }}
                              aria-label={`Quantidade por criança de ${item.name}`}
                              className="w-11 bg-transparent text-center font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateItem(list.id, item.id, {
                                  quantityPerChild: Math.min(999, item.quantityPerChild + 1),
                                })
                              }
                              aria-label={`Aumentar quantidade de ${item.name}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 shadow-2xs transition-colors hover:bg-slate-100 dark:hover:bg-slate-700 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                            >
                              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </td>

                        <td className="py-3 px-3 text-right align-middle">
                          <div className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                            {formatNumber(totalQty)} {item.unitLabel}
                          </div>
                          {isActive && (
                            <div className="font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
                              {item.quantityPerChild} × {list.peopleCount}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3 align-middle">
                          <div className="flex justify-end">
                            <PriceInput
                              value={item.unitPrice}
                              onChange={(val) =>
                                onUpdateItem(list.id, item.id, { unitPrice: val })
                              }
                              ariaLabel={`Preço unitário de ${item.name}`}
                            />
                          </div>
                        </td>

                        <td className="py-3 px-3 text-right align-middle">
                          <div
                            className={`font-mono text-sm font-medium tabular-nums ${
                              discountPercent > 0 && isActive
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            {formatBRL(discountedUnitPrice)}
                          </div>
                          {discountPercent > 0 && item.unitPrice > 0 && (
                            <div className="font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
                              -{discountPercent}%
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3 text-right align-middle">
                          <div
                            className={`font-mono text-sm font-semibold tabular-nums ${
                              isActive
                                ? 'text-slate-900 dark:text-slate-100'
                                : 'text-slate-400 dark:text-slate-500'
                            }`}
                          >
                            {formatBRL(subtotalGroup)}
                          </div>
                          {isActive && (
                            <div className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                              {formatBRL(subtotalPerChild)} / criança
                            </div>
                          )}
                        </td>

                        <td className="py-3 pl-2 pr-4 text-center align-middle">
                          <button
                            type="button"
                            onClick={() => onDeleteItem(list.id, item.id)}
                            title="Remover item da lista"
                            aria-label={`Remover ${item.name}`}
                            className="rounded p-1.5 text-slate-400 hover:bg-red-50 dark:hover:bg-red-950/50 hover:text-red-600 dark:hover:text-red-400"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Bottom Order Submission Bar */}
      {(onSendOrderToSpreadsheet || onSendAllOrdersToSpreadsheet) &&
        filledLists.length > 0 && (
          <div className="space-y-3 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-0.5">
                <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Pronto para enviar ao administrador?
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {filledLists.length === 1
                    ? `1 turma preenchida (${filledLists[0].levelLabel}). Clique ao lado para enviar seu pedido.`
                    : `${filledLists.length} turmas preenchidas (${filledLists
                        .map((l) => l.levelLabel)
                        .join(', ')}). Você pode enviar apenas a turma atual ou todas juntas.`}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {onSendOrderToSpreadsheet && currentListHasItems && (
                  <button
                    type="button"
                    disabled={sendingOrder}
                    onClick={handleSendOrderClick}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {sendingOrder
                        ? 'Enviando...'
                        : `Enviar ${list.levelLabel}`}
                    </span>
                  </button>
                )}
                {onSendAllOrdersToSpreadsheet && filledLists.length > 1 && (
                  <button
                    type="button"
                    disabled={sendingOrder}
                    onClick={handleSendAllOrdersClick}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap"
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {sendingOrder
                        ? 'Enviando...'
                        : `Enviar Todas (${filledLists.length} níveis)`}
                    </span>
                  </button>
                )}
              </div>
            </div>
            {actionStatus && (
              <div
                role={actionStatus.ok ? 'status' : 'alert'}
                className={`flex flex-col gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium sm:flex-row sm:items-center sm:justify-between ${
                  actionStatus.ok
                    ? 'border-emerald-300 dark:border-emerald-800 bg-white/90 dark:bg-slate-900 text-emerald-800 dark:text-emerald-300'
                    : 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
                }`}
              >
                <span>{actionStatus.message}</span>
                {actionStatus.fromSend && onOpenSpreadsheet && (
                  <button
                    type="button"
                    onClick={onOpenSpreadsheet}
                    className="font-semibold underline hover:no-underline self-start sm:self-auto shrink-0"
                  >
                    Abrir Planilha
                  </button>
                )}
              </div>
            )}
          </div>
        )}
    </section>
  );
}
