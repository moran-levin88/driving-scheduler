export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { createBlockedCalendarEvent } from '@/lib/calendar'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const role = (session.user as any).role
  const now = new Date()

  if (role === 'INSTRUCTOR') {
    const slots = await prisma.availability.findMany({
      // A freed ad-hoc slot isn't part of his availability — see
      // lib/availabilityRelease.
      where: { startTime: { gte: now }, OR: [{ isBooked: true }, { adHoc: false }] },
      include: {
        // A slot can carry more than one Booking row over its history (an old
        // cancelled one kept for its payment trail, say) — only the active
        // one matters for display, and there's at most one of those per slot.
        bookings: {
          where: { status: { notIn: ['CANCELLED', 'REJECTED'] } },
          select: { id: true, status: true, pickupAddress: true, student: { select: { name: true, email: true, phone: true } } },
        },
      },
      orderBy: { startTime: 'asc' },
    })
    // Hours a lesson covers (on another row) aren't free either
    const lessons = slots.filter(s => s.bookings.length > 0)
    const listed = slots.filter(s => s.isBooked || s.isBlocked
      || !lessons.some(l => s.startTime < l.endTime && s.endTime > l.startTime))
    return NextResponse.json(listed.map(({ bookings, ...s }) => ({ ...s, booking: bookings[0] ?? null })))
  }

  // Student: all non-blocked future slots, excluding those inside a blocked range
  const studentId = (session.user as any).id
  const student = await prisma.user.findUnique({ where: { id: studentId }, select: { isRestricted: true } })
  const isRestricted = student?.isRestricted ?? false

  const [slotsRaw, explicitBlocks, charges] = await Promise.all([
    prisma.availability.findMany({
      where: {
        isBlocked: false,
        startTime: { gte: now },
        AND: [
          { OR: [{ isBooked: true }, { publishAt: null }, { publishAt: { lte: now } }] },
          { OR: [{ isBooked: true }, { adHoc: false }] },
        ],
      },
      include: { bookings: { where: { status: { notIn: ['CANCELLED', 'REJECTED'] } }, select: { status: true, studentId: true } } },
      orderBy: { startTime: 'asc' },
    }),
    prisma.availability.findMany({
      where: { isBlocked: true, endTime: { gte: now } },
      select: { id: true, startTime: true, endTime: true },
    }),
    // A scheduled test (practical/internal) occupies the instructor just like
    // a block does — derived here rather than stored as a block row, so
    // deleting or moving the test reopens the hours with no cleanup step.
    prisma.charge.findMany({
      where: { endTime: { gte: now } },
      select: { id: true, startTime: true, endTime: true },
    }),
  ])
  const blockedRanges = [...explicitBlocks, ...charges]
  const lessons = slotsRaw.filter(s => s.bookings.length > 0)
  const slots = slotsRaw.map(({ bookings, ...s }) => ({ ...s, booking: bookings[0] ?? null }))

  // Round to nearest minute to avoid millisecond precision issues
  const min = (ms: number) => Math.round(ms / 60000) * 60000
  const filteredSlots = slots.filter(slot => {
    const s = min(slot.startTime.getTime())
    const e = min(slot.endTime.getTime())
    // A free row under a lesson that sits on another row isn't free
    if (!slot.isBooked && lessons.some(l => s < min(l.endTime.getTime()) && e > min(l.startTime.getTime()))) return false
    // Exclude any slot that overlaps (even partially) with a blocked range
    return !blockedRanges.some(b => {
      const bs = min(b.startTime.getTime())
      const be = min(b.endTime.getTime())
      return s < be && e > bs
    })
  })

  // Deduplicate by startTime — keep booked/mine first, then any free slot
  const seen = new Map<string, typeof slots[0]>()
  for (const s of filteredSlots) {
    const key = s.startTime.toISOString()
    const existing = seen.get(key)
    if (!existing || s.isBooked) seen.set(key, s)
  }

  const allVisible = [...seen.values()]

  // For restricted students: hide any slot ending in the last 20 min of that day's availability
  const TWENTY_MIN = 20 * 60 * 1000
  const visibleSlots = isRestricted ? (() => {
    // Build max endTime per calendar day (UTC date string)
    const dayMax = new Map<string, number>()
    for (const s of allVisible) {
      const day = s.startTime.toISOString().slice(0, 10)
      const e = s.endTime.getTime()
      if (!dayMax.has(day) || e > dayMax.get(day)!) dayMax.set(day, e)
    }
    return allVisible.filter(s => {
      const day = s.startTime.toISOString().slice(0, 10)
      return s.endTime.getTime() <= (dayMax.get(day)! - TWENTY_MIN)
    })
  })() : allVisible

  // Generate synthetic 20-min "תפוס" slots from blocked ranges so students see
  // blocked times as occupied (same visual as a booked lesson by another student).
  const SLOT_MS = 20 * 60 * 1000
  type StudentSlot = { id: string; startTime: Date; endTime: Date; isBooked: boolean; myBookingStatus: string | null }
  const syntheticBlocked: StudentSlot[] = []
  for (const block of blockedRanges) {
    let t = block.startTime.getTime()
    while (t < block.endTime.getTime()) {
      syntheticBlocked.push({ id: `block_${block.id}_${t}`, startTime: new Date(t), endTime: new Date(t + SLOT_MS), isBooked: true, myBookingStatus: null })
      t += SLOT_MS
    }
  }

  const regularSlots = visibleSlots.map(s => ({
    id: s.id,
    startTime: s.startTime,
    endTime: s.endTime,
    isBooked: s.isBooked,
    myBookingStatus: s.booking?.studentId === studentId ? s.booking?.status ?? null : null,
  }))

  return NextResponse.json([...regularSlots, ...syntheticBlocked])
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session || (session.user as any).role !== 'INSTRUCTOR') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { startTime, endTime, isBlocked, blockNote, publishAt } = await req.json()
  const start = new Date(startTime)
  const end = new Date(endTime)
  const publishAtDate = publishAt ? new Date(publishAt) : null
  const instructorId = (session.user as any).id

  // If blocking: create one block covering the entire range
  if (isBlocked) {
    // Prevent duplicate blocks at the same time
    const existing = await prisma.availability.findFirst({
      where: { isBlocked: true, startTime: start, endTime: end },
    })
    if (existing) return NextResponse.json({ created: 0, skipped: 1 }, { status: 201 })

    const eventId = await createBlockedCalendarEvent(start, end, blockNote)
    await prisma.availability.create({
      data: { instructorId, startTime: start, endTime: end, isBlocked: true, blockNote: blockNote || null, calendarEventId: eventId },
    })
    // Mark any free lesson slots inside the blocked range as blocked too
    await prisma.availability.updateMany({
      where: { isBlocked: false, isBooked: false, adHoc: false, startTime: { gte: start }, endTime: { lte: end } },
      data: { isBlocked: true },
    })
    return NextResponse.json({ created: 1, blocked: true }, { status: 201 })
  }

  // Otherwise: split into 20-minute base slots (2=lesson, 3=half, 4=double)
  const SLOT_MINUTES = 20
  const slots = []
  const cursor = new Date(start)
  while (cursor < end) {
    const slotEnd = new Date(cursor.getTime() + SLOT_MINUTES * 60 * 1000)
    if (slotEnd > end) break
    slots.push({ instructorId, startTime: new Date(cursor), endTime: new Date(slotEnd), publishAt: publishAtDate })
    cursor.setTime(cursor.getTime() + SLOT_MINUTES * 60 * 1000)
  }

  if (slots.length === 0) {
    return NextResponse.json({ error: 'הטווח קצר מדי — נדרש לפחות 20 דקות' }, { status: 400 })
  }

  // Skip times that are already published. A time that only has an ad-hoc
  // slot (from a calendar booking, booked or since freed) becomes published:
  // the instructor has now opened availability there.
  const existing = await prisma.availability.findMany({
    where: { startTime: { in: slots.map(s => s.startTime) } },
    select: { id: true, startTime: true, endTime: true, adHoc: true, isBooked: true },
  })
  const published = new Set(existing.filter(s => !s.adHoc).map(s => s.startTime.getTime()))
  const promote = new Map<number, string>()
  // Booked rows first, so the lesson's own slot is the one that stays open
  for (const s of [...existing].sort((a, b) => Number(b.isBooked) - Number(a.isBooked))) {
    const t = s.startTime.getTime()
    const isBaseSlot = s.endTime.getTime() - t === SLOT_MINUTES * 60 * 1000
    if (s.adHoc && isBaseSlot && !published.has(t) && !promote.has(t)) promote.set(t, s.id)
  }
  if (promote.size > 0) {
    await prisma.availability.updateMany({
      where: { id: { in: [...promote.values()] } },
      data: { adHoc: false, unpublished: false, publishAt: publishAtDate },
    })
  }
  const newSlots = slots.filter(s => !published.has(s.startTime.getTime()) && !promote.has(s.startTime.getTime()))

  if (newSlots.length > 0) {
    await prisma.availability.createMany({ data: newSlots })
  }
  const created = newSlots.length + promote.size
  return NextResponse.json({ created, skipped: slots.length - created }, { status: 201 })
}

