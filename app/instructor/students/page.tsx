'use client'
import { useState, useEffect, useRef } from 'react'
import Link from 'next/link'
import { format, startOfWeek, addDays, addWeeks, subWeeks } from 'date-fns'
import { he } from 'date-fns/locale'
import PayableItemsPanel, { type PayableLesson, type PendingCharge } from '@/components/PayableItemsPanel'

type PaymentModalData = {
  student: { pricePer20Min: number | null }
  balance: number
  previousPlatformDebt: number
  payableLessons: PayableLesson[]
  pendingCharges: PendingCharge[]
}

type Student = {
  id: string
  name: string
  email: string
  phone: string | null
  isRestricted: boolean
  pricePer20Min: number | null
  idNumber: string | null
  dateOfBirth: string | null
  address: string | null
  manualPriorLessons: number
  manualPriorOtherTeacherLessons: number
  manualPriorPracticalTests: number
  manualPriorInternalTests: number
  manualPriorOtherTeacherPracticalTests: number
  manualPriorOtherTeacherInternalTests: number
  privacyConsentAt: string | null
  lessonCount: number
  debt: number
  balance: number
  missingInvoices?: number
  bookings: { status: string; availability: { startTime: string } }[]
}

type ResetResult = { name: string; email: string; tempPassword: string }
type NewStudentResult = { name: string; email: string; tempPassword: string | null }

// Remembers scroll position and which sections were open, so returning from
// a student's page via the back button lands where you left off instead of
// at the collapsed top of the list.
const UI_STATE_KEY = 'studentsPageUIState'

