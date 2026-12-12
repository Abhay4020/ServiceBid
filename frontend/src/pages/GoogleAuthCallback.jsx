import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import axios from 'axios'
import { useAuth } from '../context/AuthContext'

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000'

/**
 * GoogleAuthCallback
 *
 * Exchanges the single-use OAuth authorization code (?code=...) for a JWT
 * via POST /api/auth/google/exchange so JWTs are never placed in URLs.
 */
function GoogleAuthCallback() {
  const navigate = useNavigate()
  const { saveAuth } = useAuth()
  const handled = useRef(false)

  useEffect(() => {
    if (handled.current) return
    handled.current = true

    const params = new URLSearchParams(window.location.search)
    const code = params.get('code')

    // Scrub query parameters from browser history immediately
    if (window.location.search) {
      window.history.replaceState({}, document.title, window.location.pathname)
    }

    if (!code) {
      navigate('/login?error=google_failed', { replace: true })
      return
    }

    axios
      .post(`${API_BASE_URL}/api/auth/google/exchange`, { code })
      .then(({ data }) => {
        if (data?.success && data?.token && data?.user) {
          saveAuth(data.token, data.user)
          navigate('/', { replace: true })
        } else {
          navigate('/login?error=google_failed', { replace: true })
        }
      })
      .catch(() => {
        navigate('/login?error=google_failed', { replace: true })
      })
  }, [navigate, saveAuth])

  return (
    <div style={{
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      height: '100vh', flexDirection: 'column', gap: '1rem',
      background: 'var(--bg-primary, #0f172a)', color: 'var(--text-primary, #f8fafc)'
    }}>
      <div style={{ width: 40, height: 40, border: '4px solid #6366f1', borderTopColor: 'transparent', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} />
      <p>Signing you in with Google…</p>
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  )
}

export default GoogleAuthCallback
