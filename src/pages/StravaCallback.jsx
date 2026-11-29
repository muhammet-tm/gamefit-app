import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { invokeFunction } from '@/api/supabase';
import { useGameFit } from '@/lib/GameFitContext';
import ScreenHeader from '@/components/gamefit/ScreenHeader';
import ScreenTransition from '@/components/gamefit/ScreenTransition';
import { Activity } from 'lucide-react';

export default function StravaCallback() {
  const navigate = useNavigate();
  const { updateUser } = useGameFit();
  const [status, setStatus] = useState('Connecting to Strava...');

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const error = params.get('error');
    const returnedState = params.get('state');

    // CSRF check: the state Strava echoes back must match the one this browser
    // stored when it started the flow. A code arriving without a matching state
    // was not requested by this session (an injected/forged callback), so it is
    // never exchanged. Consume the stored value either way — states are single
    // use.
    const expectedState = sessionStorage.getItem('strava_oauth_state');
    sessionStorage.removeItem('strava_oauth_state');

    if (error || !code) {
      setStatus('Connection cancelled.');
      setTimeout(() => navigate('/avatar'), 2000);
      return;
    }

    if (!returnedState || returnedState !== expectedState) {
      setStatus('Security check failed. Please start the Strava connection again.');
      setTimeout(() => navigate('/avatar'), 2500);
      return;
    }

    const exchange = async () => {
      try {
        setStatus('Exchanging tokens...');
        const res = await invokeFunction('strava-auth', { action: 'exchange', code });
        const { athlete } = res;

        // Tokens are persisted server-side; the server also updates
        // connected_apps — refresh local state to match
        await updateUser({ connected_apps: ['strava'] }).catch(() => {});

        setStatus(`Connected as ${athlete.firstname} ${athlete.lastname}!`);
        setTimeout(() => navigate('/avatar'), 1500);
      } catch (err) {
        console.error('Strava exchange error:', err);
        setStatus('Connection failed. Please try again.');
        setTimeout(() => navigate('/avatar'), 2500);
      }
    };

    exchange();
  }, []);

  return (
    <main className="min-h-screen flex flex-col pb-20" style={{ backgroundColor: 'var(--gf-bg-primary)' }}>
      <ScreenTransition direction="forward">
        <ScreenHeader 
          title="Connecting Strava"
          subtitle="Syncing your fitness data"
        />
        
        <div className="flex-1 flex flex-col items-center justify-center px-6 text-center py-16">
          <Activity size={44} strokeWidth={1.6} aria-hidden="true" className="mx-auto mb-4" style={{ color: 'var(--gf-gold-text)' }} />
          <p className="font-heading font-black text-2xl mb-2" style={{ color: 'var(--gf-text-primary)' }}>
            {status}
          </p>
          <p className="font-body text-sm" style={{ color: 'var(--gf-text-secondary)' }}>
            Redirecting you back to GameFit...
          </p>
          {/* Spinner */}
          <div className="mt-6 w-8 h-8 border-4 rounded-full animate-spin"
            style={{ borderColor: 'var(--gf-border)', borderTopColor: 'var(--gf-green)' }} />
        </div>
      </ScreenTransition>
    </main>
  );
}