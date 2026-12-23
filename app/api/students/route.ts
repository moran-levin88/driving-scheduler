export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import bcrypt from 'bcryptjs'
import { archiveStudent } from '@/lib/archiveStudent'
import { findDuplicateStudent } from '@/lib/duplicateStudent'
import { getStudentsWithStats } from '@/lib/studentStats'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session || (session.user as any).role !== 'INSTRUCTOR') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const showArchived = new URL(req.url).searchParams.get('archived') === '1'
  const withStats = await getStudentsWithStats(showArchived ? 'archived' : 'active')

  return NextResponse.json(withStats)
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session || (session.user as any).role !== 'INSTRUCTOR') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { name, phone, email } = await req.json()
  if (!name?.trim()) {
    return NextResponse.json({ error: 'שם הוא שדה חובה' }, { status: 400 })
  }

  const studentEmail = email?.trim()
    ? email.trim().toLowerCase()
    : `student_${Date.now()}_${Math.random().toString(36).slice(-4)}@placeholder.local`

  const existing = await prisma.user.findUnique({ where: { email: studentEmail } })
  if (existing) {
    return NextResponse.json({ error: 'כתובת האימייל כבר קיימת במערכת' }, { status: 409 })
  }
  const duplicate = await findDuplicateStudent({ email, phone })
  if (duplicate) {
    return NextResponse.json({
      error: `כבר קיים תלמיד עם אותו מייל או טלפון: ${duplicate.name}${duplicate.archivedAt ? ' (ברשימת הלא פעילים — אפשר להפעיל מחדש)' : ''}`,
    }, { status: 409 })
  }

  const tempPassword = Math.random().toString(36).slice(-8) + Math.random().toString(36).slice(-4).toUpperCase()
  const hash = await bcrypt.hash(tempPassword, 12)

  const student = await prisma.user.create({
    data: {
      name: name.trim(),
      email: studentEmail,
      phone: phone?.trim() || null,
      role: 'STUDENT',
      password: hash,
    },
  })

  return NextResponse.json({
    id: student.id,
    name: student.name,
    email: student.email,
    phone: student.phone,
    tempPassword: email?.trim() ? tempPassword : null,
  }, { status: 201 })
}

export async function DELETE(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session || (session.user as any).role !== 'INSTRUCTOR') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { studentId, permanent } = await req.json()
  if (!permanent) {
    await archiveStudent(studentId)
    return NextResponse.json({ success: true })
  }

  // Permanent removal — only for an inactive account with nothing on record
  // (e.g. a duplicate registration). Lessons, payments, invoices and tests are
  // bookkeeping records and must never disappear with a user.
  const student = await prisma.user.findUnique({
    where: { id: String(studentId), role: 'STUDENT' },
    select: {
      id: true, archivedAt: true, previousPlatformDebt: true,
      manualPriorLessons: true, manualPriorOtherTeacherLessons: true,
      manualPriorPracticalTests: true, manualPriorInternalTests: true,
      manualPriorOtherTeacherPracticalTests: true, manualPriorOtherTeacherInternalTests: true,
      _count: {
        select: {
          bookings: { where: { status: { in: ['PENDING', 'APPROVED', 'COMPLETED'] } } },
          payments: true, invoices: true, charges: true, manualLessonRecords: true,
        },
      },
    },
  })
  if (!student) return NextResponse.json({ error: 'תלמיד לא נמצא' }, { status: 404 })
  if (!student.archivedAt) {
    return NextResponse.json({ error: 'אפשר למחוק לצמיתות רק תלמיד לא פעיל' }, { status: 409 })
  }
  const c = student._count
  const history = [
    c.bookings && `${c.bookings} שיעורים`,
    (c.payments || c.invoices) && 'תשלומים/חשבוניות',
    c.charges && `${c.charges} מבחנים`,
    (c.manualLessonRecords || student.manualPriorLessons || student.manualPriorOtherTeacherLessons
      || student.manualPriorPracticalTests || student.manualPriorInternalTests
      || student.manualPriorOtherTeacherPracticalTests || student.manualPriorOtherTeacherInternalTests) && 'היסטוריה שהוזנה ידנית',
    student.previousPlatformDebt && 'חוב מהפלטפורמה הקודמת',
  ].filter(Boolean)
  if (history.length > 0) {
    return NextResponse.json({ error: `לא ניתן למחוק — לחשבון הזה יש ${history.join(', ')}` }, { status: 409 })
  }

  await prisma.$transaction([
    // Only cancelled/rejected bookings can be left at this point
    prisma.booking.deleteMany({ where: { studentId: student.id } }),
    prisma.user.delete({ where: { id: student.id } }),
  ])

  return NextResponse.json({ success: true })
}
