import { prisma } from './prisma'
import { getStudentBalance } from './balance'
import { CHARGE_INVOICES, chargeInvoices, chargePaid, chargeRemaining } from './chargePayments'

// Everything StudentPaymentsPanel needs for one student — shared between
// the student History page (server component) and the calendar's payments
// modal (client component, via an API route), so both stay in sync.
export async function getStudentPaymentsPanelData(studentId: string) {
  const student = await prisma.user.findUnique({
    where: { id: studentId, role: 'STUDENT' },
    include: {
      bookings: {
        include: { availability: true, payments: true },
        orderBy: { availability: { startTime: 'asc' } },
      },
    },
  })
  if (!student) return null

  const now = new Date()

  const [invoices, balance, allCharges, manualLessonRecords] = await Promise.all([
    prisma.invoice.findMany({
      where: { studentId },
      include: { payments: true, chargePayments: { include: { charge: { select: { type: true } } } } },
      orderBy: { paidAt: 'desc' },
    }),
    getStudentBalance(studentId),
    // Practical/internal tests booked from the calendar that haven't been
    // paid yet — once paid they get a normal Invoice (with a description)
    // and show up in the invoices list below like any other charge.
    // Includes ones still in the future — the instructor can choose to
    // charge for a scheduled test ahead of time (e.g. to collect payment
    // up front); it just isn't counted as owed (lib/debt.ts) until it's
    // actually happened.
    // Every test, paid or not — for the history table. (pendingCharges above
    // is only the unpaid ones, which is what the payment panel needs; a test
    // used to vanish from the student's page entirely once it was paid.)
    prisma.charge.findMany({
      where: { studentId },
      include: CHARGE_INVOICES,
      orderBy: { startTime: 'desc' },
    }),
    prisma.manualLessonRecord.findMany({ where: { studentId }, orderBy: { date: 'asc' } }),
  ])

  // Group consecutive bookings into lessons, keeping the first booking's id
  // (that's what a lesson's Payments, if any, are keyed on) and its total
  // paid-so-far — a lesson can be settled across more than one payment.
  // Partitioned by status before chaining — a slot can hold more than one
  // Booking row over time (e.g. a cancelled earlier attempt sitting at the
  // same time as the real one), and that interloper's different status would
  // otherwise break the chain between two bookings that are really one lesson.
  type Lesson = {
    firstBookingId: string; status: string; startTime: Date; endTime: Date; slots: number; paidSoFar: number
    discountAmount: number; discountReason: string | null
  }
  const byStatus = new Map<string, typeof student.bookings>()
  for (const b of student.bookings) {
    const arr = byStatus.get(b.status)
    if (arr) arr.push(b)
    else byStatus.set(b.status, [b])
  }
  const SLOT_MS = 20 * 60 * 1000
  const lessons: Lesson[] = []
  for (const list of byStatus.values()) {
    const sorted = [...list].sort((a, b) => a.availability.startTime.getTime() - b.availability.startTime.getTime())
    let last: Lesson | null = null
    for (const b of sorted) {
      // Derived from elapsed time, not a row count — a row doesn't have to
      // be exactly 20 min (e.g. a 30-min lesson booked directly from the
      // calendar is one row spanning 30 min, i.e. 1.5 of this unit).
      const rowSlots = (b.availability.endTime.getTime() - b.availability.startTime.getTime()) / SLOT_MS
      if (last && last.endTime.getTime() === b.availability.startTime.getTime()) {
        last.endTime = b.availability.endTime
        last.slots += rowSlots
      } else {
        last = {
          firstBookingId: b.id,
          status: b.status,
          startTime: b.availability.startTime,
          endTime: b.availability.endTime,
          slots: rowSlots,
          paidSoFar: b.payments.reduce((sum, p) => sum + p.amount, 0),
          discountAmount: b.discountAmount,
          discountReason: b.discountReason,
        }
        lessons.push(last)
      }
    }
  }
  lessons.sort((a, b) => b.startTime.getTime() - a.startTime.getTime())

  // A "lesson" is 40 min = two 20-min slots — count slots, not sessions, so a
  // double (80 min) or "שיעור וחצי" (60 min) lesson counts for more than one.
  // Only lessons that have actually happened (ended already) count — a
  // future approved booking isn't "taken" yet.
  // No rounding — a lone 60-min lesson is already a fractional 1.5, and
  // manualPriorLessons can carry its own quarter-lesson fraction too.
  const completedSlots = student.bookings.filter(b => ['APPROVED', 'COMPLETED'].includes(b.status) && b.availability.endTime <= now).length
  const manualLessonsTotal = manualLessonRecords.reduce((sum, r) => sum + r.lessons, 0)
  const completedCount = completedSlots / 2 + student.manualPriorLessons + student.manualPriorOtherTeacherLessons + manualLessonsTotal

  // Includes future lessons — the instructor can charge ahead of time (e.g.
  // to collect payment up front for an upcoming lesson); a future lesson
  // just isn't counted as owed (lib/debt.ts) until it's actually happened.
  const payableLessons = lessons
    .filter(l => {
      if (l.status !== 'APPROVED') return false
      const price = student.pricePer20Min != null ? Math.max(0, student.pricePer20Min * l.slots - l.discountAmount) : null
      return price == null || price - l.paidSoFar > 0
    })
    .map(l => ({
      firstBookingId: l.firstBookingId,
      startTime: l.startTime.toISOString(),
      endTime: l.endTime.toISOString(),
      paidSoFar: l.paidSoFar,
      discountAmount: l.discountAmount,
      discountReason: l.discountReason,
    }))

  const CHARGE_LABELS: Record<string, string> = { PRACTICAL_TEST: 'מבחן מעשי', INTERNAL_TEST: 'טסט פנימי' }

  return {
    student: { id: student.id, name: student.name, email: student.email, phone: student.phone, pricePer20Min: student.pricePer20Min },
    lessons,
    completedCount,
    balance,
    previousPlatformDebt: student.previousPlatformDebt,
    payableLessons,
    manualLessonRecords: manualLessonRecords.map(r => ({
      id: r.id, date: r.date.toISOString(), lessons: r.lessons, amountPaid: r.amountPaid,
    })),
    tests: allCharges.map(c => ({
      id: c.id,
      label: CHARGE_LABELS[c.type] ?? c.type,
      startTime: c.startTime,
      endTime: c.endTime,
      amount: c.amount,
      paidSoFar: chargePaid(c),
      paid: chargeRemaining(c) <= 0,
      passed: c.passed,
      invoiceNumber: chargeInvoices(c).map(i => i.invoiceNumber).filter(Boolean).join(', ') || null,
      invoiceUrl: chargeInvoices(c)[0]?.invoiceUrl ?? null,
    })),
    // Tests not yet fully paid (a partly-paid one stays, for the rest).
    // `amount` is what's still owed — the suggested payment.
    pendingCharges: allCharges.filter(c => chargeRemaining(c) > 0).sort((a, b) => b.startTime.getTime() - a.startTime.getTime()).map(c => ({
      id: c.id,
      label: CHARGE_LABELS[c.type] ?? c.type,
      startTime: c.startTime.toISOString(),
      amount: chargeRemaining(c),
      fullAmount: c.amount,
      paidSoFar: chargePaid(c),
    })),
    invoices: invoices.map(inv => ({
      id: inv.id, amount: inv.amount, method: inv.method, reference: inv.reference,
      paidAt: inv.paidAt.toISOString(), isDeposit: inv.isDeposit, description: inv.description,
      invoiceId: inv.invoiceId, invoiceUrl: inv.invoiceUrl,
      lessonCount: inv.payments.length,
      // What the invoice covers, e.g. "2 שיעורים + מבחן מעשי" — one invoice
      // can pay lessons and tests together
      covers: [
        ...(inv.payments.length === 1 ? ['שיעור'] : inv.payments.length > 1 ? [`${inv.payments.length} שיעורים`] : []),
        ...inv.chargePayments.map(cp => CHARGE_LABELS[cp.charge.type] ?? cp.charge.type),
      ].join(' + ') || null,
    })),
  }
}
