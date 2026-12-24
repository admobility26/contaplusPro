export type AccountType =
  "checking" | "savings" | "credit" | "mortgage" | "loan" | "cash" | "paypal";
export type TxType = "income" | "expense" | "transfer";

export interface Account {
  id: string;
  name: string;
  type: AccountType;
  institution?: string;
  openingBalance: number;
  creditLimit?: number;
  interestRate?: number;
  monthlyPayment?: number;
  outstandingBalance?: number;
  reconciledBalance?: number;
  reconciledDate?: string;
  linkedAccountId?: string;
  billingDay?: number;
  active: boolean;
  createdAt: string;
}

export interface Category {
  id: string;
  name: string;
  type: TxType;
  parent?: string;
  /** Nivel superior de la clasificación (p. ej. Necesidades básicas). */
  family?: string;
  /** Grupo dentro de la familia (p. ej. Alimentación). */
  category?: string;
  keywords: string[];
  essential: boolean;
  excludedFromAdvice?: boolean;
}

export interface Transaction {
  id: string;
  date: string;
  description: string;
  amount: number;
  type: TxType;
  categoryId: string;
  accountId: string;
  notes?: string;
  source: "manual" | "pdf" | "csv" | "backup" | "receipt";
  sourceFile?: string;
  importedDescription?: string;
  merchant?: string;
  cardAccountId?: string;
  statementMonth?: string;
  installmentEnabled?: boolean;
  installmentNumber?: number;
  installmentCount?: number;
  installmentPrincipal?: number;
  installmentInterest?: number;
  fundingAccountId?: string;
  transferAccountId?: string;
  transferPairId?: string;
  reviewed: boolean;
  /** Category explicitly confirmed or corrected by the user. */
  categoryConfirmed?: boolean;
  excluded: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ImportCandidate {
  id: string;
  date: string;
  description: string;
  amount: number;
  type: TxType;
  categoryId: string;
  accountId: string;
  confidence: number;
  duplicate: boolean;
  selected: boolean;
  categoryConfirmed?: boolean;
  learned?: boolean;
  originalDescription?: string;
}

export interface AppSettings {
  monthlySavingsTarget: number;
  emergencyMonthsTarget: number;
  warningDebtRatio: number;
  household?: HouseholdBudget;
  reconciliationHistory?: ReconciliationRecord[];
  transactionHistory?: TransactionEditRecord[];
  /** Optional, encrypted assistant preferences and recent dialogue. */
  assistant?: { provider: "rules" | "ollama" | "lmstudio"; model: string; history?: { input:string; reply:string }[]; } ;
}

export interface BackupData {
  version: 1;
  exportedAt: string;
  accounts: Account[];
  categories: Category[];
  transactions: Transaction[];
  settings: AppSettings;
}

/** Planning only: these amounts never change bank balances until a real movement is registered. */
export interface PlannedPayment {
  id: string;
  description: string;
  categoryId: string;
  accountId: string;
  amount: number;
  firstDate: string;
  intervalMonths: number;
  count: number | null;
  finalAmount?: number;
}

export interface HouseholdBudget {
  income?: number;
  quickAccountId?:string;
  confirmedComplete?: boolean;
  /** Editable base budget, excluding separately planned payments. */
  categories?: Record<string, number>;
  planned?: PlannedPayment[];
}

export interface ReconciliationChange {
  before?: Transaction;
  after?: Transaction;
}
export interface ReconciliationRecord {
  id: string;
  time: string;
  accountId: string;
  from: string;
  to: string;
  closing: number;
  changes: ReconciliationChange[];
  checkpointBefore?: { balance?: number; date?: string };
  checkpointAfter?: { balance: number; date: string };
}

/** Encrypted undo journal. Only records actually changed are retained. */
export interface TransactionEditRecord {
  id: string;
  time: string;
  label: string;
  changes: ReconciliationChange[];
}
