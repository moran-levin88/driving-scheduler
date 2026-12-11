// How much has been paid on a test (Charge). A test can be paid in parts,
// like a lesson, and one invoice can pay lessons and tests together, so each
// test's share of an invoice is its own ChargePayment row. Older rows predate
// that: before ChargePayment, an invoice paid exactly one test, linked by
// Charge.invoiceId (first payment) or Invoice.chargeId — its whole amount
// counts toward that test. Both are merged here (an invoice that has
// ChargePayment rows is never counted the old way). Anything deciding "is this
// test paid / what's still owed" must go through these helpers.

import { formatIsraelDate } from './israelTime'

const INVOICE_FIELDS = { id: true, amount: true, invoiceNumber: true, invoiceUrl: true, createdAt: true } as const

// Spread into a Charge `select`/`include`
export const CHARGE_INVOICES = {
  invoice: { select: INVOICE_FIELDS },
  paymentInvoices: { select: INVOICE_FIELDS },
  chargePayments: { select: { id: true, amount: true, createdAt: true, invoice: { select: INVOICE_FIELDS } } },
} as const

export type ChargeInvoice = { id: string; amount: number; invoiceNumber: string | null; invoiceUrl: string | null; createdAt: Date }
type WithInvoices = {
  amount: number
  invoice: ChargeInvoice | null
  paymentInvoices: ChargeInvoice[]
  chargePayments: { id: string; amount: number; createdAt: Date; invoice: ChargeInvoice }[]
}

export type ChargePaymentEntry = { invoice: ChargeInvoice; amount: number; createdAt: Date }

// Every payment on the test, oldest first: how much, and on which invoice
export function chargePaymentList(c: WithInvoices): ChargePaymentEntry[] {
  const list: ChargePaymentEntry[] = c.chargePayments.map(p => ({ invoice: p.invoice, amount: p.amount, createdAt: p.createdAt }))
  const covered = new Set(list.map(p => p.invoice.id))
  const legacy = new Map<string, ChargeInvoice>()
  if (c.invoice) legacy.set(c.invoice.id, c.invoice)
  for (const inv of c.paymentInvoices) legacy.set(inv.id, inv)
  for (const inv of legacy.values()) {
    if (!covered.has(inv.id)) list.push({ invoice: inv, amount: inv.amount, createdAt: inv.createdAt })
  }
  return list.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
}

// The invoices that paid (part of) this test, oldest first
export function chargeInvoices(c: WithInvoices): ChargeInvoice[] {
  const seen = new Map<string, ChargeInvoice>()
  for (const p of chargePaymentList(c)) seen.set(p.invoice.id, p.invoice)
  return [...seen.values()]
}

export function chargePaid(c: WithInvoices): number {
  return chargePaymentList(c).reduce((sum, p) => sum + p.amount, 0)
}

// Still owed on the test (never negative)
export function chargeRemaining(c: WithInvoices): number {
  return Math.max(0, c.amount - chargePaid(c))
}

// Paid beyond the test's price — counts as the student's prepaid credit
export function chargeSurplus(c: WithInvoices): number {
  return Math.max(0, chargePaid(c) - c.amount)
}

const CHARGE_LABELS: Record<string, string> = { PRACTICAL_TEST: 'מבחן מעשי', INTERNAL_TEST: 'טסט פנימי' }

// The invoice line for a test, e.g. "מבחן מעשי — 26/11/2026"
export function chargeLineDescription(c: { type: string; startTime: Date }): string {
  return `${CHARGE_LABELS[c.type] ?? c.type} — ${formatIsraelDate(c.startTime)}`
}
