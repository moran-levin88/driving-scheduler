export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { releaseSlots, hideFreeSlotsUnder } from '@/lib/availabilityRelease'
import { isTimeTaken } from '@/lib/timeConflict'
import { updateCalendarEvent } from '@/lib/calendar'
import { sendBookingShifted } from '@/lib/email'

const roundMs = (ms: number) => Math.round(ms / 60000) * 60000

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session || (session.user as any).role !== 'INSTRUCTOR') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { bookingIds, minutes, direction, targetStartTimeIso } = await req.json()
  if (!Array.isArray(bookingIds) || bookingIds.length === 0) {
    return NextResponse.json({ error: 'bookingIds required' }, { status: 400 })
  }

  // targetStartTimeIso = precise shift to a specific time (single lesson)
  // minutes + direction = relative shift (bulk shift)
  const usePrecise = !!targetStartTimeIso
  if (!usePrecise && (!minutes || !direction)) {
    return NextResponse.json({ error: 'minutes and direction required for bulk shift' }, { status: 400 })
  }

  const now = new Date()
  const tomorrow = new Date()
  tomorrow.setDate(tomorrow.getDate() + 1)
  tomorrow.setHours(0, 0, 0, 0)

  // Bulk shifts only apply from tomorrow onwards. A precise shift of a single
  // lesson (from the calendar) works on any lesson, including one whose time has
  // already passed — the instructor records when it actually took place.
  const bookings = await prisma.booking.findMany({
    where: { id: { in: bookingIds }, status: 'APPROVED' },
    include: { student: true, availability: true },
    orderBy: { availability: { startTime: 'asc' } },
  })

  // Group consecutive bookings into lesson groups
  type Booking = typeof bookings[0]
  type Group = { bookings: Booking[] }
  const groups: Group[] = []

  for (const b of bookings) {
    if (!usePrecise && new Date(b.availability.startTime) < tomorrow) continue
    const last = groups[groups.length - 1]
    const prev = last?.bookings[last.bookings.length - 1]
    if (
      prev &&
      prev.studentId === b.studentId &&
      roundMs(new Date(prev.availability.endTime).getTime()) === roundMs(new Date(b.availability.startTime).getTime())
    ) {
      last.bookings.push(b)
    } else {
      groups.push({ bookings: [b] })
    }
  }

  // Check every lesson before moving any, so a bulk shift is all-or-nothing
  const movingIds = groups.flatMap(g => g.bookings.map(b => b.id))
  for (const group of groups) {
    const { startTime, instructorId } = group.bookings[0].availability
    const endTime = group.bookings[group.bookings.length - 1].availability.endTime
    const shiftMs = usePrecise
      ? new Date(targetStartTimeIso).getTime() - startTime.getTime()
      : minutes * 60 * 1000 * (direction === 'later' ? 1 : -1)
    const taken = await isTimeTaken(
      instructorId, new Date(startTime.getTime() + shiftMs), new Date(endTime.getTime() + shiftMs), movingIds,
    )
    if (taken) {
      const error = usePrecise
        ? 'השעה הזו כבר תפוסה'
        : `השעה החדשה של ${group.bookings[0].student.name} כבר תפוסה — אף שיעור לא הוזז`
      return NextResponse.json({ error }, { status: 409 })
    }
  }

  const oldSlotIds: string[] = []
  const newRanges: { instructorId: string; start: Date; end: Date }[] = []

  for (const group of groups) {
    const first = group.bookings[0]
    const last = group.bookings[group.bookings.length - 1]
    const oldStart = new Date(first.availability.startTime)
    const oldEnd = new Date(last.availability.endTime)

    // Calculate shiftMs
    let shiftMs: number
    if (usePrecise) {
      shiftMs = new Date(targetStartTimeIso).getTime() - oldStart.getTime()
    } else {
      shiftMs = minutes * 60 * 1000 * (direction === 'later' ? 1 : -1)
    }

    // Shift all slots in the group.
    // If a free slot already exists at the target time → reassign the booking to it
    // and free the original slot. Otherwise → update the original slot's times and
    // recreate a free slot at the original position so availability is not lost.
    for (const b of group.bookings) {
      const newSlotStart = new Date(b.availability.startTime.getTime() + shiftMs)
      const newSlotEnd   = new Date(b.availability.endTime.getTime()   + shiftMs)
      const oldSlotId    = b.availabilityId
      const oldStart     = b.availability.startTime
      const oldEnd       = b.availability.endTime
      const instructorId = b.availability.instructorId

      const existingAtTarget = await prisma.availability.findFirst({
        where: { startTime: newSlotStart, endTime: newSlotEnd, isBooked: false, isBlocked: false },
      })

      if (existingAtTarget) {
        // Reassign booking to the pre-existing slot, free the original slot.
        await prisma.booking.update({ where: { id: b.id }, data: { availabilityId: existingAtTarget.id } })
        await prisma.availability.update({ where: { id: existingAtTarget.id }, data: { isBooked: true } })
        oldSlotIds.push(oldSlotId)
      } else {
        // Create a new booked slot at the target time and free the original.
        // Never mutate the slot's time in place — that causes duplicates when the
        // shift amount is smaller than the lesson duration (target overlaps source slots).
        const newSlot = await prisma.availability.create({
          data: { instructorId, startTime: newSlotStart, endTime: newSlotEnd, isBooked: true, adHoc: true },
        })
        await prisma.booking.update({ where: { id: b.id }, data: { availabilityId: newSlot.id } })
        oldSlotIds.push(oldSlotId)
      }
    }

    const newStart = new Date(oldStart.getTime() + shiftMs)
    const newEnd = new Date(oldEnd.getTime() + shiftMs)
    newRanges.push({ instructorId: first.availability.instructorId, start: newStart, end: newEnd })

    if (first.calendarEventId) {
      await updateCalendarEvent(first.calendarEventId, newStart, newEnd)
    }

    const emailBooking = {
      ...first,
      availability: { ...first.availability, startTime: newStart, endTime: newEnd },
    }
    // Correcting the time of a lesson that already started needs no e-mail
    if (oldStart > now || newStart > now) {
      sendBookingShifted(emailBooking as any, oldStart, oldEnd).catch(err =>
        console.error('Shift email failed:', err)
      )
    }
  }

  await releaseSlots(oldSlotIds)
  for (const r of newRanges) await hideFreeSlotsUnder(r.instructorId, r.start, r.end)

  if (groups.length === 0) {
    return NextResponse.json({ error: 'לא נמצא שיעור מתאים להזזה' }, { status: 400 })
  }

  return NextResponse.json({ ok: true, shifted: groups.length })
}