export default function StudentsPage() {
  const [students, setStudents] = useState<Student[]>([])
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [resettingId, setResettingId] = useState<string | null>(null)
  const [resetResult, setResetResult] = useState<ResetResult | null>(null)
  const [sendingPrivacyReminder, setSendingPrivacyReminder] = useState(false)
  const [search, setSearch] = useState('')
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [editingStudent, setEditingStudent] = useState<Student | null>(null)
  const [editForm, setEditForm] = useState({
    name: '', email: '', phone: '', pricePer20Min: '', idNumber: '', dateOfBirth: '', address: '',
    manualPriorLessons: '', manualPriorOtherTeacherLessons: '',
    manualPriorPracticalTests: '', manualPriorInternalTests: '',
    manualPriorOtherTeacherPracticalTests: '', manualPriorOtherTeacherInternalTests: '',
  })
  const [priorTeacherOpen, setPriorTeacherOpen] = useState(false)
  const [editError, setEditError] = useState('')
  const [savingEdit, setSavingEdit] = useState(false)
  const [weekOffset, setWeekOffset] = useState(1)
  const [showWeeklyCheck, setShowWeeklyCheck] = useState(false)
  const [showStudentList, setShowStudentList] = useState(false)
  const [showInactive, setShowInactive] = useState(false)
  const [inactiveStudents, setInactiveStudents] = useState<Student[] | null>(null)
  const [reactivatingId, setReactivatingId] = useState<string | null>(null)
  const [paymentModal, setPaymentModal] = useState<{ studentId: string; studentName: string; data: PaymentModalData | null; error: string } | null>(null)
  const [addingStudent, setAddingStudent] = useState(false)
  const [addForm, setAddForm] = useState({ name: '', phone: '', email: '' })
  const [addError, setAddError] = useState('')
  const [savingAdd, setSavingAdd] = useState(false)
  const [newStudentResult, setNewStudentResult] = useState<NewStudentResult | null>(null)
  const scrollRestoredRef = useRef(false)

  // Restore which sections were open and what was searched, as soon as we mount
  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(UI_STATE_KEY) || 'null')
      if (saved) {
        if (saved.showWeeklyCheck) setShowWeeklyCheck(true)
        if (saved.showStudentList) setShowStudentList(true)
        if (saved.showInactive) setShowInactive(true)
        if (saved.search) setSearch(saved.search)
      }
    } catch {}
  }, [])

  // Keep the saved state (incl. scroll position) fresh as the page is used.
  // Runs its initial save() as soon as this effect (re-)registers — including
  // right after the mount-restore effect above flips showStudentList etc. back
  // on, at which point we're still sitting at scrollY 0 because the restore-
  // scroll effect below hasn't run yet (it waits on `students` to load). Saving
  // window.scrollY unconditionally at that moment clobbers the real saved
  // position with 0 before it's ever read back — so until restoration has
  // actually happened, keep whatever scrollY is already on disk instead of
  // overwriting it with the pre-restore 0.
  useEffect(() => {
    function save() {
      try {
        const prev = JSON.parse(sessionStorage.getItem(UI_STATE_KEY) || 'null')
        const scrollY = scrollRestoredRef.current ? window.scrollY : (prev?.scrollY ?? window.scrollY)
        sessionStorage.setItem(UI_STATE_KEY, JSON.stringify({ showWeeklyCheck, showStudentList, showInactive, search, scrollY }))
      } catch {}
    }
    save()
    window.addEventListener('scroll', save, { passive: true })
    return () => window.removeEventListener('scroll', save)
  }, [showWeeklyCheck, showStudentList, showInactive, search])

  // Once the list has data to render against, jump back to the saved scroll position
  useEffect(() => {
    if (scrollRestoredRef.current || students.length === 0) return
    scrollRestoredRef.current = true
    try {
      const saved = JSON.parse(sessionStorage.getItem(UI_STATE_KEY) || 'null')
      if (saved?.scrollY) window.scrollTo(0, saved.scrollY)
    } catch {}
  }, [students])

  function openEdit(s: Student) {
    setEditingStudent(s)
    setEditForm({
      name: s.name, email: s.email, phone: s.phone || '',
      pricePer20Min: s.pricePer20Min != null ? String(s.pricePer20Min) : '',
      idNumber: s.idNumber || '',
      dateOfBirth: s.dateOfBirth ? s.dateOfBirth.slice(0, 10) : '',
      address: s.address || '',
      manualPriorLessons: String(s.manualPriorLessons ?? 0),
      manualPriorOtherTeacherLessons: String(s.manualPriorOtherTeacherLessons ?? 0),
      manualPriorPracticalTests: String(s.manualPriorPracticalTests ?? 0),
      manualPriorInternalTests: String(s.manualPriorInternalTests ?? 0),
      manualPriorOtherTeacherPracticalTests: String(s.manualPriorOtherTeacherPracticalTests ?? 0),
      manualPriorOtherTeacherInternalTests: String(s.manualPriorOtherTeacherInternalTests ?? 0),
    })
    // Keep the details visible by default if any were already filled in —
    // never hide existing data behind a collapsed toggle.
    setPriorTeacherOpen(!!(s.manualPriorOtherTeacherLessons || s.manualPriorOtherTeacherPracticalTests || s.manualPriorOtherTeacherInternalTests))
    setEditError('')
  }

  async function saveEdit() {
    if (!editingStudent) return
    setSavingEdit(true)
    setEditError('')
    const res = await fetch(`/api/students/${editingStudent.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: editForm.name, email: editForm.email, phone: editForm.phone,
        pricePer20Min: editForm.pricePer20Min === '' ? null : Number(editForm.pricePer20Min),
        idNumber: editForm.idNumber,
        dateOfBirth: editForm.dateOfBirth || null,
        address: editForm.address,
        manualPriorLessons: editForm.manualPriorLessons === '' ? 0 : Number(editForm.manualPriorLessons),
        manualPriorOtherTeacherLessons: editForm.manualPriorOtherTeacherLessons === '' ? 0 : Number(editForm.manualPriorOtherTeacherLessons),
        manualPriorPracticalTests: editForm.manualPriorPracticalTests === '' ? 0 : Number(editForm.manualPriorPracticalTests),
        manualPriorInternalTests: editForm.manualPriorInternalTests === '' ? 0 : Number(editForm.manualPriorInternalTests),
        manualPriorOtherTeacherPracticalTests: editForm.manualPriorOtherTeacherPracticalTests === '' ? 0 : Number(editForm.manualPriorOtherTeacherPracticalTests),
        manualPriorOtherTeacherInternalTests: editForm.manualPriorOtherTeacherInternalTests === '' ? 0 : Number(editForm.manualPriorOtherTeacherInternalTests),
      }),
    })
    setSavingEdit(false)
    if (res.ok) {
      setEditingStudent(null)
      fetchStudents() // refetch — lessonCount/debt/balance are server-computed
    } else {
      const d = await res.json().catch(() => ({}))
      setEditError(d.error || 'שגיאה בשמירה')
    }
  }

  function openAddStudent() {
    setAddForm({ name: '', phone: '', email: '' })
    setAddError('')
    setAddingStudent(true)
  }

  async function saveAddStudent() {
    if (!addForm.name.trim()) {
      setAddError('שם הוא שדה חובה')
      return
    }
    setSavingAdd(true)
    setAddError('')
    const res = await fetch('/api/students', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: addForm.name, phone: addForm.phone, email: addForm.email }),
    })
    setSavingAdd(false)
    if (res.ok) {
      const data = await res.json()
      setAddingStudent(false)
      setNewStudentResult(data)
      fetchStudents()
    } else {
      const d = await res.json().catch(() => ({}))
      setAddError(d.error || 'שגיאה בהוספת תלמיד')
    }
  }

  async function fetchStudents() {
    const res = await fetch('/api/students')
    const data = await res.json()
    setStudents(data)
  }

  useEffect(() => { fetchStudents() }, [])

  async function openPaymentModal(studentId: string, studentName: string) {
    setPaymentModal({ studentId, studentName, data: null, error: '' })
    try {
      const res = await fetch(`/api/students/${studentId}/payments-panel`)
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        setPaymentModal({ studentId, studentName, data, error: '' })
      } else {
        setPaymentModal({ studentId, studentName, data: null, error: data.error || 'שגיאה בטעינה' })
      }
    } catch {
      setPaymentModal({ studentId, studentName, data: null, error: 'שגיאת רשת — נסה שוב' })
    }
  }

  async function fetchInactive() {
    const res = await fetch('/api/students?archived=1')
    const data = await res.json()
    setInactiveStudents(data)
  }

  useEffect(() => {
    if (showInactive && inactiveStudents === null) fetchInactive()
  }, [showInactive, inactiveStudents])

  async function reactivateStudent(id: string) {
    setReactivatingId(id)
    const res = await fetch(`/api/students/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reactivate: true }),
    })
    setReactivatingId(null)
    if (res.ok) {
      setInactiveStudents(prev => prev?.filter(s => s.id !== id) ?? null)
      fetchStudents()
    }
  }

  async function deletePermanently(id: string, name: string) {
    if (!confirm(`למחוק את החשבון של ${name} לצמיתות?\nלא ניתן לשחזר. אפשרי רק לחשבון בלי שיעורים, תשלומים או מבחנים.`)) return
    const res = await fetch('/api/students', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentId: id, permanent: true }),
    })
    if (res.ok) {
      setInactiveStudents(prev => prev?.filter(s => s.id !== id) ?? null)
    } else {
      alert((await res.json().catch(() => ({}))).error || 'שגיאה')
    }
  }

  async function toggleRestriction(id: string, current: boolean) {
    setTogglingId(id)
    const res = await fetch(`/api/students/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isRestricted: !current }),
    })
    setTogglingId(null)
    if (res.ok) setStudents(prev => prev.map(s => s.id === id ? { ...s, isRestricted: !current } : s))
  }

  async function resetPassword(id: string) {
    setResettingId(id)
    const res = await fetch('/api/students/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentId: id }),
    })
    setResettingId(null)
    if (res.ok) {
      const data = await res.json()
      setResetResult(data)
    }
  }

  async function handleSendPrivacyReminder() {
    const count = students.filter(s => !s.privacyConsentAt).length
    if (count === 0) return
    if (!confirm(`לשלוח תזכורת אישור מדיניות פרטיות ב-${count} תלמידים שטרם אישרו?`)) return
    setSendingPrivacyReminder(true)
    try {
      const res = await fetch('/api/students/privacy-reminder', { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        const skippedMsg = data.skippedNoEmail > 0 ? `\n${data.skippedNoEmail} דולגו — אין להם אימייל אמיתי במערכת.` : ''
        alert(`נשלחה תזכורת ל-${data.sent} תלמידים.${data.failed > 0 ? ` ${data.failed} נכשלו.` : ''}${skippedMsg}`)
      } else {
        alert(data.error || 'שגיאה בשליחת התזכורות')
      }
    } catch {
      alert('שגיאת רשת — נסה שוב')
    } finally {
      setSendingPrivacyReminder(false)
    }
  }

  async function deleteStudent(id: string) {
    setDeletingId(id)
    await fetch('/api/students', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentId: id }),
    })
    setConfirmId(null)
    setDeletingId(null)
    fetchStudents()
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-6 gap-3 flex-wrap">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">תלמידים</h1>
          <div className="flex items-center gap-3 flex-wrap">
            <Link href="/instructor/students/import-legacy" className="text-xs text-gray-400 hover:text-blue-600 hover:underline">
              ייבוא היסטוריה מהפלטפורמה הקודמת
            </Link>
            <Link href="/instructor/year-end-report" className="text-xs text-gray-400 hover:text-blue-600 hover:underline">
              📄 דוח יתרות חייבים וזכאים
            </Link>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button onClick={openAddStudent}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium bg-green-600 text-white hover:bg-green-700 transition">
            ➕ הוספת תלמיד
          </button>
          {students.some(s => !s.privacyConsentAt) && (
            <button onClick={handleSendPrivacyReminder} disabled={sendingPrivacyReminder}
              title="שלח תזכורת אישור מדיניות פרטיות לכל מי שטרם אישר"
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium bg-amber-50 text-amber-700 hover:bg-amber-100 transition disabled:opacity-50">
              {sendingPrivacyReminder ? 'שולח...' : `📧 תזכורת פרטיות (${students.filter(s => !s.privacyConsentAt).length})`}
            </button>
          )}
          <button onClick={() => setShowWeeklyCheck(v => !v)}
            title="מי עוד לא קבע שיעור"
            className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium transition ${
              showWeeklyCheck ? 'bg-blue-600 text-white' : 'bg-blue-50 text-blue-700 hover:bg-blue-100'
            }`}>
            📋 מי לא קבע
          </button>
          <button onClick={() => setShowStudentList(v => !v)}
            title="רשימת תלמידים"
            className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium transition ${
              showStudentList ? 'bg-blue-600 text-white' : 'bg-blue-50 text-blue-700 hover:bg-blue-100'
            }`}>
            👥 רשימת תלמידים
          </button>
          <button onClick={() => setShowInactive(v => !v)}
            title="תלמידים לא פעילים"
            className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium transition ${
              showInactive ? 'bg-gray-700 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
            }`}>
            🚫 לא פעילים
          </button>
          <input
            type="text"
            placeholder="חיפוש לפי שם, אימייל או טלפון..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 w-64"
          />
        </div>
      </div>

      {/* Weekly check — who hasn't booked yet */}
      {showWeeklyCheck && (() => {
        const weekStart = addWeeks(startOfWeek(new Date(), { weekStartsOn: 0 }), weekOffset)
        const weekEnd = addDays(weekStart, 6) // exclusive — covers Sunday through Friday
        const hasBookingThatWeek = (s: Student) => s.bookings.some(b => {
          if (!['PENDING', 'APPROVED'].includes(b.status)) return false
          const t = new Date(b.availability.startTime)
          return t >= weekStart && t < weekEnd
        })
        const notBooked = students.filter(s => !hasBookingThatWeek(s))
        const rangeLabel = `${format(weekStart, 'd/M', { locale: he })}–${format(addDays(weekStart, 5), 'd/M', { locale: he })}`

        return (
          <div className="bg-white rounded-xl shadow p-4 mb-6">
            <div className="flex items-center gap-3 mb-3">
              <h2 className="font-bold text-gray-900">מי עוד לא קבע שיעור</h2>
              <div className="flex items-center gap-1 mr-auto text-sm">
                <button onClick={() => setWeekOffset(w => w - 1)} className="p-1.5 hover:bg-gray-100 rounded">&rarr;</button>
                <span className="font-medium text-gray-600">{rangeLabel}</span>
                <button onClick={() => setWeekOffset(w => w + 1)} className="p-1.5 hover:bg-gray-100 rounded">&larr;</button>
              </div>
            </div>
            {weekOffset === 1 && <p className="text-xs text-gray-400 mb-3">שבוע הבא</p>}

            {students.length === 0 ? (
              <p className="text-sm text-gray-400 py-2">טוען...</p>
            ) : notBooked.length === 0 ? (
              <p className="text-sm text-green-700 py-2">✓ כל התלמידים קבעו שיעור לשבוע הזה</p>
            ) : (
              <div className="space-y-1.5">
                <p className="text-xs text-gray-500 mb-2">{notBooked.length} מתוך {students.length} תלמידים עדיין לא קבעו:</p>
                {notBooked.map(s => {
                  const waPhone = s.phone?.replace(/\D/g, '').replace(/^0/, '972')
                  const waText = encodeURIComponent(`היי ${s.name.trim()}, שמנו לב שעוד לא קבעת שיעור נהיגה לשבוע הבא (${rangeLabel}). רוצה לקבוע? היכנסו למערכת 🚗`)
                  return (
                    <div key={s.id} className="flex items-center justify-between gap-2 px-3 py-2 bg-gray-50 rounded-lg">
                      <span className="text-sm font-medium text-gray-800 truncate">{s.name}</span>
                      {waPhone ? (
                        <a href={`https://wa.me/${waPhone}?text=${waText}`} target="_blank" rel="noreferrer"
                          className="shrink-0 text-xs bg-green-500 text-white px-2.5 py-1 rounded-full hover:bg-green-600 transition">
                          📲 תזכורת
                        </a>
                      ) : (
                        <span className="shrink-0 text-xs text-gray-300">אין טלפון</span>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )
      })()}

      {/* Add student modal */}
      {addingStudent && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl p-6 w-full max-w-sm max-h-[90vh] overflow-y-auto shadow-xl" dir="rtl">
            <h2 className="text-lg font-bold mb-4">➕ הוספת תלמיד</h2>
            <div className="space-y-3 mb-4">
              <div>
                <label className="block text-sm text-gray-500 mb-1">שם *</label>
                <input
                  type="text"
                  value={addForm.name}
                  onChange={e => setAddForm(f => ({ ...f, name: e.target.value }))}
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm text-gray-500 mb-1">טלפון</label>
                <input
                  type="tel"
                  value={addForm.phone}
                  onChange={e => setAddForm(f => ({ ...f, phone: e.target.value }))}
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm text-gray-500 mb-1">אימייל</label>
                <input
                  type="email"
                  value={addForm.email}
                  onChange={e => setAddForm(f => ({ ...f, email: e.target.value }))}
                  placeholder="אם לא ידוע, ניתן להשאיר ריק"
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                />
                <p className="text-xs text-gray-400 mt-1">אם לא תוזן כתובת אימייל, התלמיד/ה לא יוכל/תוכל להתחבר למערכת בעצמו/ה — אפשר להוסיף אימייל בהמשך בעריכת פרטים.</p>
              </div>
            </div>
            {addError && <p className="text-red-600 text-sm mb-3">{addError}</p>}
            <div className="flex gap-2">
              <button onClick={saveAddStudent} disabled={savingAdd}
                className="flex-1 bg-blue-600 text-white py-2 rounded-lg hover:bg-blue-700 transition font-medium disabled:opacity-50">
                {savingAdd ? 'מוסיף...' : 'הוספה'}
              </button>
              <button onClick={() => setAddingStudent(false)}
                className="flex-1 border py-2 rounded-lg hover:bg-gray-50 transition">
                ביטול
              </button>
            </div>
          </div>
        </div>
      )}

      {/* New student result modal */}
      {newStudentResult && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl p-6 w-full max-w-sm shadow-xl" dir="rtl">
            <h2 className="text-lg font-bold mb-1">✅ התלמיד/ה {newStudentResult.name} נוסף/ה</h2>
            {newStudentResult.tempPassword ? (
              <>
                <p className="text-gray-600 text-sm mb-4">שלח/י לתלמיד/ה את פרטי הכניסה:</p>
                <div className="bg-gray-50 rounded-xl p-4 space-y-2 mb-4 text-sm">
                  <div className="flex justify-between items-center">
                    <span className="text-gray-500">אימייל:</span>
                    <span className="font-mono font-semibold select-all">{newStudentResult.email}</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-gray-500">סיסמה זמנית:</span>
                    <span className="font-mono font-bold text-blue-700 text-lg select-all">{newStudentResult.tempPassword}</span>
                  </div>
                </div>
                <p className="text-xs text-gray-500 mb-4">התלמיד/ה יכול/ה להתחבר עם פרטים אלו ולשנות סיסמה בהגדרות.</p>
              </>
            ) : (
              <p className="text-orange-600 text-sm mb-4">⚠ לא הוזנה כתובת אימייל — התלמיד/ה לא יוכל/תוכל להתחבר בעצמו/ה. ניתן להוסיף אימייל ולהפיק סיסמה בהמשך דרך ✏️ עריכת פרטים ← 🔑 איפוס סיסמה.</p>
            )}
            <button onClick={() => setNewStudentResult(null)}
              className="w-full bg-blue-600 text-white py-2 rounded-lg hover:bg-blue-700 transition font-medium">
              סגור
            </button>
          </div>
        </div>
      )}

      {/* Edit student modal */}
      {editingStudent && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl p-6 w-full max-w-sm max-h-[90vh] overflow-y-auto shadow-xl" dir="rtl">
            <h2 className="text-lg font-bold mb-4">✏️ עריכת פרטי תלמיד</h2>
            <div className="space-y-3 mb-4">
              <div>
                <label className="block text-sm text-gray-500 mb-1">שם</label>
                <input
                  type="text"
                  value={editForm.name}
                  onChange={e => setEditForm(f => ({ ...f, name: e.target.value }))}
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm text-gray-500 mb-1">אימייל</label>
                <input
                  type="email"
                  value={editForm.email}
                  onChange={e => setEditForm(f => ({ ...f, email: e.target.value }))}
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm text-gray-500 mb-1">טלפון</label>
                <input
                  type="tel"
                  value={editForm.phone}
                  onChange={e => setEditForm(f => ({ ...f, phone: e.target.value }))}
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm text-gray-500 mb-1">מחיר ל-20 דק׳ (₪)</label>
                <input
                  type="number"
                  min={0}
                  value={editForm.pricePer20Min}
                  onChange={e => setEditForm(f => ({ ...f, pricePer20Min: e.target.value }))}
                  placeholder="לדוגמה: 50"
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm text-gray-500 mb-1">תעודת זהות</label>
                <input
                  type="text"
                  value={editForm.idNumber}
                  onChange={e => setEditForm(f => ({ ...f, idNumber: e.target.value }))}
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm text-gray-500 mb-1">תאריך לידה</label>
                <input
                  type="date"
                  value={editForm.dateOfBirth}
                  onChange={e => setEditForm(f => ({ ...f, dateOfBirth: e.target.value }))}
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm text-gray-500 mb-1">מען (כתובת קבועה)</label>
                <input
                  type="text"
                  value={editForm.address}
                  onChange={e => setEditForm(f => ({ ...f, address: e.target.value }))}
                  placeholder="רחוב, מספר בית, עיר"
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm text-gray-500 mb-1">שיעורים שבוצעו לפני המערכת</label>
                <input
                  type="number"
                  min={0}
                  step={0.25}
                  value={editForm.manualPriorLessons}
                  onChange={e => setEditForm(f => ({ ...f, manualPriorLessons: e.target.value }))}
                  placeholder="0"
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                />
                <p className="text-xs text-gray-400 mt-1">לתלמידים ותיקים — שיעורים שהתבצעו לפני שהתחלתם להשתמש במערכת (בפלטפורמה הקודמת). ניתן להזין גם חצאי ורבעי שיעור (למשל 9.5 או 9.25)</p>
              </div>
              <div>
                <label className="block text-sm text-gray-500 mb-1">טסטים פנימיים שבוצעו לפני המערכת</label>
                <input
                  type="number"
                  min={0}
                  value={editForm.manualPriorInternalTests}
                  onChange={e => setEditForm(f => ({ ...f, manualPriorInternalTests: e.target.value }))}
                  placeholder="0"
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                />
                <p className="text-xs text-gray-400 mt-1">טסטים פנימיים שבוצעו לפני שהתחלתם להשתמש במערכת</p>
              </div>
              <div>
                <label className="block text-sm text-gray-500 mb-1">מבחנים מעשיים שבוצעו לפני המערכת</label>
                <input
                  type="number"
                  min={0}
                  value={editForm.manualPriorPracticalTests}
                  onChange={e => setEditForm(f => ({ ...f, manualPriorPracticalTests: e.target.value }))}
                  placeholder="0"
                  className="w-full border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                />
                <p className="text-xs text-gray-400 mt-1">מבחנים מעשיים שבוצעו לפני שהתחלתם להשתמש במערכת</p>
              </div>
              <div>
                {!priorTeacherOpen ? (
                  <button type="button" onClick={() => setPriorTeacherOpen(true)}
                    className="w-full text-sm bg-blue-50 text-blue-700 py-2 rounded-lg hover:bg-blue-100 transition">
                    למדה בעבר אצל מורה אחר
                  </button>
                ) : (
                  <div className="border rounded-lg p-3 bg-gray-50">
                    <div className="flex items-center justify-between mb-2">
                      <p className="text-sm font-medium text-gray-700">למדה בעבר אצל מורה אחר</p>
                      <button type="button" onClick={() => setPriorTeacherOpen(false)}
                        className="text-xs text-gray-400 hover:text-gray-600">סגירה</button>
                    </div>
                    <div className="space-y-2">
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">כמות שיעורים</label>
                        <input
                          type="number"
                          min={0}
                          step={0.25}
                          value={editForm.manualPriorOtherTeacherLessons}
                          onChange={e => setEditForm(f => ({ ...f, manualPriorOtherTeacherLessons: e.target.value }))}
                          placeholder="0"
                          className="w-full border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 bg-white"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">כמות טסטים פנימיים</label>
                        <input
                          type="number"
                          min={0}
                          value={editForm.manualPriorOtherTeacherInternalTests}
                          onChange={e => setEditForm(f => ({ ...f, manualPriorOtherTeacherInternalTests: e.target.value }))}
                          placeholder="0"
                          className="w-full border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 bg-white"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-500 mb-1">כמות מבחנים מעשיים</label>
                        <input
                          type="number"
                          min={0}
                          value={editForm.manualPriorOtherTeacherPracticalTests}
                          onChange={e => setEditForm(f => ({ ...f, manualPriorOtherTeacherPracticalTests: e.target.value }))}
                          placeholder="0"
                          className="w-full border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 bg-white"
                        />
                      </div>
                    </div>
                    <p className="text-xs text-gray-400 mt-2">הכמויות האלה ייספרו יחד עם השיעורים/הטסטים שבוצעו במערכת, בדוח ובכרטיס התלמיד — בנוסף למה שהוזן למעלה, לא במקומו.</p>
                  </div>
                )}
              </div>
            </div>
            {editError && <p className="text-red-600 text-sm mb-3">{editError}</p>}
            <div className="flex gap-2">
              <button onClick={saveEdit} disabled={savingEdit}
                className="flex-1 bg-blue-600 text-white py-2 rounded-lg hover:bg-blue-700 transition font-medium disabled:opacity-50">
                {savingEdit ? 'שומר...' : 'שמירה'}
              </button>
              <button onClick={() => setEditingStudent(null)}
                className="flex-1 border py-2 rounded-lg hover:bg-gray-50 transition">
                ביטול
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Password reset result modal */}
      {resetResult && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl p-6 w-full max-w-sm shadow-xl" dir="rtl">
            <h2 className="text-lg font-bold mb-1">✅ סיסמה אופסה</h2>
            <p className="text-gray-600 text-sm mb-4">שלח/י לתלמיד {resetResult.name} את פרטי הכניסה:</p>
            <div className="bg-gray-50 rounded-xl p-4 space-y-2 mb-4 text-sm">
              <div className="flex justify-between items-center">
                <span className="text-gray-500">אימייל:</span>
                <span className="font-mono font-semibold select-all">{resetResult.email}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-gray-500">סיסמה זמנית:</span>
                <span className="font-mono font-bold text-blue-700 text-lg select-all">{resetResult.tempPassword}</span>
              </div>
            </div>
            {resetResult.email.includes('@placeholder') ? (
              <p className="text-xs text-orange-600 mb-4">⚠ לתלמיד זה אין אימייל רשמי — שתף את הסיסמה ישירות</p>
            ) : (
              <p className="text-xs text-gray-500 mb-4">התלמיד יכול להתחבר עם פרטים אלו ולשנות סיסמה בהגדרות.</p>
            )}
            <button onClick={() => setResetResult(null)}
              className="w-full bg-blue-600 text-white py-2 rounded-lg hover:bg-blue-700 transition font-medium">
              סגור
            </button>
          </div>
        </div>
      )}

      {/* Payment modal — same "שיעורים עם יתרה לתשלום" flow as the calendar's payments modal */}
      {paymentModal && (
        <div className="fixed inset-0 bg-black/50 flex items-end sm:items-center justify-center z-50 p-4" onClick={() => setPaymentModal(null)}>
          <div className="bg-white rounded-xl p-5 w-full max-w-lg max-h-[90vh] overflow-y-auto" dir="rtl" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <p className="font-bold text-lg">{paymentModal.studentName}</p>
              <button onClick={() => setPaymentModal(null)} className="text-gray-400 hover:text-gray-600 text-sm">סגור ✕</button>
            </div>
            {paymentModal.error ? (
              <p className="text-red-600 text-sm">{paymentModal.error}</p>
            ) : !paymentModal.data ? (
              <p className="text-gray-400 text-sm">טוען...</p>
            ) : (
              <PayableItemsPanel
                studentId={paymentModal.studentId}
                pricePer20Min={paymentModal.data.student.pricePer20Min}
                payableLessons={paymentModal.data.payableLessons}
                pendingCharges={paymentModal.data.pendingCharges}
                initialPreviousPlatformDebt={paymentModal.data.previousPlatformDebt}
                initialBalance={paymentModal.data.balance}
                onPaid={fetchStudents}
              />
            )}
          </div>
        </div>
      )}

      {(showStudentList || search.trim().length > 0) && (() => {
        const q = search.trim().toLowerCase()
        const filtered = q
          ? students.filter(s =>
              s.name.toLowerCase().includes(q) ||
              s.email.toLowerCase().includes(q) ||
              (s.phone || '').includes(q)
            )
          : students
        if (filtered.length === 0) return (
          <div className="bg-white rounded-xl shadow p-8 text-center text-gray-500">
            {q ? `לא נמצאו תלמידים עבור "${search}"` : 'אין תלמידים רשומים עדיין'}
          </div>
        )
        return (
        <div className="space-y-3">
          {filtered.map(s => {
            return (
              <div key={s.id} className="bg-white rounded-xl shadow p-4">
                <div className="flex items-start justify-between gap-3">
                  {/* Student info */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-3 flex-wrap">
                      <p className="font-semibold text-gray-900 text-base">{s.name}</p>
                      <span className="flex items-baseline gap-1 text-blue-700">
                        <span className="text-2xl font-bold leading-none">{s.lessonCount}</span>
                        <span className="text-xs text-blue-500">שיעורים</span>
                      </span>
                      {s.debt > 0 && (
                        <span className="bg-red-100 text-red-700 px-2 py-0.5 rounded-full text-xs font-medium">
                          חוב: ₪{s.debt}
                        </span>
                      )}
                      {s.debt > 0 && s.phone && (
                        <a href={`https://wa.me/${s.phone.replace(/\D/g, '').replace(/^0/, '972')}?text=${encodeURIComponent(
                          `שלום ${s.name.trim()},\nרציתי להזכיר שיש יתרת חוב של ₪${s.debt} על שיעורי הנהיגה.\nתודה רבה, אלכס לוין 🚗`
                        )}`} target="_blank" rel="noreferrer"
                          title="שליחת תזכורת חוב בוואטסאפ"
                          className="bg-green-500 text-white px-2.5 py-0.5 rounded-full text-xs hover:bg-green-600 transition">
                          📲 תזכורת חוב
                        </a>
                      )}
                      {(s.missingInvoices ?? 0) > 0 && (
                        <a href={`/instructor/students/${s.id}`}
                          title="יש תשלומים שלא הונפקה עבורם חשבונית — לחצי לפתיחת התלמיד ולחצי 'נסה שוב' בטבלת החשבוניות"
                          className="bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full text-xs font-medium hover:bg-amber-200 transition">
                          🧾 {s.missingInvoices === 1 ? 'חשבונית חסרה' : `${s.missingInvoices} חשבוניות חסרות`}
                        </a>
                      )}
                      {s.balance > 0 && (
                        <span className="bg-green-100 text-green-700 px-2 py-0.5 rounded-full text-xs font-medium">
                          יתרה: ₪{s.balance}
                        </span>
                      )}
                      {!s.privacyConsentAt && (
                        <span title="התלמיד/ה עוד לא אישר/ה את מדיניות הפרטיות — יתבקש/תתבקש לאשר בכניסה הבאה"
                          className="bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full text-xs font-medium">
                          ⚠ טרם אישר/ה פרטיות
                        </span>
                      )}
                    </div>
                    <p className="text-sm text-gray-500 truncate mt-1">{s.email}</p>
                    {s.phone && (
                      <a href={`tel:${s.phone}`} className="text-sm text-blue-600 hover:underline block">
                        📞 {s.phone}
                      </a>
                    )}
                    <button
                      onClick={() => toggleRestriction(s.id, s.isRestricted)}
                      disabled={togglingId === s.id}
                      title={s.isRestricted ? 'הגבלת שעות פעילה — לחץ להסרה' : 'ללא הגבלת שעות — לחץ להפעלה'}
                      className={`inline-block mt-1 px-2 py-0.5 rounded-full text-xs transition disabled:opacity-50 ${
                        s.isRestricted
                          ? 'bg-amber-100 text-amber-700 hover:bg-amber-200'
                          : 'bg-gray-100 text-gray-400 hover:bg-gray-200'
                      }`}>
                      {s.isRestricted ? '⏰ מוגבל שעות' : '⏰'}
                    </button>
                  </div>

                  {/* Actions */}
                  <div className="flex flex-col gap-2 shrink-0">
                    <Link href={`/instructor/students/${s.id}`}
                      className="text-sm text-center bg-blue-50 text-blue-700 px-3 py-1.5 rounded-lg hover:bg-blue-100 transition">
                      היסטוריה
                    </Link>
                    <button onClick={() => openPaymentModal(s.id, s.name)}
                      className="text-sm text-center bg-green-50 text-green-700 px-3 py-1.5 rounded-lg hover:bg-green-100 transition">
                      💰 תשלום
                    </button>
                    <button onClick={() => openEdit(s)}
                      className="text-sm text-center bg-gray-50 text-gray-700 px-3 py-1.5 rounded-lg hover:bg-gray-100 transition">
                      ✏️ עריכת פרטים
                    </button>
                    <button onClick={() => resetPassword(s.id)} disabled={resettingId === s.id}
                      className="text-sm bg-yellow-50 text-yellow-700 px-3 py-1.5 rounded-lg hover:bg-yellow-100 transition disabled:opacity-50">
                      {resettingId === s.id ? '...' : '🔑 איפוס סיסמה'}
                    </button>
                    <Link href={`/instructor/students/${s.id}/card`}
                      className="text-sm text-center bg-gray-50 text-gray-700 px-3 py-1.5 rounded-lg hover:bg-gray-100 transition">
                      🖨️ כרטיס תלמיד
                    </Link>
                    <Link href={`/instructor/students/${s.id}/study-stages`}
                      className="text-sm text-center bg-gray-50 text-gray-700 px-3 py-1.5 rounded-lg hover:bg-gray-100 transition">
                      📋 שלבי לימוד
                    </Link>

                    {confirmId === s.id ? (
                      <div className="flex gap-1.5">
                        <button onClick={() => deleteStudent(s.id)} disabled={deletingId === s.id}
                          className="flex-1 text-xs bg-red-600 text-white px-2 py-1.5 rounded-lg hover:bg-red-700 disabled:opacity-50 transition">
                          {deletingId === s.id ? '...' : 'מחק'}
                        </button>
                        <button onClick={() => setConfirmId(null)}
                          className="flex-1 text-xs border px-2 py-1.5 rounded-lg hover:bg-gray-50 transition">
                          ביטול
                        </button>
                      </div>
                    ) : (
                      <button onClick={() => setConfirmId(s.id)}
                        className="text-sm text-center bg-red-50 text-red-600 px-3 py-1.5 rounded-lg hover:bg-red-100 transition">
                        מחיקה
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
        )
      })()}

      {/* Inactive students — archived once they passed their practical test (or
          were manually removed) — kept read-only here with full access to
          their history/report, since their lessons/payments stay in the system */}
      {showInactive && (
        <div className="mt-6">
          <h2 className="font-bold text-gray-700 mb-3">תלמידים לא פעילים</h2>
          {inactiveStudents === null ? (
            <p className="text-sm text-gray-400 py-2">טוען...</p>
          ) : inactiveStudents.length === 0 ? (
            <div className="bg-white rounded-xl shadow p-8 text-center text-gray-500">אין תלמידים לא פעילים</div>
          ) : (
            <div className="space-y-3">
              {inactiveStudents.map(s => (
                <div key={s.id} className="bg-gray-50 rounded-xl shadow-sm p-4 border border-gray-200">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-3 flex-wrap">
                        <p className="font-semibold text-gray-700 text-base">{s.name}</p>
                        <span className="flex items-baseline gap-1 text-gray-500">
                          <span className="text-2xl font-bold leading-none">{s.lessonCount}</span>
                          <span className="text-xs">שיעורים</span>
                        </span>
                      </div>
                      <p className="text-sm text-gray-400 truncate mt-1">{s.email}</p>
                      {s.phone && <p className="text-sm text-gray-400">📞 {s.phone}</p>}
                    </div>
                    <div className="flex flex-col gap-2 shrink-0">
                      <Link href={`/instructor/students/${s.id}`}
                        className="text-sm text-center bg-blue-50 text-blue-700 px-3 py-1.5 rounded-lg hover:bg-blue-100 transition">
                        היסטוריה
                      </Link>
                      <Link href={`/instructor/students/${s.id}/card`}
                        className="text-sm text-center bg-gray-100 text-gray-700 px-3 py-1.5 rounded-lg hover:bg-gray-200 transition">
                        🖨️ כרטיס תלמיד
                      </Link>
                      <Link href={`/instructor/students/${s.id}/study-stages`}
                        className="text-sm text-center bg-gray-100 text-gray-700 px-3 py-1.5 rounded-lg hover:bg-gray-200 transition">
                        📋 שלבי לימוד
                      </Link>
                      <button onClick={() => reactivateStudent(s.id)} disabled={reactivatingId === s.id}
                        className="text-sm bg-green-50 text-green-700 px-3 py-1.5 rounded-lg hover:bg-green-100 transition disabled:opacity-50">
                        {reactivatingId === s.id ? '...' : '↩️ הפעל מחדש'}
                      </button>
                      <button onClick={() => deletePermanently(s.id, s.name)}
                        className="text-sm bg-red-50 text-red-600 px-3 py-1.5 rounded-lg hover:bg-red-100 transition">
                        🗑 מחק לצמיתות
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
