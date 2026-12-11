export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { createInvoice, type PaymentMethodForInvoice } from '@/lib/morning'
import { sendInvoiceToStudent } from '@/lib/email'
import { notifyInvoiceFailed } from '@/lib/invoiceAlert'
import { CHARGE_INVOICES, chargeRemaining } from '@/lib/chargePayments'

const CHARGE_METHODS: PaymentMethodForInvoice[] = ['CASH', 'BIT', 'PAYBOX', 'BANK_TRANSFER']

// A one-off charge not tied to any lesson — e.g. providing the car for the
// practical/internal test. Issues its own invoice, same as a deposit, but
// doesn't touch the student's balance (isDeposit stays false).
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session || (session.user as any).role !== 'INSTRUCTOR') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { id } = await params
  const { description, amount, method, reference, paidAt, chargeId, reducesPreviousPlatformDebt } = await req.json()

  const desc = String(description ?? '').trim()
  if (!desc) {
    return NextResponse.json({ error: 'יש להזין תיאור לחיוב' }, { status: 400 })
  }
  if (!CHARGE_METHODS.includes(method)) {
    return NextResponse.json({ error: 'אמצעי תשלום לא תקין' }, { status: 400 })
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json({ error: 'סכום לא תקין' }, { status: 400 })
  }

  const student = await prisma.user.findUnique({ where: { id, role: 'STUDENT' } })
  if (!student) return NextResponse.json({ error: 'תלמיד לא נמצא' }, { status: 404 })

  // A test (Charge) can be paid in parts, like a lesson: paying less leaves
  // the rest owed (and the test stays in the payment list); paying more than
  // what's still owed turns the surplus into the student's prepaid credit
  // (derived in lib/balance.ts) and is its own "יתרה" line on the same invoice.
  let excess = 0
  let firstPaymentOfCharge = false
  if (chargeId) {
    const charge = await prisma.charge.findUnique({ where: { id: chargeId }, include: CHARGE_INVOICES })
    if (!charge || charge.studentId !== id) return NextResponse.json({ error: 'אירוע לא נמצא' }, { status: 404 })
    const remaining = chargeRemaining(charge)
    if (remaining <= 0) return NextResponse.json({ error: 'האירוע כבר שולם במלואו' }, { status: 409 })
    excess = Math.max(0, amount - remaining)
    firstPaymentOfCharge = !charge.invoiceId
  }

  const paidAtDate = paidAt ? new Date(paidAt) : new Date()

  const invoice = await prisma.invoice.create({
    data: { studentId: id, amount, method, reference: reference || null, paidAt: paidAtDate, description: desc, chargeId: chargeId || null },
  })

  // Charge.invoiceId keeps pointing at the first payment (older code and rows
  // rely on it); every payment, first included, is linked via Invoice.chargeId.
  if (chargeId && firstPaymentOfCharge) {
    await prisma.charge.update({ where: { id: chargeId }, data: { invoiceId: invoice.id } })
  }

  // The money's already in hand once the instructor confirms it — the debt
  // is reduced regardless of whether the Morning document below succeeds,
  // same as every other payment path (the tax invoice itself can be retried
  // later without that affecting what's actually been paid).
  let remainingDebt: number | undefined
  if (reducesPreviousPlatformDebt) {
    const updated = await prisma.user.update({
      where: { id },
      data: { previousPlatformDebt: Math.max(0, student.previousPlatformDebt - amount) },
      select: { previousPlatformDebt: true },
    })
    remainingDebt = updated.previousPlatformDebt
  }

  let invoiceError: string | null = null
  try {
    const created = await createInvoice({
      student: { name: student.name, email: student.email, idNumber: student.idNumber },
      lines: excess > 0
        ? [{ description: desc, amount: amount - excess }, { description: 'יתרה — הפקדה לשיעורים הבאים', amount: excess }]
        : [{ description: desc, amount }],
      method,
      paidAt: paidAtDate,
      reference: reference || undefined,
    })
    await prisma.invoice.update({
      where: { id: invoice.id },
      data: { invoiceId: created.id, invoiceNumber: created.number, invoiceUrl: created.url },
    })
    if (student.email && !student.email.includes('@placeholder')) {
      sendInvoiceToStudent(
        { name: student.name, email: student.email },
        { amount, invoiceUrl: created.url, invoiceNumber: created.number },
      ).catch(err => console.error('Invoice email failed:', err))
    }
  } catch (err: any) {
    console.error('Morning one-off charge invoice failed:', err)
    invoiceError = err.message || 'יצירת החשבונית נכשלה — ניתן לנסות שוב'
    await notifyInvoiceFailed(student.name, invoiceError ?? '')
  }

  const finalInvoice = await prisma.invoice.findUnique({ where: { id: invoice.id } })
  return NextResponse.json(
    { ok: true, invoice: finalInvoice, invoiceError, remainingDebt, excess },
    { status: invoiceError ? 207 : 200 },
  )
}
