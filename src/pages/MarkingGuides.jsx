import { useState, useEffect, useRef } from 'react'
import { Sparkles, Plus, Trash2, ArrowLeft, FileUp, Loader2, AlertTriangle, Check } from 'lucide-react'
import Topbar from '../components/Topbar.jsx'
import { PrimaryButton, SecondaryButton } from '../components/ui.jsx'
import { useAuth } from '../context/AuthContext.jsx'
import { api } from '../lib/api.js'
import { sumMarks, warningText, missingAnswers, bestTotal, cleanCountBest, countBestFrom, pointsTotalText, checkGuideTotals, studentMax, cleanAnswerRule } from '../lib/points.js'
import FixTotalsDialog from '../components/FixTotalsDialog.jsx'
import NewSessionDialog from '../components/NewSessionDialog.jsx'
import { SourceFileRow, SourceViewer, ReplaceDialog } from '../components/SourceFiles.jsx'
import { useNavigate, useSearchParams } from 'react-router-dom'

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:4000'

function letterLabel(index) {
  let n = index
  let label = ''
  do {
    label = String.fromCharCode(97 + (n % 26)) + label
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return label
}

function romanLabel(index) {
  const numerals = [[10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]
  let n = index + 1
  let out = ''
  for (const [v, r] of numerals) while (n >= v) { out += r; n -= v }
  return out
}

// A part keeps the label it was read with (3 i, 3 ii). New parts follow
// the style already in use: roman numerals if the guide uses them, else letters.
function partLabel(group, index) {
  const own = group.parts[index]?.subLabel
  if (own) return own
  // "ii" or later is roman; "i" alone could be either, so it needs company.
  const roman = group.parts.some((p) => /^(ii|iii|iv|vi|vii|viii|ix|x)$/.test(p.subLabel || ''))
  return roman ? romanLabel(index) : letterLabel(index)
}

function pointsFrom(steps) {
  return Array.isArray(steps)
    ? steps.map((s) => ({ id: Date.now() + Math.random(), description: s.description || '', marks: s.marks || 0, note: s.note || '', diagram: s.diagram || '' }))
    : []
}

// Files kept on a saved guide. Guides saved before files were kept only
// have the question paper's link, so that is shown on its own.
function sourcesOf(guide) {
  const saved = guide?.sourceFiles || {}
  const legacyPaper = guide?.questionPaperUrl
    ? { url: guide.questionPaperUrl, mimeType: guide.questionPaperMimeType, name: 'Question paper', text: '', uploadedAt: guide.createdAt }
    : null
  return { questionPaper: saved.questionPaper || legacyPaper, guide: saved.guide || null }
}

// A file as kept on the guide, from what /api/guides/parse returned.
function sourceFromParse(data, file) {
  if (!data.documentUrl) return null
  return {
    url: data.documentUrl,
    mimeType: data.documentMimeType || file.type || null,
    name: data.fileName || file.name,
    text: data.text ?? data.previewText ?? '',
    scanned: data.ocrPages > 0,
    uploadedAt: new Date().toISOString(),
  }
}

const WORD_SHAPES_MSG = 'Diagrams drawn with Word shapes were not read. Upload the guide as PDF to include them.'
const plural = (n, word) => `${n} ${word}${n !== 1 ? 's' : ''}`
const figuresNote = (n, tables = 0) =>
  [n ? ` ${plural(n, 'diagram')} read.` : '', tables ? ` ${plural(tables, 'table')} read.` : ''].join('')
// Pages the vision model could not look at, so their tables and drawings
// may be missing or out of order.
const uncheckedNote = (n) => (n ? `${n === 1 ? '1 page was' : `${n} pages were`} not checked for tables and diagrams. Upload again to retry.` : '')


const blankPart = () => ({
  id: Date.now() + Math.random(),
  questionId: null,
  text: '',
  modelAnswer: '',
  keywords: '',
  marks: 0,
  assignedMarkerId: '',
  isCalculationHeavy: false,
  subLabel: null,
  steps: [],
  countBest: '',
})

const blankStep = () => ({ id: Date.now() + Math.random(), description: '', marks: 0, note: '', diagram: '' })

const blankGroup = (number) => ({
  id: Date.now() + Math.random(),
  number: String(number),
  total: '',
  parts: [blankPart()],
})

// The editor's questions as the server takes them: one entry per part.
// Drafts keep parts with no text yet.
function flatQuestions(groups, isDraft) {
  return groups.flatMap((g) =>
    g.parts
      .map((p, i) => ({ p, label: g.parts.length > 1 ? partLabel(g, i) : null }))
      .filter(({ p }) => isDraft || p.text.trim())
      .map(({ p, label }) => ({
        number: g.number,
        subLabel: label,
        questionTotal: g.total === '' ? null : Number(g.total) || null,
        text: p.text,
        modelAnswer: p.modelAnswer,
        keywords: p.keywords,
        maxMarks: p.marks,
        isCalculationHeavy: p.isCalculationHeavy,
        steps: p.steps
          .filter((s) => s.description.trim())
          .map((s) => ({ description: s.description, marks: Number(s.marks) || 0, note: s.note || null, diagram: s.diagram?.trim() || null })),
        countBest: cleanCountBest(p.countBest, p.steps.filter((s) => s.description.trim()).length),
      }))
  )
}

// Puts Fix all's suggested marks back into the editor: part marks and the
// marks of each written point, matched by question number and part.
function applyFixedMarks(groups, fixed) {
  return groups.map((g) => ({
    ...g,
    parts: g.parts.map((p, i) => {
      const label = g.parts.length > 1 ? partLabel(g, i) : null
      const q = fixed.find((x) => String(x.number) === String(g.number) && (x.subLabel || null) === label)
      if (!q) return p
      let k = 0
      const steps = p.steps.map((s) => {
        if (!s.description.trim()) return s
        const next = q.steps?.[k++]
        return next ? { ...s, marks: next.marks } : s
      })
      return { ...p, marks: q.maxMarks, steps }
    }),
  }))
}

// Answer rule as the editor holds it: compulsory as typed ("1" or "1, 2"),
// any as typed.
function ruleFromInputs(compulsory, any) {
  return cleanAnswerRule({ compulsory, any })
}

function groupsFromQuestions(questions) {
  const byNumber = {}
  questions.forEach((q) => {
    if (!byNumber[q.number]) byNumber[q.number] = []
    byNumber[q.number].push(q)
  })
  const numbers = Object.keys(byNumber).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  return numbers.map((number) => ({
    id: Date.now() + Math.random(),
    number,
    total: byNumber[number].find((q) => q.questionTotal)?.questionTotal ?? '',
    parts: byNumber[number]
      .sort((a, b) => a.order - b.order)
      .map((q) => ({
        id: Date.now() + Math.random(),
        questionId: q.id || null,
        text: q.text,
        modelAnswer: q.modelAnswer,
        keywords: q.keywords,
        marks: q.maxMarks,
        assignedMarkerId: q.assignedMarkerId || '',
        isCalculationHeavy: q.isCalculationHeavy || false,
        subLabel: q.subLabel || null,
        steps: pointsFrom(q.steps),
        countBest: countOf(q, q.steps),
      })),
  }))
}

// Best N of the points count ("any five" questions): the saved setting, or
// read from the question's text when there is none (guides saved before
// the setting existed, and guides just read from a file).
function countOf(q, steps) {
  const n = Array.isArray(steps) ? steps.length : 0
  return cleanCountBest(q.countBest, n) ?? countBestFrom(q.text, n) ?? ''
}

export default function MarkingGuides() {
  const { token, user } = useAuth()

  const [stage, setStage] = useState('choose')
  const [sessions, setSessions] = useState([])
  const [chosenSessionId, setChosenSessionId] = useState(localStorage.getItem('scriptmark_active_session') || '')
  const [showNewSessionForm, setShowNewSessionForm] = useState(false)
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const [joinCodeInput, setJoinCodeInput] = useState('')
  const [joiningSession, setJoiningSession] = useState(false)
  const [showBrowse, setShowBrowse] = useState(false)
  const [browsableSessions, setBrowsableSessions] = useState([])
  const [loadingBrowsable, setLoadingBrowsable] = useState(false)
  const [requestingId, setRequestingId] = useState(null)
  const [requestSentIds, setRequestSentIds] = useState([])
  const [inviteEmail, setInviteEmail] = useState('')
  const [invitingEmail, setInvitingEmail] = useState(false)
  const [inviteSent, setInviteSent] = useState(false)
  const [currentSession, setCurrentSession] = useState(null)
  const [loadingSession, setLoadingSession] = useState(false)

  const [currentGuideId, setCurrentGuideId] = useState(null)
  const [title, setTitle] = useState('')
  const [groups, setGroups] = useState([blankGroup(1), blankGroup(2)])
  const [recentGuides, setRecentGuides] = useState([])
  const [loadingGuides, setLoadingGuides] = useState(true)
  const [showAllGuides, setShowAllGuides] = useState(false)
  // false, or 'draft' / 'publish' while that button's save is running, so
  // only the clicked button shows progress.
  const [saving, setSaving] = useState(false)
  // True right after a draft save; cleared by the next edit so the button
  // goes back to Save Draft once there is something new to save.
  const [draftSaved, setDraftSaved] = useState(false)
  // True right after a publish; cleared by the next edit.
  const [published, setPublished] = useState(false)
  const lastSavedRef = useRef(null)
  const [error, setError] = useState('')
  const [successMsg, setSuccessMsg] = useState('')
  // Guide arithmetic problems from the server: points vs part, parts vs total.
  // Exam total and answer rule ("Q1 + any 3"), read from the paper and
  // guide when uploaded, changeable here.
  const [examTotal, setExamTotal] = useState('')
  const [ruleCompulsory, setRuleCompulsory] = useState('')
  const [ruleAny, setRuleAny] = useState('')
  const [fixing, setFixing] = useState(false)
  const [fixPreview, setFixPreview] = useState(null) // { questions, changes }
  const [remarkOffer, setRemarkOffer] = useState(null) // questions changed after scripts were marked
  const [remarking, setRemarking] = useState(false)
  const [autoGenerateOnParse, setAutoGenerateOnParse] = useState(false)
  const [generatingAnswers, setGeneratingAnswers] = useState(false)
  const [pendingAutoGenerate, setPendingAutoGenerate] = useState(false)
  // The question paper and marking guide files, kept on the guide with the
  // text read from each: { questionPaper, guide } (see SourceFiles.jsx).
  const [sources, setSources] = useState({ questionPaper: null, guide: null })
  const [viewer, setViewer] = useState(null) // { kind, mode: 'file' | 'text', text?, loading? }
  const [replaceAsk, setReplaceAsk] = useState(null) // kind waiting for Replace to be confirmed
  const paperInputRef = useRef(null)
  const guideInputRef = useRef(null)
  const [dragOverPaper, setDragOverPaper] = useState(false)
  const [parsingPaper, setParsingPaper] = useState(false)
  const [dragOverGuide, setDragOverGuide] = useState(false)
  const [parsingGuideDoc, setParsingGuideDoc] = useState(false)

  // Checked as the lecturer types, not only after saving.
  const liveQuestions = flatQuestions(groups, true)
  const liveWarnings = checkGuideTotals(liveQuestions)
  const answerRule = ruleFromInputs(ruleCompulsory, ruleAny)
  // What one student can score under the answer rule.
  const totalMarks = studentMax(liveQuestions, answerRule)
  const examTotalNum = Number(examTotal) > 0 ? Number(examTotal) : null
  const marksMatch = liveWarnings.length === 0 && (examTotalNum == null || Math.abs(totalMarks - examTotalNum) < 0.005)
  const totalQuestionCount = groups.reduce((sum, g) => sum + g.parts.length, 0)

  useEffect(() => {
    loadSessions()
    loadGuides()
  }, [])

  // A session just created from the dashboard or sidebar arrives as
  // ?session=id and opens straight on its guide.
  useEffect(() => {
    const id = searchParams.get('session')
    if (!id) return
    setSearchParams({}, { replace: true })
    enterSession({ id })
  }, [searchParams])

  async function loadSessions() {
    try {
      const data = await api.getSessions(token)
      setSessions(data)
    } catch (err) {
      console.error(err)
    }
  }

  async function loadGuides() {
    setLoadingGuides(true)
    try {
      const guides = await api.getGuides(token)
      setRecentGuides(guides)
    } catch (err) {
      console.error(err)
    } finally {
      setLoadingGuides(false)
    }
  }

  function resetGuideForm() {
    setCurrentGuideId(null)
    setTitle('')
    setGroups([blankGroup(1), blankGroup(2)])
    setSources({ questionPaper: null, guide: null })
    setExamRules(null, null)
  }

  function setExamRules(total, rule) {
    setExamTotal(total ?? '')
    setRuleCompulsory(rule ? rule.compulsory.join(', ') : '')
    setRuleAny(rule ? String(rule.any) : '')
  }

  function loadGuideForEditing(guide) {
    setCurrentGuideId(guide.id)
    setTitle(guide.title)
    setGroups(groupsFromQuestions(guide.questions))
    setSources(sourcesOf(guide))
    setExamRules(guide.examTotal, guide.answerRule)
    setStage('edit')
    setError('')
    setSuccessMsg('')
  }

  // A recent guide opens the session that uses it, so the lecturer lands
  // back in that session with its guide. A guide no session uses yet opens
  // in the current session, and saving it attaches it there.
  async function openRecentGuide(guide) {
    const linked = guide.sessions?.[0]
    if (linked && linked.id !== currentSession?.id) await enterSession(linked)
    else loadGuideForEditing(guide)
    document.getElementById('guide-title')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  async function enterSession(session) {
    setLoadingSession(true)
    setError('')
    try {
      const full = await api.getSession(session.id, token)
      setCurrentSession(full)
      localStorage.setItem('scriptmark_active_session', full.id)
      localStorage.setItem('scriptmark_active_session_title', full.title)

      if (full.guide) {
        loadGuideForEditing(full.guide)
      } else {
        resetGuideForm()
        setTitle(full.title)
        setStage('edit')
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setLoadingSession(false)
    }
  }

  async function handleContinueSession() {
    const session = sessions.find((s) => s.id === chosenSessionId)
    if (!session) {
      setError('Choose a session from the list first.')
      return
    }
    enterSession(session)
  }

  async function handleJoinSession() {
    if (!joinCodeInput.trim()) {
      setError('Enter the join code a Coordinator shared with you.')
      return
    }
    setJoiningSession(true)
    setError('')
    try {
      const session = await api.joinSession(joinCodeInput.trim(), token)
      // A marker who joined works from the session itself; the guide belongs
      // to the Coordinator.
      localStorage.setItem('scriptmark_active_session', session.id)
      localStorage.setItem('scriptmark_active_session_title', session.title)
      navigate(`/sessions/${session.id}/claim-questions`)
    } catch (err) {
      setError(err.message)
      setJoiningSession(false)
    }
  }

  async function toggleBrowse() {
    const next = !showBrowse
    setShowBrowse(next)
    if (next && browsableSessions.length === 0) {
      setLoadingBrowsable(true)
      try {
        const sessions = await api.getBrowsableSessions(token)
        setBrowsableSessions(sessions)
      } catch (err) {
        setError(err.message)
      } finally {
        setLoadingBrowsable(false)
      }
    }
  }

  async function handleRequestAccess(sessionId) {
    setRequestingId(sessionId)
    setError('')
    try {
      await api.requestAccess(sessionId, token)
      setRequestSentIds((prev) => [...prev, sessionId])
    } catch (err) {
      setError(err.message)
    } finally {
      setRequestingId(null)
    }
  }

  async function handleInviteByEmail() {
    if (!inviteEmail.trim() || !currentSession) return
    setInvitingEmail(true)
    setError('')
    try {
      await api.inviteByEmail(currentSession.id, inviteEmail.trim(), token)
      setInviteEmail('')
      setInviteSent(true)
      setTimeout(() => setInviteSent(false), 4000)
    } catch (err) {
      setError(err.message)
    } finally {
      setInvitingEmail(false)
    }
  }

  async function handleSessionCreated(session) {
    setShowNewSessionForm(false)
    await loadSessions()
    enterSession(session)
  }

  function addGroup() {
    setGroups((gs) => [...gs, blankGroup(gs.length + 1)])
  }

  function removeGroup(groupId) {
    setGroups((gs) => gs.filter((g) => g.id !== groupId))
  }

  function updateGroupTotal(groupId, value) {
    setGroups((gs) => gs.map((g) => (g.id === groupId ? { ...g, total: value } : g)))
  }

  function updateGroupNumber(groupId, value) {
    setGroups((gs) => gs.map((g) => (g.id === groupId ? { ...g, number: value } : g)))
  }

  function addPart(groupId) {
    setGroups((gs) => gs.map((g) => (g.id === groupId ? { ...g, parts: [...g.parts, blankPart()] } : g)))
  }

  function removePart(groupId, partId) {
    setGroups((gs) =>
      gs.map((g) => (g.id === groupId ? { ...g, parts: g.parts.filter((p) => p.id !== partId) } : g))
    )
  }

  function updatePart(groupId, partId, field, value) {
    setGroups((gs) =>
      gs.map((g) =>
        g.id === groupId
          ? { ...g, parts: g.parts.map((p) => (p.id === partId ? { ...p, [field]: value } : p)) }
          : g
      )
    )
  }

  function addStep(groupId, partId) {
    setGroups((gs) =>
      gs.map((g) =>
        g.id === groupId
          ? {
              ...g,
              parts: g.parts.map((p) => (p.id === partId ? { ...p, steps: [...p.steps, blankStep()] } : p)),
            }
          : g
      )
    )
  }

  function removeStep(groupId, partId, stepId) {
    setGroups((gs) =>
      gs.map((g) =>
        g.id === groupId
          ? {
              ...g,
              parts: g.parts.map((p) =>
                p.id === partId ? { ...p, steps: p.steps.filter((s) => s.id !== stepId) } : p
              ),
            }
          : g
      )
    )
  }

  function updateStep(groupId, partId, stepId, field, value) {
    setGroups((gs) =>
      gs.map((g) =>
        g.id === groupId
          ? {
              ...g,
              parts: g.parts.map((p) =>
                p.id === partId
                  ? { ...p, steps: p.steps.map((s) => (s.id === stepId ? { ...s, [field]: value } : s)) }
                  : p
              ),
            }
          : g
      )
    )
  }

  // Matches incoming parsed questions onto the groups already in the editor,
  // by question number (and position within it for subparts), and only
  // fills in whatever's missing rather than replacing everything. Used when
  // the question paper and answer scheme are two separate uploaded files.
  function mergeQuestionsIntoGroups(newQuestions) {
    const incomingByNumber = {}
    newQuestions.forEach((q) => {
      if (!incomingByNumber[q.number]) incomingByNumber[q.number] = []
      incomingByNumber[q.number].push(q)
    })

    setGroups((prevGroups) => {
      const nextGroups = prevGroups.map((g) => ({ ...g, parts: [...g.parts] }))
      const matchedNumbers = new Set()

      nextGroups.forEach((g) => {
        const incoming = incomingByNumber[g.number]
        if (!incoming) return
        matchedNumbers.add(g.number)

        g.parts = g.parts.map((p, i) => {
          const match = incoming[i]
          if (!match) return p
          return {
            ...p,
            text: p.text.trim() ? p.text : match.text || p.text,
            modelAnswer: match.modelAnswer?.trim() ? match.modelAnswer : p.modelAnswer,
            keywords: match.keywords?.trim() ? match.keywords : p.keywords,
            marks: p.marks || match.maxMarks || 0,
            isCalculationHeavy: p.isCalculationHeavy || match.isCalculationHeavy || false,
            subLabel: p.subLabel || match.subLabel || null,
            steps: p.steps.length ? p.steps : pointsFrom(match.steps),
            countBest: p.steps.length
              ? p.countBest
              : countOf({ countBest: match.countBest, text: p.text.trim() ? p.text : match.text }, match.steps),
          }
        })
        if (!g.total) g.total = incoming.find((q) => q.questionTotal)?.questionTotal ?? ''

        // The answer scheme had more subparts than the question paper did
        // for this number, append the extras rather than dropping them.
        for (let i = g.parts.length; i < incoming.length; i++) {
          g.parts.push({
            id: Date.now() + Math.random(),
            questionId: null,
            text: incoming[i].text || '',
            modelAnswer: incoming[i].modelAnswer || '',
            keywords: incoming[i].keywords || '',
            marks: incoming[i].maxMarks || 0,
            assignedMarkerId: '',
            isCalculationHeavy: incoming[i].isCalculationHeavy || false,
            subLabel: incoming[i].subLabel || null,
            steps: pointsFrom(incoming[i].steps),
            countBest: countOf(incoming[i], incoming[i].steps),
          })
        }
      })

      // Any incoming question number with no matching existing group at all
      // becomes a new group, rather than being silently lost.
      const extraGroups = Object.keys(incomingByNumber)
        .filter((num) => !matchedNumbers.has(num))
        .map((num) => ({
          id: Date.now() + Math.random(),
          number: num,
          total: incomingByNumber[num].find((q) => q.questionTotal)?.questionTotal ?? '',
          parts: incomingByNumber[num].map((q) => ({
            id: Date.now() + Math.random(),
            questionId: null,
            text: q.text || '',
            modelAnswer: q.modelAnswer || '',
            keywords: q.keywords || '',
            marks: q.maxMarks || 0,
            assignedMarkerId: '',
            isCalculationHeavy: q.isCalculationHeavy || false,
            subLabel: q.subLabel || null,
            steps: pointsFrom(q.steps),
            countBest: countOf(q, q.steps),
          })),
        }))

      return [...nextGroups, ...extraGroups]
    })
  }

  async function handleParseQuestionPaper(file) {
    if (!file) return

    setParsingPaper(true)
    setError('')
    setSuccessMsg('')

    try {
      const formData = new FormData()
      formData.append('document', file)

      const res = await fetch(`${API_BASE}/api/guides/parse`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Could not parse this document.')

      if (!title.trim() && data.title) setTitle(data.title)
      const orderedQuestions = data.questions.map((q, i) => ({ ...q, order: i }))

      // Question Paper always sets the structure fresh, this is the source
      // of truth for question text and marks, never merged with anything.
      setGroups(groupsFromQuestions(orderedQuestions))
      if (data.examTotal) setExamTotal(data.examTotal)
      if (data.answerRule) {
        setRuleCompulsory(data.answerRule.compulsory.join(', '))
        setRuleAny(String(data.answerRule.any))
      }
      setSources((s) => ({ ...s, questionPaper: sourceFromParse(data, file) }))

      const blankCount = orderedQuestions.filter((q) => !q.modelAnswer || !q.modelAnswer.trim()).length
      if (autoGenerateOnParse && blankCount > 0) {
        setPendingAutoGenerate(true) // picked up by the effect below, once groups has actually updated
        setSuccessMsg(`Parsed ${data.questions.length} question${data.questions.length !== 1 ? 's' : ''}. Generating answers with AI...`)
      } else {
        setSuccessMsg(
          blankCount > 0
            ? `Parsed ${data.questions.length} question${data.questions.length !== 1 ? 's' : ''}. ${blankCount} have no answer yet, upload a marking guide below or use Generate Answers with AI.`
            : `Parsed ${data.questions.length} question${data.questions.length !== 1 ? 's' : ''} from the document.${figuresNote(data.figures, data.tables)} Check everything below before saving.`
        )
      }
      const problems = [data.cut && 'Only the first part of this document was read.', uncheckedNote(data.unchecked), data.wordShapes && WORD_SHAPES_MSG].filter(Boolean)
      if (problems.length) setError(problems.join(' '))
    } catch (err) {
      setError(err.message)
    } finally {
      setParsingPaper(false)
    }
  }

  // Runs once, right after a Question Paper parse that had "auto-generate"
  // checked, so it reads the FRESH groups state rather than a stale closure
  // from before setGroups above took effect.
  useEffect(() => {
    if (pendingAutoGenerate) {
      setPendingAutoGenerate(false)
      handleGenerateAnswers()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups, pendingAutoGenerate])

  // Any edit after a draft save means the button should offer to save again.
  useEffect(() => {
    const last = lastSavedRef.current
    if ((draftSaved || published) && last && (last.title !== title || last.groups !== groups || last.sources !== sources)) {
      setDraftSaved(false)
      setPublished(false)
    }
  }, [title, groups, sources, draftSaved, published])

  async function handleParseMarkingGuideDoc(file) {
    if (!file) return

    setParsingGuideDoc(true)
    setError('')
    setSuccessMsg('')

    try {
      const formData = new FormData()
      formData.append('document', file)

      const res = await fetch(`${API_BASE}/api/guides/parse`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Could not parse this document.')

      const orderedQuestions = data.questions.map((q, i) => ({ ...q, order: i }))

      // Marking Guide/Answers ALWAYS merges into whatever's already there,
      // never replaces, so it can never wipe out question text from the
      // Question Paper upload.
      const gap = missingAnswers(groups, orderedQuestions)
      mergeQuestionsIntoGroups(orderedQuestions)
      setSources((s) => ({ ...s, guide: sourceFromParse(data, file) }))
      if (data.examTotal) setExamTotal(data.examTotal)
      if (data.answerRule && !ruleAny) {
        setRuleCompulsory(data.answerRule.compulsory.join(', '))
        setRuleAny(String(data.answerRule.any))
      }
      setSuccessMsg(
        `Merged ${data.questions.length} question${data.questions.length !== 1 ? 's' : ''} of answers into what you already had.${figuresNote(data.figures, data.tables)} Check everything below before saving.`
      )
      // Say plainly when the guide did not cover every part, so a short read
      // is never mistaken for a complete one.
      const problems = []
      if (gap.missing.length) problems.push(`Answers found for ${gap.total - gap.missing.length} of ${gap.total} parts. No answer for ${gap.missing.join(', ')}.`)
      if (data.cut) problems.push('Only the first part of this document was read.')
      if (data.unchecked) problems.push(uncheckedNote(data.unchecked))
      if (data.wordShapes) problems.push(WORD_SHAPES_MSG)
      if (problems.length) setError(problems.join(' '))
    } catch (err) {
      setError(err.message)
    } finally {
      setParsingGuideDoc(false)
    }
  }

  // Removing a file takes it off the guide when the guide is next saved;
  // the questions read from it stay.
  function removeSource(kind) {
    setSources((s) => ({ ...s, [kind]: null }))
  }

  // Text of a file. A guide opened from Recent Guides comes without it, so
  // it is fetched from the saved guide the first time it is asked for.
  async function openSourceText(kind) {
    const file = sources[kind]
    if (typeof file.text === 'string' || !currentGuideId) {
      setViewer({ kind, mode: 'text', text: file.text || '' })
      return
    }
    setViewer({ kind, mode: 'text', loading: true })
    try {
      const full = await api.getGuide(currentGuideId, token)
      const stored = sourcesOf(full)[kind]
      const text = stored?.url === file.url ? stored.text || '' : ''
      setSources((s) => (s[kind]?.url === file.url ? { ...s, [kind]: { ...s[kind], text } } : s))
      setViewer({ kind, mode: 'text', text })
    } catch (err) {
      setViewer(null)
      setError(err.message)
    }
  }

  function confirmReplace() {
    const kind = replaceAsk
    setReplaceAsk(null)
    ;(kind === 'questionPaper' ? paperInputRef : guideInputRef).current?.click()
  }

  function handlePaperFileInputChange(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    handleParseQuestionPaper(file)
  }

  function handlePaperDrop(e) {
    e.preventDefault()
    setDragOverPaper(false)
    const file = e.dataTransfer.files?.[0]
    handleParseQuestionPaper(file)
  }

  function handleGuideFileInputChange(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    handleParseMarkingGuideDoc(file)
  }

  function handleGuideDrop(e) {
    e.preventDefault()
    setDragOverGuide(false)
    const file = e.dataTransfer.files?.[0]
    handleParseMarkingGuideDoc(file)
  }

  function getBlankAnswerParts() {
    const blanks = []
    groups.forEach((g) => {
      g.parts.forEach((p, pi) => {
        if (!p.modelAnswer || !p.modelAnswer.trim()) {
          blanks.push({
            groupId: g.id,
            partId: p.id,
            number: g.number,
            subLabel: g.parts.length > 1 ? partLabel(g, pi) : null,
            text: p.text,
            maxMarks: p.marks,
          })
        }
      })
    })
    return blanks
  }

  // With a part id, writes the answer for just that part (the button beside
  // its Model Answer box); without one, fills every blank answer.
  async function handleGenerateAnswers(onlyPartId) {
    let blanks = getBlankAnswerParts()
    if (onlyPartId) {
      const group = groups.find((g) => g.parts.some((p) => p.id === onlyPartId))
      const pi = group.parts.findIndex((p) => p.id === onlyPartId)
      const part = group.parts[pi]
      if (!part.text.trim()) {
        setError('Type the question first, then generate its answer.')
        return
      }
      blanks = [{ groupId: group.id, partId: part.id, number: group.number, subLabel: group.parts.length > 1 ? partLabel(group, pi) : null, text: part.text, maxMarks: part.marks }]
    }
    if (blanks.length === 0) return

    setGeneratingAnswers(true)
    setError('')
    try {
      const payload = blanks.map((b, i) => ({ index: i, number: b.number, subLabel: b.subLabel, text: b.text, maxMarks: b.maxMarks }))
      const result = await api.generateGuideAnswers(payload, token)
      result.answers.forEach((a) => {
        const target = blanks[a.index]
        if (!target) return
        updatePart(target.groupId, target.partId, 'modelAnswer', a.modelAnswer)
        updatePart(target.groupId, target.partId, 'keywords', a.keywords)
      })
      setSuccessMsg(`Generated ${result.answers.length} model answer${result.answers.length !== 1 ? 's' : ''} with AI. Please review each one below.`)
    } catch (err) {
      setError(err.message)
    } finally {
      setGeneratingAnswers(false)
    }
  }


  async function handleRemark() {
    setRemarking(true)
    setError('')
    try {
      const r = await api.remarkQuestions(currentSession.id, remarkOffer.map((q) => q.id), token)
      setRemarkOffer(null)
      setSuccessMsg(
        r.answers
          ? `Re marking ${r.answers} answer${r.answers !== 1 ? 's' : ''} now. They will be back in Results for review shortly.`
          : 'Every marked answer was already confirmed by a lecturer, so nothing was re marked.'
      )
    } catch (err) {
      setError(err.message)
    } finally {
      setRemarking(false)
    }
  }

  // Fix all: the server works out the changes (asking the AI only where a
  // question's parts cannot be made to add up from the guide's own
  // numbers). Nothing changes until the lecturer presses Apply all.
  async function handleFixAll() {
    setFixing(true)
    setError('')
    try {
      const result = await api.fixGuideTotals(liveQuestions, token)
      setFixPreview(result)
    } catch (err) {
      setError(err.message)
    } finally {
      setFixing(false)
    }
  }

  function applyFixPreview() {
    setGroups((gs) => applyFixedMarks(gs, fixPreview.questions))
    setFixPreview(null)
    setSuccessMsg('Changes applied. Save to keep them.')
  }

  async function handleSave(isDraft) {
    setError('')
    setSuccessMsg('')

    if (!title.trim()) {
      setError('Please give this marking guide a subject / exam title, even for a draft.')
      return
    }
    if (!isDraft) {
      if (groups.some((g) => !g.number.trim())) {
        setError('Every question needs a number (e.g. "1", "2").')
        return
      }
      if (groups.some((g) => g.parts.some((p) => !p.text.trim()))) {
        setError('Every question (and subpart) needs question text before publishing.')
        return
      }
    }

    const flat = flatQuestions(groups, isDraft)

    setSaving(isDraft ? 'draft' : 'publish')
    try {
      let guide
      const payload = {
        title,
        questions: flat,
        isDraft,
        examTotal: examTotalNum,
        answerRule,
        questionPaperUrl: sources.questionPaper?.url || null,
        questionPaperMimeType: sources.questionPaper?.mimeType || null,
        sourceFiles: sources,
      }
      setRemarkOffer(null)
      if (currentGuideId) {
        guide = await api.updateGuide(currentGuideId, payload, token)
        // A guide opened from Recent Guides into a session with no guide yet.
        if (currentSession && !currentSession.guideId) {
          await api.updateSession(currentSession.id, { guideId: guide.id }, token)
          setCurrentSession({ ...currentSession, guideId: guide.id })
        }
        if (currentSession && guide.changedMarkedQuestions?.length) setRemarkOffer(guide.changedMarkedQuestions)
      } else {
        guide = await api.createGuide(payload, token)
        setCurrentGuideId(guide.id)
        if (currentSession) {
          await api.updateSession(currentSession.id, { guideId: guide.id }, token)
          setCurrentSession({ ...currentSession, guideId: guide.id })
        }
      }
      setSuccessMsg(isDraft ? 'Draft saved' : 'Marking guide saved and published.')
      setDraftSaved(isDraft)
      setPublished(!isDraft)
      lastSavedRef.current = { title, groups, sources }
      loadGuides()
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const visibleGuides = showAllGuides ? recentGuides : recentGuides.slice(0, 5)

  if (user && user.role === 'REVIEWER') {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="max-w-sm rounded-xl border border-slate-200 bg-white p-6 text-center">
          <Sparkles size={20} className="mx-auto mb-2 text-slate-400" />
          <p className="text-sm font-medium text-slate-700">Only Lecturers and Admins can create or edit marking guides.</p>
          <p className="text-sm text-slate-500 mt-1">You can still review and confirm scores from Results.</p>
        </div>
      </div>
    )
  }

  if (stage === 'choose') {
    return (
      <div className="flex flex-col md:h-full">
        <Topbar title="Marking Guides" />
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6">
            <p className="font-semibold text-slate-900 text-center">Which session is this guide for?</p>
            <p className="text-sm text-slate-500 mt-1 text-center">
              Marking guides are created within a course/exam session.
            </p>

            {error && (
              <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-600">
                {error}
              </div>
            )}

            <NewSessionDialog
              open={showNewSessionForm}
              onClose={() => setShowNewSessionForm(false)}
              onCreated={handleSessionCreated}
              onOpenExisting={(existing) => {
                setShowNewSessionForm(false)
                enterSession(existing)
              }}
            />
              <>
                <label className="block text-xs font-medium text-slate-500 mt-5">Continue with a session</label>
                <select
                  value={chosenSessionId}
                  onChange={(e) => setChosenSessionId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-brand-400"
                >
                  <option value="">Select a session...</option>
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}
                    </option>
                  ))}
                </select>
                <PrimaryButton
                  onClick={handleContinueSession}
                  disabled={loadingSession || !chosenSessionId}
                  className="mt-3 w-full justify-center bg-brand-500 hover:bg-brand-600"
                >
                  {loadingSession ? 'Loading...' : 'Continue with Session'}
                </PrimaryButton>

                <div className="flex items-center gap-3 my-5">
                  <div className="h-px flex-1 bg-slate-200" />
                  <span className="text-xs text-slate-400">OR</span>
                  <div className="h-px flex-1 bg-slate-200" />
                </div>

                <SecondaryButton onClick={() => setShowNewSessionForm(true)} className="w-full justify-center">
                  <Plus size={16} /> Start New Session
                </SecondaryButton>

                <div className="mt-5">
                  <label className="block text-xs font-medium text-slate-500">Join a session with a code</label>
                  <div className="mt-1.5 flex gap-2">
                    <input
                      value={joinCodeInput}
                      onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase())}
                      placeholder="e.g. K3M7QZ"
                      className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm uppercase tracking-widest outline-none focus:ring-2 focus:ring-brand-400"
                    />
                    <SecondaryButton onClick={handleJoinSession} disabled={joiningSession}>
                      {joiningSession ? 'Joining...' : 'Join'}
                    </SecondaryButton>
                  </div>
                </div>

                <button onClick={toggleBrowse} className="mt-3 text-xs font-medium text-brand-600 hover:text-brand-700">
                  {showBrowse ? 'Hide sessions' : "Don't have a code? Browse sessions to request access"}
                </button>

                {showBrowse && (
                  <div className="mt-2 max-h-56 space-y-1.5 overflow-y-auto rounded-lg border border-slate-200 p-2">
                    {loadingBrowsable ? (
                      <p className="px-2 py-1.5 text-xs text-slate-400">Loading sessions...</p>
                    ) : browsableSessions.length === 0 ? (
                      <p className="px-2 py-1.5 text-xs text-slate-400">
                        No other sessions available to request right now.
                      </p>
                    ) : (
                      browsableSessions.map((s) => (
                        <div key={s.id} className="flex items-center justify-between rounded-lg px-2 py-2 hover:bg-slate-50">
                          <div>
                            <p className="text-sm text-slate-800">{s.title}</p>
                            <p className="text-xs text-slate-400">
                              {s.courseCode ? `${s.courseCode}, ` : ''}by {s.createdBy?.name || 'Unknown'}
                            </p>
                          </div>
                          {requestSentIds.includes(s.id) ? (
                            <span className="text-xs font-medium text-emerald-600">Requested</span>
                          ) : (
                            <button
                              onClick={() => handleRequestAccess(s.id)}
                              disabled={requestingId === s.id}
                              className="shrink-0 rounded-lg border border-brand-200 px-2.5 py-1 text-xs font-medium text-brand-600 hover:bg-brand-50 disabled:opacity-60"
                            >
                              {requestingId === s.id ? 'Sending...' : 'Request Access'}
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                )}
              </>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col md:h-full">
      <Topbar
        title="Create Marking Guide"
        right={
          <div className="flex items-center gap-2">
            <SecondaryButton onClick={() => handleSave(true)} disabled={saving}>
              {saving === 'draft' ? 'Saving...' : draftSaved ? 'Draft Saved' : 'Save Draft'}
            </SecondaryButton>
            <PrimaryButton onClick={() => handleSave(false)} disabled={saving} className="bg-brand-500 hover:bg-brand-600">
              {saving === 'publish' ? 'Publishing...' : published ? 'Published' : 'Save & Publish'}
            </PrimaryButton>
          </div>
        }
      />

      <div className="flex-1 p-3 grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-6 sm:p-6 md:overflow-y-auto">
        <div className="space-y-6">
          <button
            onClick={() => setStage('choose')}
            className="flex items-start gap-1.5 text-left text-sm text-slate-500 hover:text-slate-700"
          >
            <ArrowLeft size={14} className="mt-0.5 shrink-0" /> {currentSession ? `Session: ${currentSession.title}` : 'Change session'}
          </button>

          {(error || successMsg) && (
            <div
              className={`rounded-lg border px-4 py-2.5 text-sm ${
                error ? 'border-rose-200 bg-rose-50 text-rose-600' : 'border-emerald-200 bg-emerald-50 text-emerald-600'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{error || successMsg}</span>
                {!error && published && currentSession && (
                  <button
                    onClick={() => navigate(`/sessions/${currentSession.id}/scan`)}
                    className="font-medium underline hover:no-underline"
                  >
                    Continue to scripts
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-white px-5 py-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs text-slate-500">Marks</p>
                <p className={`text-2xl font-bold ${marksMatch ? 'text-emerald-700' : 'text-amber-700'}`}>
                  {totalMarks}
                  {examTotalNum != null && <span className="font-medium text-slate-400"> / {examTotalNum}</span>}
                </p>
              </div>
              {marksMatch ? (
                <span className="flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">
                  <Check size={13} /> Totals match
                </span>
              ) : (
                <span className="flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700">
                  <AlertTriangle size={13} />
                  {liveWarnings.length ? `${liveWarnings.length} issue${liveWarnings.length !== 1 ? 's' : ''}` : 'Exam total differs'}
                </span>
              )}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-500">
              <label className="flex items-center gap-1.5">
                Exam total
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={examTotal}
                  onChange={(e) => setExamTotal(e.target.value)}
                  aria-label="Exam total"
                  className="w-16 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-right text-sm font-semibold text-slate-700 outline-none focus:ring-2 focus:ring-brand-400"
                />
              </label>
              <span className="flex items-center gap-1.5">
                Answer Q
                <input
                  value={ruleCompulsory}
                  onChange={(e) => setRuleCompulsory(e.target.value)}
                  placeholder="1"
                  aria-label="Compulsory questions"
                  className="w-14 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-center text-sm font-semibold text-slate-700 outline-none focus:ring-2 focus:ring-brand-400"
                />
                + any
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={ruleAny}
                  onChange={(e) => setRuleAny(e.target.value)}
                  placeholder="All"
                  aria-label="Number of other questions"
                  className="w-14 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-center text-sm font-semibold text-slate-700 outline-none focus:ring-2 focus:ring-brand-400"
                />
              </span>
              <span>
                Questions <span className="font-semibold text-slate-700">{groups.length}</span>
              </span>
            </div>
          </div>

          {liveWarnings.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              <div className="flex items-center justify-between gap-3">
                <p className="font-semibold">Check totals</p>
                <button
                  onClick={handleFixAll}
                  disabled={fixing}
                  className="flex shrink-0 items-center gap-1.5 rounded-lg bg-gold-500 px-3 py-1.5 text-xs font-semibold text-ink-950 hover:bg-gold-400 disabled:opacity-60"
                >
                  {fixing ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />} Fix all
                </button>
              </div>
              <ul className="mt-1 space-y-0.5">
                {liveWarnings.map((w) => (
                  <li key={w.label + w.kind}>{warningText(w)}</li>
                ))}
              </ul>
            </div>
          )}

          {fixPreview && (
            <FixTotalsDialog preview={fixPreview} onCancel={() => setFixPreview(null)} onApply={applyFixPreview} />
          )}

          {remarkOffer && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              <span>
                Scripts were already marked against {remarkOffer.map((q) => q.label).join(', ')}. Re mark them with this version? Scores a lecturer
                already confirmed by hand are kept.
              </span>
              <button
                onClick={handleRemark}
                disabled={remarking}
                className="shrink-0 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-500 disabled:opacity-60"
              >
                {remarking ? 'Starting...' : 'Re mark now'}
              </button>
            </div>
          )}

          {currentSession?.joinCode && (
            <div className="rounded-xl border border-brand-200 bg-brand-50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-medium text-brand-700">Session join code</p>
                  <p className="text-lg font-bold tracking-widest text-brand-900">{currentSession.joinCode}</p>
                </div>
                <p className="max-w-xs text-xs text-brand-700">
                  Share this with other markers, or invite someone directly by email below. Once they join, they
                  assign themselves questions from the Claim Questions page.
                </p>
              </div>

              <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                <input
                  type="email"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="colleague@university.edu"
                  className="min-w-0 flex-1 rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand-400"
                />
                <SecondaryButton onClick={handleInviteByEmail} disabled={invitingEmail || !inviteEmail.trim()}>
                  {invitingEmail ? 'Sending...' : 'Invite by Email'}
                </SecondaryButton>
              </div>
              {inviteSent && <p className="mt-1.5 text-xs font-medium text-emerald-700">Invite sent.</p>}
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
            <p className="text-sm font-semibold text-slate-900">1. Upload Question Paper</p>
            <p className="text-xs text-slate-500 mt-1">
              The questions and marks, printed or otherwise. This always sets the question list fresh, uploading
              here again replaces it.
            </p>

            <label className="mt-2 flex items-start gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={autoGenerateOnParse}
                onChange={(e) => setAutoGenerateOnParse(e.target.checked)}
                className="mt-0.5"
              />
              <span>This paper has no answers. Generate them with AI automatically once it's parsed.</span>
            </label>

            {/* The file input lives in the drop zone, which is hidden once a
                file is kept, so Replace uses a second input of its own. */}
            <input
              ref={paperInputRef}
              type="file"
              accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/*"
              onChange={handlePaperFileInputChange}
              className="hidden"
            />
            {sources.questionPaper && !parsingPaper ? (
              <SourceFileRow
                file={sources.questionPaper}
                onView={() => setViewer({ kind: 'questionPaper', mode: 'file' })}
                onText={() => openSourceText('questionPaper')}
                onReplace={() => setReplaceAsk('questionPaper')}
                onRemove={() => removeSource('questionPaper')}
              />
            ) : (
            <div
              onDragOver={(e) => {
                e.preventDefault()
                setDragOverPaper(true)
              }}
              onDragLeave={() => setDragOverPaper(false)}
              onDrop={handlePaperDrop}
              className={`mt-3 rounded-xl border-2 border-dashed p-5 text-center transition ${
                dragOverPaper ? 'border-brand-400 bg-brand-50' : 'border-slate-300 bg-white'
              }`}
            >
              {parsingPaper ? (
                <Loader2 size={20} className="mx-auto mb-2 animate-spin text-brand-500" />
              ) : (
                <FileUp size={20} className="mx-auto mb-2 text-slate-400" />
              )}
              <p className="text-sm font-medium text-slate-700">
                {parsingPaper ? 'Reading document...' : 'Drag the question paper here'}
              </p>
              {!parsingPaper && (
                <label className="mt-1 inline-block cursor-pointer text-xs font-medium text-brand-600 hover:text-brand-700">
                  or click to browse
                  <input
                    type="file"
                    accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/*"
                    onChange={handlePaperFileInputChange}
                    className="hidden"
                  />
                </label>
              )}
            </div>
            )}

            {getBlankAnswerParts().length > 0 && (
              <div className="mt-3 flex items-center justify-between rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5">
                <span className="text-xs text-amber-700">
                  {getBlankAnswerParts().length} question{getBlankAnswerParts().length !== 1 ? 's have' : ' has'} no answer yet.
                </span>
                <button
                  onClick={() => handleGenerateAnswers()}
                  disabled={generatingAnswers}
                  className="flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-400 disabled:opacity-60"
                >
                  {generatingAnswers ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                  {generatingAnswers ? 'Generating...' : 'Generate Answers with AI'}
                </button>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
            <p className="text-sm font-semibold text-slate-900">2. Upload Marking Guide (optional)</p>
            <p className="text-xs text-slate-500 mt-1">
              A separate answer scheme, if you have one. This always fills in just the missing answers into what's
              already above, it never replaces the question list.
            </p>

            <input
              ref={guideInputRef}
              type="file"
              accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/*"
              onChange={handleGuideFileInputChange}
              className="hidden"
            />
            {sources.guide && !parsingGuideDoc ? (
              <SourceFileRow
                file={sources.guide}
                onView={() => setViewer({ kind: 'guide', mode: 'file' })}
                onText={() => openSourceText('guide')}
                onReplace={() => setReplaceAsk('guide')}
                onRemove={() => removeSource('guide')}
              />
            ) : (
            <div
              onDragOver={(e) => {
                e.preventDefault()
                setDragOverGuide(true)
              }}
              onDragLeave={() => setDragOverGuide(false)}
              onDrop={handleGuideDrop}
              className={`mt-3 rounded-xl border-2 border-dashed p-5 text-center transition ${
                dragOverGuide ? 'border-brand-400 bg-brand-50' : 'border-slate-300 bg-white'
              }`}
            >
              {parsingGuideDoc ? (
                <Loader2 size={20} className="mx-auto mb-2 animate-spin text-brand-500" />
              ) : (
                <FileUp size={20} className="mx-auto mb-2 text-slate-400" />
              )}
              <p className="text-sm font-medium text-slate-700">
                {parsingGuideDoc ? 'Reading document...' : 'Drag the marking guide / answers here'}
              </p>
              {!parsingGuideDoc && (
                <label className="mt-1 inline-block cursor-pointer text-xs font-medium text-brand-600 hover:text-brand-700">
                  or click to browse
                  <input
                    type="file"
                    accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/*"
                    onChange={handleGuideFileInputChange}
                    className="hidden"
                  />
                </label>
              )}
            </div>
            )}
          </div>

          <SourceViewer
            file={viewer && sources[viewer.kind]}
            mode={viewer?.mode}
            text={viewer?.text}
            loading={viewer?.loading}
            onClose={() => setViewer(null)}
          />
          <ReplaceDialog kind={replaceAsk} onCancel={() => setReplaceAsk(null)} onConfirm={confirmReplace} />

          <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
            <label className="text-xs font-medium uppercase tracking-wide text-slate-500">Subject / Exam Title</label>
            <input
              id="guide-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Biology Midterm, Fall 2024"
              className="mt-2 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-brand-400"
            />
          </div>

          {groups.map((group) => {
            const groupTotal = sumMarks(group.parts)
            const totalOff = group.total !== '' && group.total != null && Number(group.total) !== groupTotal
            const hasSubParts = group.parts.length > 1

            return (
              <div key={group.id} className="relative rounded-xl border border-slate-200 bg-white p-3 sm:p-5">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <span className="text-xs font-medium uppercase tracking-wide text-slate-500">Question</span>
                    <input
                      value={group.number}
                      onChange={(e) => updateGroupNumber(group.id, e.target.value)}
                      className="w-16 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-sm text-center font-semibold outline-none focus:ring-2 focus:ring-brand-400"
                    />
                  </div>
                  <div className="flex items-center gap-3">
                    <span className={`flex items-center gap-1.5 text-xs ${totalOff ? 'text-amber-600' : 'text-slate-500'}`}>
                      Parts total: <span className="font-semibold">{groupTotal}</span> /
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={group.total ?? ''}
                        onChange={(e) => updateGroupTotal(group.id, e.target.value)}
                        aria-label={`Total for question ${group.number}`}
                        className="w-16 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-right text-sm font-semibold text-slate-700 outline-none focus:ring-2 focus:ring-brand-400"
                      />
                      marks
                    </span>
                    {groups.length > 1 && (
                      <button
                        onClick={() => removeGroup(group.id)}
                        className="text-slate-400 hover:text-rose-500"
                        title="Remove this question"
                      >
                        <Trash2 size={16} />
                      </button>
                    )}
                  </div>
                </div>

                <div className="space-y-4">
                  {group.parts.map((part, i) => (
                    <div key={part.id} className={hasSubParts ? 'rounded-lg border border-slate-100 bg-slate-50/50 p-3 sm:p-4' : ''}>
                      {hasSubParts && (
                        <div className="flex items-center justify-between mb-2">
                          <span className="text-xs font-semibold text-brand-600">
                            Part {group.number} {partLabel(group, i)}
                          </span>
                          {group.parts.length > 1 && (
                            <button
                              onClick={() => removePart(group.id, part.id)}
                              className="text-slate-400 hover:text-rose-500"
                              title="Remove this subpart"
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>
                      )}

                      <label className="block text-sm font-medium text-slate-700">Question Text</label>
                      <textarea
                        rows={2}
                        value={part.text}
                        onChange={(e) => updatePart(group.id, part.id, 'text', e.target.value)}
                        ref={(el) => {
                          if (el) {
                            el.style.height = 'auto'
                            el.style.height = `${el.scrollHeight}px`
                          }
                        }}
                        placeholder="Enter the question prompt here..."
                        className="mt-1.5 w-full resize-none overflow-hidden rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-brand-400"
                      />

                      <div className="mt-3 flex items-center justify-between">
                        <label className="text-sm font-medium text-slate-700">Model Answer</label>
                        <button
                          type="button"
                          onClick={() => handleGenerateAnswers(part.id)}
                          disabled={generatingAnswers}
                          className="flex items-center gap-1 text-xs font-medium text-brand-600 hover:text-brand-700 disabled:opacity-60"
                        >
                          <Sparkles size={12} /> Generate with AI
                        </button>
                      </div>
                      <textarea
                        rows={4}
                        value={part.modelAnswer}
                        onChange={(e) => updatePart(group.id, part.id, 'modelAnswer', e.target.value)}
                        ref={(el) => {
                          if (el) {
                            el.style.height = 'auto'
                            el.style.height = `${el.scrollHeight}px`
                          }
                        }}
                        placeholder="Paste the ideal response here... (formulas are fine as plain text, e.g. F = ma)"
                        className="mt-1.5 w-full resize-none overflow-hidden rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-brand-400"
                      />

                      <div className="mt-3 grid grid-cols-1 sm:grid-cols-[1fr_120px] gap-3">
                        <div>
                          <label className="text-sm font-medium text-slate-700">Keywords (comma separated)</label>
                          <input
                            value={part.keywords}
                            onChange={(e) => updatePart(group.id, part.id, 'keywords', e.target.value)}
                            placeholder="e.g. Newton's second law, force, acceleration"
                            className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-brand-400"
                          />
                        </div>
                        <div>
                          <label className="text-sm font-medium text-slate-700">Marks</label>
                          <input
                            type="number"
                            step="any"
                            min="0"
                            value={part.marks}
                            onChange={(e) => updatePart(group.id, part.id, 'marks', e.target.value)}
                            className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-brand-400"
                          />
                        </div>
                      </div>

                      <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <input
                          type="checkbox"
                          id={`calc-${part.id}`}
                          checked={part.isCalculationHeavy}
                          onChange={(e) => updatePart(group.id, part.id, 'isCalculationHeavy', e.target.checked)}
                          className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-400"
                        />
                        <label htmlFor={`calc-${part.id}`} className="text-sm text-slate-700">
                          Calculation heavy question
                        </label>
                        <span className="basis-full pl-6 text-xs text-slate-400 sm:basis-auto sm:flex-1 sm:pl-0">
                          The page image is re read for this question, since handwritten working often reads
                          incorrectly from standard text scanning
                        </span>
                      </div>

                      <div className="mt-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="text-sm font-medium text-slate-700">Marking Points</label>
                          <div className="flex items-center gap-4">
                            {part.steps.length > 1 && (
                              <label className="flex items-center gap-1.5 text-xs text-slate-500">
                                Count
                                <select
                                  value={cleanCountBest(part.countBest, part.steps.length) ?? ''}
                                  onChange={(e) => updatePart(group.id, part.id, 'countBest', e.target.value)}
                                  aria-label="Points that count"
                                  className={`rounded-lg border px-2 py-1.5 text-sm outline-none focus:ring-2 focus:ring-brand-400 ${
                                    cleanCountBest(part.countBest, part.steps.length)
                                      ? 'border-brand-200 bg-brand-50 font-medium text-brand-700'
                                      : 'border-slate-200 bg-white text-slate-700'
                                  }`}
                                >
                                  <option value="">All points</option>
                                  {part.steps.slice(1).map((_, i) => (
                                    <option key={i} value={i + 1}>
                                      Best {i + 1}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            )}
                            <button
                              type="button"
                              onClick={() => addStep(group.id, part.id)}
                              className="flex items-center gap-1 text-xs font-medium text-brand-600 hover:text-brand-700"
                            >
                              <Plus size={12} /> Add point
                            </button>
                          </div>
                        </div>
                        {part.steps.length === 0 ? (
                          <p className="mt-1 text-xs text-slate-400">None. Marked as a whole.</p>
                        ) : (
                          <div className="mt-2 space-y-2">
                            <div className="hidden gap-2 px-1 text-xs text-slate-400 sm:grid sm:grid-cols-[20px_1fr_150px_80px_20px]">
                              <span />
                              <span>Point</span>
                              <span>Answer form</span>
                              <span className="text-right">Marks</span>
                              <span />
                            </div>
                            {part.steps.map((step, si) => (
                              <div key={step.id}>
                                <div className="grid grid-cols-[20px_1fr_76px_20px] items-center gap-2 sm:grid-cols-[20px_1fr_150px_80px_20px]">
                                  <span className="text-xs text-slate-400">{si + 1}.</span>
                                  <input
                                    value={step.description}
                                    onChange={(e) => updateStep(group.id, part.id, step.id, 'description', e.target.value)}
                                    placeholder="e.g. Analog signals"
                                    aria-label={`Point ${si + 1}`}
                                    className="col-span-2 min-w-0 rounded-lg border sm:col-span-1 border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand-400"
                                  />
                                  <button
                                    onClick={() => removeStep(group.id, part.id, step.id)}
                                    className="text-slate-400 hover:text-rose-500 sm:order-last"
                                    title="Remove point"
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                  <select
                                    value={step.note || ''}
                                    onChange={(e) => updateStep(group.id, part.id, step.id, 'note', e.target.value)}
                                    aria-label={`Answer form for point ${si + 1}`}
                                    className={`col-start-2 min-w-0 rounded-lg border px-2 py-2 text-sm outline-none focus:ring-2 focus:ring-brand-400 sm:col-start-auto ${
                                      step.note ? 'border-brand-200 bg-brand-50 text-brand-700' : 'border-slate-200 bg-white'
                                    }`}
                                  >
                                    <option value="">Text</option>
                                    <option value="DIAGRAM">Labelled diagram</option>
                                    <option value="LABELS_OPTIONAL">Diagram</option>
                                  </select>
                                  <input
                                    type="number"
                                    step="any"
                                    min="0"
                                    value={step.marks}
                                    onChange={(e) => updateStep(group.id, part.id, step.id, 'marks', e.target.value)}
                                    aria-label={`Marks for point ${si + 1}`}
                                    className="col-start-3 min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-2 text-right text-sm outline-none focus:ring-2 focus:ring-brand-400 sm:col-start-auto"
                                  />
                                </div>
                                {(step.note || step.diagram) && (
                                  <div className="mt-2 rounded-lg border border-brand-100 bg-white p-3 sm:ml-7">
                                    <label className="text-xs font-semibold uppercase tracking-wide text-slate-400">Guide Diagram</label>
                                    <textarea
                                      rows={2}
                                      value={step.diagram || ''}
                                      onChange={(e) => updateStep(group.id, part.id, step.id, 'diagram', e.target.value)}
                                      placeholder="e.g. Five boxes left to right: Source, Transmitter, Channel, Receiver, Destination"
                                      className="mt-1 w-full resize-y rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand-400"
                                    />
                                  </div>
                                )}
                              </div>
                            ))}
                            <p
                              className={`text-xs ${
                                bestTotal(part.steps.map((s) => s.marks), part.countBest) === Number(part.marks) ? 'text-slate-400' : 'text-amber-600'
                              }`}
                            >
                              Points total: {pointsTotalText(part.steps, part.marks, part.countBest)}
                            </p>
                          </div>
                        )}
                      </div>

                      {currentGuideId && (
                        <p className="mt-3 text-xs text-slate-400">
                          Markers assign themselves to questions from the Claim Questions page, once they've joined
                          this session.
                        </p>
                      )}
                    </div>
                  ))}
                </div>

                <button
                  onClick={() => addPart(group.id)}
                  className="mt-4 flex items-center gap-1.5 text-sm font-medium text-brand-600 hover:text-brand-700"
                >
                  <Plus size={14} /> Add subpart
                </button>
              </div>
            )
          })}

          <button
            onClick={addGroup}
            className="w-full rounded-xl border-2 border-dashed border-slate-300 bg-white py-8 flex flex-col items-center gap-1 text-slate-500 hover:border-brand-400 hover:text-brand-600 transition-colors"
          >
            <Plus size={20} />
            <span className="font-medium">Add Another Question</span>
            <span className="text-xs text-slate-400">Each question can optionally be split into as many subparts as needed</span>
          </button>
        </div>

        <div className="space-y-5">
          <div className="rounded-xl bg-ink-950 text-white p-5">
            <p className="font-semibold mb-4">Guide Summary</p>
            <div className="flex items-center justify-between text-sm py-2 border-b border-white/10">
              <span className="text-slate-300">Questions (incl. subparts)</span>
              <span className="font-semibold">{totalQuestionCount}</span>
            </div>
            <div className="flex items-center justify-between text-sm py-2 border-b border-white/10">
              <span className="text-slate-300">Total Possible Marks</span>
              <span className="font-semibold">{totalMarks}</span>
            </div>
            <div className="flex items-center justify-between text-sm py-2">
              <span className="text-slate-300">AI Confidence Score</span>
              <span className="flex items-center gap-1.5 font-semibold text-emerald-400">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> High
              </span>
            </div>
            <p className="mt-3 flex items-start gap-2 rounded-lg bg-white/5 p-3 text-xs text-slate-300">
              <Sparkles size={14} className="shrink-0 mt-0.5" />
              Type formulas as plain text, for example v = u + at. Handwritten formulas may read imperfectly.
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
            <div className="flex items-center justify-between mb-3">
              <p className="font-semibold text-sm text-slate-900">Recent Guides</p>
              {recentGuides.length > 5 && (
                <button
                  onClick={() => setShowAllGuides((v) => !v)}
                  className="text-xs font-medium text-brand-600 hover:text-brand-700"
                >
                  {showAllGuides ? 'Show Less' : 'View All'}
                </button>
              )}
            </div>
            {loadingGuides ? (
              <p className="text-sm text-slate-400">Loading guides...</p>
            ) : recentGuides.length === 0 ? (
              <p className="text-sm text-slate-400">No marking guides yet.</p>
            ) : (
              <ul className="space-y-1 max-h-96 overflow-y-auto">
                {visibleGuides.map((g) => {
                  const totalGuideMarks = studentMax(g.questions, g.answerRule)
                  return (
                    <li key={g.id}>
                      <button
                        onClick={() => openRecentGuide(g)}
                        className={`w-full text-left rounded-lg px-2 py-2 border-b border-slate-100 last:border-0 hover:bg-slate-50 transition-colors ${
                          currentGuideId === g.id ? 'bg-brand-50' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <p className="text-sm font-medium text-slate-800">{g.title}</p>
                          <span
                            className={`text-xs font-medium rounded-full px-2 py-0.5 ${
                              g.isDraft ? 'bg-amber-50 text-amber-600' : 'bg-emerald-50 text-emerald-600'
                            }`}
                          >
                            {g.isDraft ? 'Draft' : 'Active'}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {g.questions.length} Questions &bull; {totalGuideMarks} Marks
                        </p>
                        <p className="text-xs text-slate-400 mt-0.5">Updated {new Date(g.updatedAt).toLocaleDateString()}</p>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}