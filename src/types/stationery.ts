export type CategoryId =
  | 'cadernos'
  | 'escrita'
  | 'artes'
  | 'geometria'
  | 'organizacao';

export type GradeLevelKey =
  | 'infantil'
  | 'fund1'
  | 'fund2'
  | 'medio'
  | 'personalizado';

export interface StationeryItem {
  id: string;
  name: string;
  category: CategoryId;
  unitLabel: string;
  quantityPerChild: number;
  brand: string;
  unitPrice: number;
  custom?: boolean;
  pinned?: boolean;
  notes?: string;
}

export interface GradeList {
  id: string;
  levelKey: GradeLevelKey;
  levelLabel: string;
  peopleCount: number;
  items: StationeryItem[];
  dismissedAdminIds?: string[];
}

export interface DiscountTier {
  id: string;
  label: string;
  minPeople: number;
  discountPercent: number;
}

export interface DiscountConfig {
  mode: 'tiers' | 'manual';
  manualPercent: number;
  tiers: DiscountTier[];
}

export type UserRole = 'admin_pleno' | 'admin_secundario' | 'usuario';

export interface UserAccount {
  uid: string;
  displayName: string;
  email: string;
  role: UserRole;
  active: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type OrderStatus = 'pendente' | 'confirmado' | 'pago' | 'entregue';

export interface OrderLevelItem {
  name: string;
  brand: string;
  unitLabel: string;
  quantityPerChild: number;
  totalQuantity: number;
  unitPrice: number;
}

export interface OrderLevelEntry {
  levelKey: GradeLevelKey;
  levelLabel: string;
  peopleCount: number;
  itemsCount: number;
  unitsCount: number;
  unitListPrice: number;
  discountPercent: number;
  finalTotalPrice: number;
  items: OrderLevelItem[];
}

export interface SpreadsheetOrder {
  id: string;
  ownerId: string;
  ownerName: string;
  ownerEmail: string;
  levelKey: GradeLevelKey;
  levelLabel: string;
  peopleCount: number;
  itemsCount: number;
  unitsCount: number;
  unitListPrice: number;
  discountPercent: number;
  finalTotalPrice: number;
  status: OrderStatus;
  notes: string;
  itemsSummary: string;
  levels?: OrderLevelEntry[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface UserInvite {
  id: string;
  email: string;
  displayName: string;
  role: 'admin_secundario' | 'usuario';
  createdBy: string;
  createdAt?: unknown;
}


