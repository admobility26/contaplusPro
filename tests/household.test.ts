import { describe, expect, test } from "bun:test";
import { defaultCategories, defaultSettings } from "../src/lib/defaults";
import {
  balanceAt,
  detectRecurring,
  parseEntry,
  paymentOccurs,
  projectBudget,
  reconcileStatement,
} from "../src/lib/household";
import type { Account, ImportCandidate, PlannedPayment, Transaction } from "../src/types";

const accounts: Account[] = [
  {
    id: "a",
    name: "Cuenta principal",
    type: "checking",
    openingBalance: 1000,
    active: true,
    createdAt: "2026-01-01",
  },
  {
    id: "b",
    name: "Cuenta familiar",
    type: "checking",
    openingBalance: 0,
    active: true,
    createdAt: "2026-01-01",
  },
  {
    id: "c",
    name: "VISA",
    type: "credit",
    openingBalance: 0,
    active: true,
    createdAt: "2026-01-01",
  },
];
const t = (
  id: string,
  date: string,
  description: string,
  amount: number,
  categoryId = "exp-food",
  accountId = "a",
  type: Transaction["type"] = amount > 0 ? "income" : "expense",
): Transaction => ({
  id,
  date,
  description,
  amount,
  categoryId,
  accountId,
  type,
  source: "manual",
  reviewed: true,
  excluded: false,
  createdAt: date,
  updatedAt: date,
});
const r = (id: string, date: string, description: string, amount: number): ImportCandidate => ({
  id,
  date,
  description,
  amount,
  accountId: "a",
  categoryId: "exp-food",
  type: "expense",
  confidence: 0.9,
  duplicate: false,
  selected: true,
});
describe("Asistente local", () => {
  test("gasto y cuenta nombrada, clasificación española", () => {
    const d = parseEntry(
      "He gastado 85,40 € en Mercadona con la Cuenta familiar",
      accounts,
      defaultCategories,
      [],
      "2026-12-23",
    );
    expect(d.amount).toBe(85.4);
    expect(d.type).toBe("expense");
    expect(d.accountId).toBe("b");
    expect(d.categoryId).toBe("exp-food");
    expect(d.description).toBe("Mercadona");
  });
  test("nómina con millares, fecha de ayer; pregunta cuenta si falta", () => {
    const d = parseEntry(
      "Ayer he cobrado 1.500 € de nómina",
      accounts,
      defaultCategories,
      [],
      "2026-12-23",
    );
    expect(d.amount).toBe(1500);
    expect(d.type).toBe("income");
    expect(d.categoryId).toBe("inc-salary");
    expect(d.date).toBe("2026-12-22");
    expect(d.accountId).toBe("");
  });
  test("no inventa importe si se proporcionan dos cantidades sin distinguir", () => {
    expect(parseEntry("He gastado 20 € y 30 €", accounts, defaultCategories, []).amount).toBe(null);
  });
  test("transferencia y pago futuro", () => {
    const d = parseEntry(
      "He transferido 300 € de Cuenta principal a Cuenta familiar",
      accounts,
      defaultCategories,
      [],
    );
    expect(d.type).toBe("transfer");
    expect(d.accountId).toBe("a");
    expect(d.transferAccountId).toBe("b");
    const plan = parseEntry(
      "He comprado una lavadora de 600 € en 6 cuotas",
      accounts,
      defaultCategories,
      [],
    );
    expect(plan.plan).toBe(true);
    expect(plan.installmentCount).toBe(6);
    expect(plan.amount).toBe(600);
  });
  test("no marca una fecha inválida como hoy", () => {
    expect(parseEntry("Gastado 20 euros el 31/02/2026", accounts, defaultCategories, []).date).toBe(
      "",
    );
  });
  test("aprende la categoría corregida", () => {
    const d = parseEntry("He gastado 20 € en Comercio X", accounts, defaultCategories, [
      t("1", "2026-11-05", "Comercio X", -10, "exp-gifts"),
    ]);
    expect(d.categoryId).toBe("exp-gifts");
  });
});
describe("Presupuesto y recurrencia", () => {
  test("no confunde pagos semanales con recibo mensual", () => {
    const rows = [
      t("1", "2026-09-01", "Netflix", -10, "exp-subscriptions"),
      t("2", "2026-10-01", "Netflix", -10, "exp-subscriptions"),
      t("3", "2026-11-01", "Netflix", -20, "exp-subscriptions"),
      t("4", "2026-10-01", "Mercadona", -30),
      t("5", "2026-10-08", "Mercadona", -20),
      t("6", "2026-11-07", "Mercadona", -30),
    ];
    const rr = detectRecurring(rows, "2026-12-01");
    expect(rr.length).toBe(1);
    expect(rr[0]?.description).toBe("Netflix");
    expect(rr[0]?.difference).toBe(10);
    expect(rr[0]?.nextMonth).toBe("2026-12");
  });
  test("pagos trimestrales, últimas cuotas y base sin duplicar", () => {
    const plan: PlannedPayment = {
      id: "p",
      description: "Seguro",
      categoryId: "exp-insurance",
      accountId: "a",
      amount: 100,
      firstDate: "2026-12-05",
      intervalMonths: 3,
      count: 2,
      finalAmount: 100.01,
    };
    expect(paymentOccurs(plan, "2027-03")).toBe(true);
    expect(paymentOccurs(plan, "2027-06")).toBe(false);
    const rs = [
      t("1", "2026-09-03", "Seguro", -100, "exp-insurance"),
      t("2", "2026-10-03", "Otro seguro", -40, "exp-insurance"),
      t("3", "2026-12-05", "Seguro", -100, "exp-insurance"),
    ];
    const p = projectBudget(
      rs,
      defaultCategories,
      {
        ...defaultSettings,
        household: { planned: [plan], income: 1500, categories: { "exp-insurance": 40 } },
      },
      "2026-12",
      "2026-12-23",
    );
    expect(p.forecast[0]?.expense).toBe(140);
    expect(p.forecast[0]?.planned).toBe(100);
    expect(p.forecast[3]?.planned).toBe(100.01);
    expect(p.forecast[6]?.planned).toBe(0);
  });
  test("un gasto no relacionado no absorbe el recibo pendiente; transferencias no son ingresos", () => {
    const plan: PlannedPayment = {
      id: "p",
      description: "Seguro",
      categoryId: "exp-insurance",
      accountId: "a",
      amount: 100,
      firstDate: "2026-12-05",
      intervalMonths: 1,
      count: 1,
    };
    const p = projectBudget(
      [
        t("1", "2026-12-02", "Otro seguro", -80, "exp-insurance"),
        t("2", "2026-12-03", "Transferencia", 500, "transfer", "a", "transfer"),
      ],
      defaultCategories,
      {
        ...defaultSettings,
        household: { income: 1000, categories: { "exp-insurance": 50 }, planned: [plan] },
      },
      "2026-12",
      "2026-12-23",
    );
    expect(p.forecast[0]?.expense).toBe(180);
    expect(p.actualIncome).toBe(0);
    expect(p.forecastMargin).toBe(820);
  });
  test("sin histórico no presenta margen como fiable", () =>
    expect(projectBudget([], defaultCategories, defaultSettings, "2026-12").meaningful).toBe(
      false,
    ));
});
test("ingreso manual aislado no convierte un presupuesto incompleto en fiable", () => {
  expect(
    projectBudget(
      [],
      defaultCategories,
      { ...defaultSettings, household: { income: 1500 } },
      "2026-12",
    ).meaningful,
  ).toBe(false);
  expect(
    projectBudget(
      [],
      defaultCategories,
      { ...defaultSettings, household: { income: 1500, confirmedComplete: true } },
      "2026-12",
    ).meaningful,
  ).toBe(true);
});
describe("Conciliación", () => {
  test("distingue duplicado contable, faltante y diferencias en céntimos", () => {
    const rows = [r("1", "2026-12-01", "Mercadona", -20), r("2", "2026-12-05", "Otro", -40)];
    const ledger = [t("a", "2026-12-01", "Mercadona", -20), t("b", "2026-12-01", "Mercadona", -20)];
    const a = reconcileStatement("a", "2026-12-01", "2026-12-31", 1000, 940, rows, ledger);
    expect(a.matches.map((m) => m.kind)).toEqual(["exact", "missing"]);
    expect(a.unmatched.length).toBe(1);
    expect(a.expected).toBe(960);
    expect(a.difference).toBe(-20);
    expect(a.statementDifference).toBe(0);
  });
  test("cada fila tiene un movimiento distinto; repeticiones de extracto no se silencian", () => {
    const rr = [r("1", "2026-12-01", "Mercadona", -20), r("2", "2026-12-01", "Mercadona", -20)];
    const result = reconcileStatement("a", "2026-12-01", "2026-12-31", 100, 60, rr, [
      t("a", "2026-12-01", "Mercadona", -20),
    ]);
    expect(result.matches.map((m) => m.kind)).toEqual(["exact", "missing"]);
  });
  test("coincidencias múltiples nunca se aplican como seguras", () => {
    const rr = [r("1", "2026-12-02", "Compra", -20)];
    const result = reconcileStatement("a", "2026-12-01", "2026-12-31", 100, 80, rr, [
      t("a", "2026-12-01", "Compra", -20),
      t("b", "2026-12-03", "Compra", -20),
    ]);
    expect(result.matches[0]?.kind).toBe("ambiguous");
    expect(result.unmatched.length).toBe(2);
  });
  test("saldo reconciliado toma únicamente cargos posteriores al cierre", () => {
    expect(
      balanceAt(
        { ...accounts[0]!, reconciledDate: "2026-12-01", reconciledBalance: 100 },
        [t("1", "2026-12-01", "X", -30), t("2", "2026-12-02", "X", -20)],
        "2026-12-03",
      ),
    ).toBe(80);
  });
});
