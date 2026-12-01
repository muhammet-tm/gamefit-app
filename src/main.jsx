import React from 'react'
import ReactDOM from 'react-dom/client'
import App from '@/App.jsx'
import ErrorBoundary, { AppCrashFallback } from '@/components/ErrorBoundary'
import '@/index.css'
import { captureError, initAnalytics } from '@/lib/analytics'
import { initNativeShell } from '@/lib/platform'
import { initAppOpenTracking } from '@/lib/appOpen'

initAnalytics()
initNativeShell()
initAppOpenTracking()

// A render error anywhere below used to unmount the whole tree and leave a
// blank page. The boundary shows a plain recovery message instead, and
// reports the error to Sentry when a DSN is set (a no-op otherwise).
ReactDOM.createRoot(document.getElementById('root')).render(
  <ErrorBoundary fallback={<AppCrashFallback />} onError={captureError}>
    <App />
  </ErrorBoundary>
)
