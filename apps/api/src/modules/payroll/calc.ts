import type { PayKind, PayrollRules, PayslipLine } from '@sms/shared';

/**
 * Pure payroll arithmetic, all in kobo integers, no database. One function per slip so the test
 * suite can pin hand-worked examples against it exactly.
 *
 * Order of operations for a month:
 *   1. scale every component for unpaid leave days;
 *   2. pension and other pre-tax schemes on their flagged bases;
 *   3. annualise, subtract rent relief, run the PAYE bands, divide by 12;
 *   4. net = gross - pension - schemes - PAYE + adjustments (negative = deduction).
 */

export interface SlipInput {
  components: { kind: PayKind; name: string; amountKobo: number; pensionable: boolean; taxable: boolean }[];
  annualRentKobo: number;
  unpaidLeaveDays: number;
  adjustments: { name: string; amountKobo: number }[];
  /** Whether the employer is big enough for mandatory pension (rules.pension.minStaff). */
  pensionApplies: boolean;
}

export interface SlipResult {
  grossKobo: number;
  payeKobo: number;
  pensionEmployeeKobo: number;
  pensionEmployerKobo: number;
  otherDeductionsKobo: number;
  netKobo: number;
  annualTaxableKobo: number;
  earnings: PayslipLine[];
  deductions: PayslipLine[];
}

/** Annual PAYE in kobo from annual taxable income in kobo, over marginal bands. */
export function annualPaye(rules: PayrollRules, annualTaxableKobo: number): number {
  let paye = 0;
  let lower = 0;
  for (const band of rules.payeBands) {
    const upper = band.upToNaira === null ? Infinity : band.upToNaira * 100;
    if (annualTaxableKobo <= lower) break;
    const slice = Math.min(annualTaxableKobo, upper) - lower;
    paye += slice * band.rate;
    lower = upper;
  }
  return Math.round(paye);
}

export function computeSlip(rules: PayrollRules, input: SlipInput): SlipResult {
  const scale = Math.max(0, rules.workingDaysPerMonth - input.unpaidLeaveDays) / rules.workingDaysPerMonth;
  const components = input.components.map((c) => ({ ...c, amountKobo: Math.round(c.amountKobo * scale) }));
  const earnings: PayslipLine[] = components.map((c) => ({ label: c.name, amountKobo: c.amountKobo }));
  const gross = components.reduce((sum, c) => sum + c.amountKobo, 0);
  const deductions: PayslipLine[] = [];

  const baseOf = (kinds: PayKind[]) => components.filter((c) => kinds.includes(c.kind)).reduce((sum, c) => sum + c.amountKobo, 0);

  const pensionOn = rules.pension.enabled && input.pensionApplies;
  const pensionBase = pensionOn ? components.filter((c) => c.pensionable).reduce((s, c) => s + c.amountKobo, 0) : 0;
  const pensionEmployee = Math.round(pensionBase * rules.pension.employeeRate);
  const pensionEmployer = Math.round(pensionBase * rules.pension.employerRate);
  if (pensionEmployee > 0) deductions.push({ label: `Pension (${rules.pension.employeeRate * 100}%)`, amountKobo: pensionEmployee });

  let pretax = pensionEmployee;
  let schemesTotal = 0;
  for (const scheme of rules.schemes) {
    if (!scheme.enabled) continue;
    const amount = Math.round(baseOf(scheme.base) * scheme.employeeRate);
    if (amount === 0) continue;
    schemesTotal += amount;
    if (scheme.pretax) pretax += amount;
    deductions.push({ label: scheme.name, amountKobo: amount });
  }

  const taxableMonthly = components.filter((c) => c.taxable).reduce((s, c) => s + c.amountKobo, 0);
  const rentRelief = Math.min(Math.round(input.annualRentKobo * rules.rentRelief.rate), rules.rentRelief.capNaira * 100);
  const annualTaxable = Math.max(0, (taxableMonthly - pretax) * 12 - rentRelief);
  const paye = Math.round(annualPaye(rules, annualTaxable) / 12);
  if (paye > 0) deductions.push({ label: 'PAYE', amountKobo: paye });

  // One-off adjustments are post-tax by design: a loan repayment does not reduce PAYE,
  // and a correction from last month was already taxed when it was earned.
  let addedKobo = 0;
  let deductedKobo = 0;
  for (const adj of input.adjustments) {
    if (adj.amountKobo < 0) {
      deductedKobo += -adj.amountKobo;
      deductions.push({ label: adj.name, amountKobo: -adj.amountKobo });
    } else {
      addedKobo += adj.amountKobo;
      earnings.push({ label: adj.name, amountKobo: adj.amountKobo });
    }
  }

  const grossKobo = gross + addedKobo;
  const otherDeductions = schemesTotal + deductedKobo;
  const net = grossKobo - pensionEmployee - schemesTotal - paye - deductedKobo;
  return {
    grossKobo,
    payeKobo: paye,
    pensionEmployeeKobo: pensionEmployee,
    pensionEmployerKobo: pensionEmployer,
    otherDeductionsKobo: otherDeductions,
    netKobo: net,
    annualTaxableKobo: annualTaxable,
    earnings,
    deductions,
  };
}
