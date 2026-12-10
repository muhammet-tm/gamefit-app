import { useEffect, useState } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { supabase } from '@/api/supabase';

/**
 * Layout route for every screen that only makes sense signed in. A visitor
 * with no session is sent to /login, which returns them here afterwards
 * (see safeReturnPath); before this, /dashboard and the other tabs rendered
 * an empty account with placeholder numbers.
 *
 * It decides from the session stored in this browser (getSession), not from a
 * call to Auth (getUser, as getMe does). getUser returns no user when the
 * network fails, so a signed-in phone that is offline would be sent to the
 * sign-in screen. The data itself stays protected by row-level security
 * whatever this component decides. getSession also waits for the client to
 * finish reading a sign-in link, so a Google return to /dashboard#access_token
 * is seen as signed in.
 */
export default function RequireSession({ fallback = null }) {
  const location = useLocation();
  const [status, setStatus] = useState('checking');

  useEffect(() => {
    let live = true;
    supabase.auth.getSession().then(
      ({ data }) => { if (live) setStatus(data?.session ? 'in' : 'out'); },
      () => { if (live) setStatus('out'); },
    );
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!live) return;
      // A deliberate sign-out is not a page to come back to.
      if (event === 'SIGNED_OUT') setStatus('signed-out');
      else if (session) setStatus('in');
    });
    return () => {
      live = false;
      subscription.unsubscribe();
    };
  }, []);

  if (status === 'checking') return fallback;
  if (status === 'signed-out') return <Navigate to="/login" replace />;
  if (status === 'out') {
    return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;
  }
  return <Outlet />;
}
