import { useState, useEffect } from 'react'
import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { Menu } from 'lucide-react'
import { AuthProvider, useAuth } from './context/AuthContext.jsx'
import RequireAuth from './components/RequireAuth.jsx'
import Sidebar from './components/Sidebar.jsx'
import SessionWorkspace from './components/SessionWorkspace.jsx'
import Dashboard from './pages/Dashboard.jsx'
import ScanScripts from './pages/ScanScripts.jsx'
import MarkingGuides from './pages/MarkingGuides.jsx'
import Results from './pages/Results.jsx'
import MarkingProgress from './pages/MarkingProgress.jsx'
import MyQueue from './pages/MyQueue.jsx'
import ClaimQuestions from './pages/ClaimQuestions.jsx'
import CoordinatorDashboard from './pages/CoordinatorDashboard.jsx'
import Analytics from './pages/Analytics.jsx'
import Archive from './pages/Archive.jsx'
import AiAssistant from './pages/AiAssistant.jsx'
import SignUp from './pages/SignUp.jsx'
import Login from './pages/Login.jsx'
import ForgotPassword from './pages/ForgotPassword.jsx'
import Settings from './pages/Settings.jsx'
import Landing from './pages/Landing.jsx'
import Contact from './pages/Contact.jsx'
import JoinSession from './pages/JoinSession.jsx'
import Privacy from './pages/Privacy.jsx'
import SessionOverview from './pages/SessionOverview.jsx'
import CoursePage from './pages/CoursePage.jsx'
import AdminPage from './pages/AdminPage.jsx'
import AdminLecturerPage from './pages/AdminLecturerPage.jsx'
import ProfilePrompt from './components/ProfilePrompt.jsx'
import { trackPage, startClickTracking } from './lib/track.js'
import ServerWakeScreen from './components/ServerWakeScreen.jsx'
import { wakeServer } from './lib/serverWake.js'
import NotificationBell, { useNotifications } from './components/NotificationBell.jsx'

function AppLayout({ children }) {
  const { user, logout } = useAuth()
  const currentUser = user
    ? {
        name: user.name,
        email: user.email,
        role: user.role,
        initials: user.name
          .split(' ')
          .map((n) => n[0])
          .slice(0, 2)
          .join(''),
      }
    : null

  const location = useLocation()
  const bell = useNotifications()
  const [mobileOpen, setMobileOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('scriptmark_sidebar_collapsed') === '1'
    } catch {
      return false
    }
  })

  // The mobile drawer closes itself once the user picks somewhere to go.
  useEffect(() => setMobileOpen(false), [location.pathname])

  function toggleCollapsed() {
    setCollapsed((c) => {
      try {
        localStorage.setItem('scriptmark_sidebar_collapsed', c ? '0' : '1')
      } catch {}
      return !c
    })
  }

  return (
    <div className="flex min-h-dvh bg-slate-50 md:h-screen">
      <Sidebar
        user={currentUser}
        onSignOut={logout}
        collapsed={collapsed}
        onToggleCollapse={toggleCollapsed}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
        bell={bell}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-3 md:hidden">
          <button
            onClick={() => setMobileOpen(true)}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100"
            aria-label="Open menu"
          >
            <Menu size={20} />
          </button>
          <span className="flex-1 text-[15px] font-semibold tracking-tight text-slate-900">ScriptMark</span>
          <NotificationBell bell={bell} />
        </div>
        <main className="min-h-0 flex-1 md:overflow-hidden">{children}</main>
      </div>
      <ProfilePrompt />
    </div>
  )
}

function Protected({ children }) {
  return (
    <RequireAuth>
      <AppLayout>{children}</AppLayout>
    </RequireAuth>
  )
}

// "/" is the landing page for visitors and the Dashboard once signed in.
function HomeRoute() {
  const { user, loading } = useAuth()
  if (loading) return null
  return user ? <Protected><Dashboard /></Protected> : <Landing />
}

// Wakes the server as soon as the app opens. Visitors reading the landing,
// contact or privacy pages never see the loader; every page that needs the
// server shows it until the server answers.
function ServerWake() {
  const { user } = useAuth()
  const { pathname } = useLocation()
  useEffect(() => {
    wakeServer()
  }, [])
  const readingOnly = pathname === '/contact' || pathname === '/privacy' || (pathname === '/' && !user)
  return readingOnly ? null : <ServerWakeScreen />
}

// Counts a page view on every route change and listens for clicks, for the
// Analytics tab on the Admin page (lib/track.js).
function PageTracker() {
  const { pathname } = useLocation()
  useEffect(() => startClickTracking(), [])
  useEffect(() => {
    trackPage(pathname)
  }, [pathname])
  return null
}

export default function App() {
  return (
    <AuthProvider>
      <ServerWake />
      <PageTracker />
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/forgotPassword" element={<ForgotPassword />} />
        <Route path="/signup" element={<SignUp />} />
        <Route path="/contact" element={<Contact />} />
        <Route path="/privacy" element={<Privacy />} />

        {/* Tools: global, not tied to any one session */}
        <Route path="/" element={<HomeRoute />} />
        <Route path="/join/:code" element={<Protected><JoinSession /></Protected>} />
        <Route path="/guides" element={<Protected><MarkingGuides /></Protected>} />
        <Route path="/assistant" element={<Protected><AiAssistant /></Protected>} />
        <Route path="/settings" element={<Protected><Settings /></Protected>} />
        <Route path="/courses/:code" element={<Protected><CoursePage /></Protected>} />
        <Route path="/admin" element={<Protected><AdminPage /></Protected>} />
        <Route path="/admin/lecturers/:id" element={<Protected><AdminLecturerPage /></Protected>} />

        {/* A session's own workspace: tab bar + nested pages, all scoped to :id */}
        <Route path="/sessions/:id" element={<Protected><SessionWorkspace /></Protected>}>
          <Route index element={<Navigate to="overview" replace />} />
          <Route path="overview" element={<SessionOverview />} />
          <Route path="scan" element={<ScanScripts />} />
          <Route path="marking" element={<MarkingProgress />} />
          <Route path="claim-questions" element={<ClaimQuestions />} />
          <Route path="my-queue" element={<MyQueue />} />
          <Route path="coordinator" element={<CoordinatorDashboard />} />
          <Route path="results" element={<Results />} />
          <Route path="analytics" element={<Analytics />} />
          {/* Reached only via the "Export Results" button on Results, not a tab */}
          <Route path="export" element={<Archive />} />
        </Route>
      </Routes>
    </AuthProvider>
  )
}
