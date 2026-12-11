export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { findLessonChain, type ChainBooking } from '@/lib/lessonChain'
import { createInvoice, type PaymentMethodForInvoice } from '@/lib/morning'
import { sendInvoiceToStudent } from '@/lib/email'
import { getStudentBalance } from '@/lib/balance'
import { splitIntoLessonLines } from '@/lib/lessonLabel'
import { lessonPriceOf, excessOver } from '@/lib/overpayment'
import { notifyInvoiceFailed } from '@/lib/invoiceAlert'
import { CHARGE_INVOICES, chargeRemaining, chargeLineDescription } from '@/lib/chargePayments'

const METHODS = ['CASH', 'BIT', 'PAYBOX', 'BANK_TRANSFER', 'BALANCE', 'EXTERNAL'] as const

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session || (session.user as any).role !== 'INSTRUCTOR') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json()
  const { method, reference, paidAt, note } = body
  const items: { bookingId: string; amount: number }[] = Array.isArray(body.items) ? body.items : []
  // Tests (practical/internal) paid together with the lessons — all on ONE
  // invoice, each with its own line
  const chargeItems: { chargeId: string; amount: number }[] = Array.isArray(body.charges) ? body.charges : []

  if (items.length === 0 && chargeItems.length === 0) {
    return NextResponse.json({ error: 'לא נבחרו פריטים לתשלום' }, { status: 400 })
  }
  if (chargeItems.length > 0 && (method === 'BALANCE' || method === 'EXTERNAL')) {
    return NextResponse.json({ error: 'מבחן לא ניתן לשלם מהיתרה או לסמן כשולם בפלטפורמה הקודמת' }, { status: 400 })
  }
  for (const c of chargeItems) {
    if (!c.chargeId || !Number.isFinite(c.amount) || c.amount <= 0) {
      return NextResponse.json({ error: 'סכום לא תקין' }, { status: 400 })
    }
  }
  if (!METHODS.includes(method)) {
    return NextResponse.json({ error: 'אמצעי תשלום לא תקין' }, { status: 400 })
  }
  for (const it of items) {
    // EXTERNAL just records "already settled elsewhere" — no real amount required,
    // since the instructor may be clearing out legacy rows with no price on file.
    const amountOk = method === 'EXTERNAL' ? Number.isFinite(it.amount) && it.amount >= 0 : Number.isFinite(it.amount) && it.amount > 0
    if (!it.bookingId || !amountOk) {
      return NextResponse.json({ error: 'סכום לא תקין' }, { status: 400 })
    }
  }

  // Resolve each booking id to its lesson (first booking of the chain).
  // slots is derived from elapsed time, not chain.length — a row isn't
  // always exactly 20 min (e.g. a 30-min lesson booked directly from the
  // calendar is one row spanning 30 min, i.e. 1.5 of this unit).
  const resolved: { first: ChainBooking; slots: number; amount: number }[] = []
  for (const it of items) {
    const result = await findLessonChain(it.bookingId, 'APPROVED')
    if (!result) return NextResponse.json({ error: 'שיעור לא נמצא' }, { status: 404 })
    const slots = (result.last.availability.endTime.getTime() - result.first.availability.startTime.getTime()) / (20 * 60 * 1000)
    resolved.push({ first: result.first, slots, amount: it.amount })
  }

  const charges = await Promise.all(chargeItems.map(c =>
    prisma.charge.findUnique({ where: { id: c.chargeId }, include: CHARGE_INVOICES })))
  if (charges.some(c => !c)) return NextResponse.json({ error: 'אירוע לא נמצא' }, { status: 404 })
  const resolvedCharges = charges.map((c, i) => ({ charge: c!, amount: chargeItems[i].amount }))

  const studentId = resolved[0]?.first.studentId ?? resolvedCharges[0].charge.studentId
  if (resolved.some(r => r.first.studentId !== studentId) || resolvedCharges.some(r => r.charge.studentId !== studentId)) {
    return NextResponse.json({ error: 'כל הפריטים חייבים להיות של אותו תלמיד' }, { status: 400 })
  }

  const student = resolved[0]?.first.student
    ?? await prisma.user.findUnique({ where: { id: studentId }, select: { name: true, email: true, idNumber: true, pricePer20Min: true } })
  if (!student) return NextResponse.json({ error: 'תלמיד לא נמצא' }, { status: 404 })

  // A test can be paid in parts too — only block one that's fully paid; any
  // amount beyond what's still owed on it is credit, like a lesson's.
  const chargeExcess = resolvedCharges.map(r => {
    const remaining = chargeRemaining(r.charge)
    return remaining <= 0 ? -1 : Math.max(0, r.amount - remaining)
  })
  if (chargeExcess.some(x => x < 0)) {
    return NextResponse.json({ error: 'אחד המבחנים כבר שולם במלואו' }, { status: 409 })
  }

  // A lesson can be settled across more than one payment (e.g. partial now,
  // the rest later) — only block when it's already fully paid. With no
  // price on file there's no way to know "fully paid", so don't block.
  const firstIds = resolved.map(r => r.first.id)
  const existing = await prisma.payment.findMany({ where: { bookingId: { in: firstIds } } })
  const paidByBooking = new Map<string, number>()
  for (const p of existing) paidByBooking.set(p.bookingId, (paidByBooking.get(p.bookingId) ?? 0) + p.amount)

  if (student.pricePer20Min != null) {
    for (const r of resolved) {
      const price = Math.max(0, student.pricePer20Min * r.slots - r.first.discountAmount)
      const paidSoFar = paidByBooking.get(r.first.id) ?? 0
      if (price - paidSoFar <= 0) {
        return NextResponse.json({ error: 'אחד השיעורים כבר שולם במלואו' }, { status: 409 })
      }
    }
  }

  // Paying more than a lesson's remaining price is allowed: the surplus
  // becomes prepaid credit on the student (derived in lib/balance.ts) and
  // shows on the invoice as its own "יתרה" line. Only for real payments —
  // EXTERNAL just records an old settlement, and BALANCE can't draw more
  // than is owed.
  const excessByItem = resolved.map(r => {
    const price = lessonPriceOf(student.pricePer20Min, r.slots, r.first.discountAmount)
    return excessOver(r.amount, price, paidByBooking.get(r.first.id) ?? 0)
  })
  const totalExcess = method === 'EXTERNAL' ? 0 : excessByItem.reduce((a, b) => a + b, 0) + chargeExcess.reduce((a, b) => a + b, 0)
  if (method === 'BALANCE' && totalExcess > 0) {
    return NextResponse.json({ error: 'לא ניתן לנכות מהיתרה יותר ממה שנשאר לשלם על השיעור' }, { status: 400 })
  }

  const total = resolved.reduce((sum, r) => sum + r.amount, 0) + resolvedCharges.reduce((sum, r) => sum + r.amount, 0)
  const paidAtDate = paidAt ? new Date(paidAt) : new Date()

  // BALANCE draws down the student's prepaid credit; EXTERNAL just records
  // that a lesson was already settled outside this system (e.g. the
  // previous platform) — neither creates a Morning document.
  if (method === 'BALANCE' || method === 'EXTERNAL') {
    if (method === 'BALANCE') {
      const balance = await getStudentBalance(studentId)
      if (balance < total) {
        return NextResponse.json({ error: `אין מספיק יתרה (יתרה זמינה: ₪${balance})` }, { status: 409 })
      }
    }
    const payments = await prisma.$transaction(
      resolved.map(r => prisma.payment.create({
        data: { bookingId: r.first.id, studentId, amount: r.amount, method, paidAt: paidAtDate },
      }))
    )
    return NextResponse.json({ ok: true, payments, excess: 0 })
  }

  const noteText = typeof note === 'string' ? note.trim() : ''

  // One line per lesson, not per chain — an 80-min double books as two
  // 40-min lines, not one "(80 דק')" line.
  const lessonLines = resolved.flatMap((r, ri) => {
    const segments = splitIntoLessonLines({
      startTime: r.first.availability.startTime,
      totalSlots: r.slots,
      // Only the part that settles the lesson — the surplus gets its own line
      totalAmount: r.amount - excessByItem[ri],
    })
    if (!noteText || ri !== 0) return segments
    return segments.map((s, i) => i === 0 ? { ...s, description: `${s.description} — ${noteText}` } : s)
  })
  const chargeLines = resolvedCharges.map((r, i) => ({
    description: chargeLineDescription(r.charge),
    amount: r.amount - chargeExcess[i],
  }))
  const itemLines = [...lessonLines, ...chargeLines]
  const lines = totalExcess > 0
    ? [...itemLines, { description: 'יתרה — הפקדה לשיעורים הבאים', amount: totalExcess }]
    : itemLines

  // Always create the Invoice row (even if the Morning call below fails) so
  // the money is on record and retryable via /api/invoices/[id]/retry.
  // The note (e.g. "paying off a partial-price debt from the previous
  // platform") is saved as the invoice description so both the app and the
  // actual Morning document explain an amount that doesn't match the full price.
  const invoice = await prisma.invoice.create({
    data: { studentId, amount: total, method, reference: reference || null, paidAt: paidAtDate, description: noteText || null },
  })

  let invoiceError: string | null = null
  try {
    const created = await createInvoice({
      student: { name: student.name, email: student.email, idNumber: student.idNumber },
      lines,
      method: method as PaymentMethodForInvoice,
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
        { amount: total, invoiceUrl: created.url, invoiceNumber: created.number },
      ).catch(err => console.error('Invoice email failed:', err))
    }
  } catch (err: any) {
    console.error('Morning invoice creation failed:', err)
    invoiceError = err.message || 'יצירת החשבונית נכשלה — ניתן לנסות שוב'
    await notifyInvoiceFailed(student.name, invoiceError ?? '')
  }

  const [payments] = await Promise.all([
    prisma.$transaction(
      resolved.map(r => prisma.payment.create({
        data: { bookingId: r.first.id, studentId, amount: r.amount, method, invoiceId: invoice.id, paidAt: paidAtDate },
      }))
    ),
    prisma.$transaction(
      resolvedCharges.map(r => prisma.chargePayment.create({
        data: { chargeId: r.charge.id, invoiceId: invoice.id, amount: r.amount },
      }))
    ),
  ])

  const finalInvoice = await prisma.invoice.findUnique({ where: { id: invoice.id } })
  return NextResponse.json(
    { ok: true, invoice: finalInvoice, payments, invoiceError, excess: totalExcess },
    { status: invoiceError ? 207 : 200 },
  )
}
