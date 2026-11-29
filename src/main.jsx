import React from 'react'
import ReactDOM from 'react-dom/client'
import App from '@/App.jsx'
import ErrorBoundary, { AppCrashFallback } from '@/components/ErrorBoundary'
import '@/index.css'
import { initAnalytics } from '@/lib/analytics'
import { initNativeShell } from '@/lib/platform'
import { initAppOpenTracking } from '@/lib/appOpen'

initAnalytics()
initNativeShell()
initAppOpenTracking()

// A render error anywhere below used to unmount the whole tree and leave a
// blank page. The boundary shows a plain recovery message instead.
ReactDOM.createRoot(document.getElementById('root')).render(
  <ErrorBoundary fallback={<AppCrashFallback />}>
    <App />
  </ErrorBoundary>
)
