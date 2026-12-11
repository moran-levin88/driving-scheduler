// How much has been paid on a test (Charge). A test can be paid in parts,
// like a lesson: every invoice paying it carries Invoice.chargeId. Rows from
// before that only have Charge.invoiceId (the single invoice of the time), so
// both are merged here, de-duplicated by invoice id. Anything deciding "is
// this test paid / what's still owed" must go through these helpers — a test
// used to count as fully paid the moment any invoice was attached, so a ₪200
// payment on a ₪230 test silently dropped the ₪30 from the student's debt.

const INVOICE_FIELDS = { id: true, amount: true, invoiceNumber: true, invoiceUrl: true, createdAt: true } as const

// Spread into a Charge `select`/`include`
export const CHARGE_INVOICES = {
  invoice: { select: INVOICE_FIELDS },
  paymentInvoices: { select: INVOICE_FIELDS },
} as const

export type ChargeInvoice = { id: string; amount: number; invoiceNumber: string | null; invoiceUrl: string | null; createdAt: Date }
type WithInvoices = { amount: number; invoice: ChargeInvoice | null; paymentInvoices: ChargeInvoice[] }

export function chargeInvoices(c: WithInvoices): ChargeInvoice[] {
  const byId = new Map<string, ChargeInvoice>()
  if (c.invoice) byId.set(c.invoice.id, c.invoice)
  for (const inv of c.paymentInvoices) byId.set(inv.id, inv)
  return [...byId.values()].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
}

export function chargePaid(c: WithInvoices): number {
  return chargeInvoices(c).reduce((sum, inv) => sum + inv.amount, 0)
}

// Still owed on the test (never negative)
export function chargeRemaining(c: WithInvoices): number {
  return Math.max(0, c.amount - chargePaid(c))
}

// Paid beyond the test's price — counts as the student's prepaid credit
export function chargeSurplus(c: WithInvoices): number {
  return Math.max(0, chargePaid(c) - c.amount)
}
