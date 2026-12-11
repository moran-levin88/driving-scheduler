export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { groupBookingsIntoLessons } from '@/lib/groupLessons'
import { computeDebt } from '@/lib/debt'
import { CHARGE_INVOICES, chargeRemaining } from '@/lib/chargePayments'

// Lightweight single-student figures — used by the calendar's lesson and
// test click-modals: "what does this student owe in total" (rather than
// just the one item clicked), plus the lesson-count carried over from
// before this platform/teacher, which the modal needs as the starting
// offset for "which lesson number is this" (computed client-side from the
// already-loaded calendar bookings, which only cover this platform).
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session || (session.user as any).role !== 'INSTRUCTOR') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const { id } = await params
  const now = new Date()

  const [student, manualLessonsAgg] = await Promise.all([
    prisma.user.findUnique({
      where: { id, role: 'STUDENT' },
      select: {
        pricePer20Min: true,
        previousPlatformDebt: true,
        manualPriorLessons: true,
        manualPriorOtherTeacherLessons: true,
        bookings: {
          include: { availability: true, payments: { select: { amount: true } } },
        },
        charges: { where: { startTime: { lte: now } }, select: { amount: true, ...CHARGE_INVOICES } },
      },
    }),
    prisma.manualLessonRecord.aggregate({ where: { studentId: id }, _sum: { lessons: true } }),
  ])
  if (!student) return NextResponse.json({ error: 'תלמיד לא נמצא' }, { status: 404 })

  const lessons = groupBookingsIntoLessons(student.bookings)
  // A partly-paid test still owes the rest
  const unpaidChargesTotal = student.charges.reduce((sum, c) => sum + chargeRemaining(c), 0)
  const debt = computeDebt({
    pricePer20Min: student.pricePer20Min,
    previousPlatformDebt: student.previousPlatformDebt,
    lessons,
    unpaidChargesTotal,
    now,
  })
  const manualPriorOffset = student.manualPriorLessons + student.manualPriorOtherTeacherLessons + (manualLessonsAgg._sum.lessons ?? 0)

  return NextResponse.json({ debt, manualPriorOffset })
}
