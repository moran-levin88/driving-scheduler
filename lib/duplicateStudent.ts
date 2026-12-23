import { prisma } from './prisma'

// The same person used to be able to register twice: only the e-mail and the
// phone exactly as typed were compared, and the ID number not at all. Compare
// both in a normalized form, so "050-740 1515" matches "+972507401515".

export function normalizePhone(phone: string | null | undefined): string {
  return (phone ?? '').replace(/\D/g, '').replace(/^972/, '').replace(/^0+/, '')
}

export function normalizeIdNumber(id: string | null | undefined): string {
  const digits = (id ?? '').replace(/\D/g, '')
  return digits ? digits.padStart(9, '0') : ''
}

// Invisible characters (RTL marks, spaces) sneak in when an address is pasted
// from a chat, and would make the same address count as a different one
export function normalizeEmail(email: string | null | undefined): string {
  return (email ?? '').replace(/[\s\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '').toLowerCase()
}

export async function findDuplicateStudent(
  { email, phone, idNumber }: { email?: string | null; phone?: string | null; idNumber?: string | null },
  excludeId?: string,
) {
  const wantEmail = normalizeEmail(email)
  const wantPhone = normalizePhone(phone)
  const wantId = normalizeIdNumber(idNumber)
  if (!wantEmail && !wantPhone && !wantId) return null
  const students = await prisma.user.findMany({
    where: { role: 'STUDENT', ...(excludeId ? { id: { not: excludeId } } : {}) },
    select: { id: true, name: true, email: true, phone: true, idNumber: true, archivedAt: true },
  })
  return students.find(s =>
    (wantEmail && normalizeEmail(s.email) === wantEmail) ||
    (wantId && normalizeIdNumber(s.idNumber) === wantId) ||
    (wantPhone && normalizePhone(s.phone) === wantPhone)
  ) ?? null
}