// Bulk-delete free (unbooked, unblocked) availability slots inside a time range,
// so the instructor doesn't have to remove each 20-minute slot one by one.
export async function DELETE(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session || (session.user as any).role !== 'INSTRUCTOR') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { startTime, endTime } = await req.json()
  const start = new Date(startTime)
  const end = new Date(endTime)
  if (!(end > start)) return NextResponse.json({ error: 'טווח לא תקין' }, { status: 400 })

  const toDelete = await prisma.availability.findMany({
    where: { isBooked: false, isBlocked: false, adHoc: false, startTime: { gte: start }, endTime: { lte: end } },
    select: { id: true },
  })
  if (toDelete.length === 0) return NextResponse.json({ deleted: 0 })

  const ids = toDelete.map(s => s.id)
  // A slot whose history includes a booking that was ever paid keeps a
  // Payment row pointing at it — deleting the slot would sever the trail
  // back to that payment's lesson time, so leave those out of the batch.
  const paidBookings = await prisma.booking.findMany({
    where: { availabilityId: { in: ids }, payments: { some: {} } },
    select: { availabilityId: true },
  })
  const blocked = new Set(paidBookings.map(b => b.availabilityId))
  const deletableIds = ids.filter(id => !blocked.has(id))

  if (deletableIds.length > 0) {
    await prisma.booking.deleteMany({ where: { availabilityId: { in: deletableIds }, status: { in: ['CANCELLED', 'REJECTED'] } } })
    await prisma.availability.deleteMany({ where: { id: { in: deletableIds } } })
  }

  return NextResponse.json({ deleted: deletableIds.length, skipped: ids.length - deletableIds.length })
}
