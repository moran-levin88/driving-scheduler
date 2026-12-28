import { prisma } from './prisma'

// Is another lesson, test or (for a future time) block already in this range?
// `movingBookingIds` are the lessons being moved — they don't clash with themselves.
export async function isTimeTaken(instructorId: string, start: Date, end: Date, movingBookingIds: string[]) {
  const [booking, charge, block] = await Promise.all([
    prisma.booking.findFirst({
      where: {
        id: { notIn: movingBookingIds },
        status: { in: ['PENDING', 'APPROVED'] },
        availability: { instructorId, startTime: { lt: end }, endTime: { gt: start } },
      },
    }),
    prisma.charge.findFirst({ where: { startTime: { lt: end }, endTime: { gt: start } } }),
    start < new Date() ? null : prisma.availability.findFirst({
      where: { instructorId, isBlocked: true, startTime: { lt: end }, endTime: { gt: start } },
    }),
  ])
  return !!(booking || charge || block)
}
