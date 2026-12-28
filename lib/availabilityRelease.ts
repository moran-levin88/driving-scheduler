import { prisma } from './prisma'

// The one rule for what is open to book: only hours the instructor published.
// A slot created on the fly because he booked or moved a lesson there (adHoc)
// is never offered once freed — not to students and not on his availability
// page — until he publishes availability over that time. A published slot
// simply reopens. Listings filter on adHoc, so nothing here can go stale.

// The state a freed slot should end up in.
export function freedSlotState(adHoc: boolean) {
  return { isBooked: false, unpublished: adHoc }
}

// Update operations that release the given slots, for use inside a
// prisma.$transaction([...]) array or awaited one by one.
export async function releaseSlotOps(slotIds: string[]) {
  if (slotIds.length === 0) return []
  const slots = await prisma.availability.findMany({
    where: { id: { in: slotIds } },
    select: { id: true, adHoc: true },
  })
  return slots.map(s => prisma.availability.update({ where: { id: s.id }, data: freedSlotState(s.adHoc) }))
}

export async function releaseSlots(slotIds: string[]) {
  await Promise.all(await releaseSlotOps(slotIds))
}
