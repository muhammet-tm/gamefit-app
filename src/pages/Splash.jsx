import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { supabase } from '@/api/supabase';
import { useGameFit } from '@/lib/GameFitContext';
import { SPLASH_MAX_MS, SPLASH_MIN_MS, splashTarget } from '@/lib/startRoute';
import { Wordmark } from '@/components/brand/Logo';
import CoachPup from '@/components/brand/CoachPup';

export default function Splash() {
  const navigate = useNavigate();
  const { loading } = useGameFit();
  const [minShown, setMinShown] = useState(false);
  const [capReached, setCapReached] = useState(false);
  // Whether this browser holds a session; null until it has been read.
  const [hasSession, setHasSession] = useState(null);
  const sent = useRef(false);

  // It used to decide after a fixed 2.5 s from isAuthenticated, which is
  // false while the profile is still loading and false again when that load
  // fails on the network, so a signed-in person on a slow connection landed
  // on /login. The rule is in src/lib/startRoute.js.
  useEffect(() => {
    const min = setTimeout(() => setMinShown(true), SPLASH_MIN_MS);
    const cap = setTimeout(() => setCapReached(true), SPLASH_MAX_MS);
    let live = true;
    supabase.auth.getSession().then(
      ({ data }) => { if (live) setHasSession(!!data?.session); },
      () => { if (live) setHasSession(false); },
    );
    return () => {
      live = false;
      clearTimeout(min);
      clearTimeout(cap);
    };
  }, []);

  useEffect(() => {
    if (sent.current) return;
    const target = splashTarget({ minShown, capReached, profileLoading: loading, hasSession });
    if (!target) return;
    sent.current = true;
    navigate(target, { replace: true });
  }, [minShown, capReached, loading, hasSession, navigate]);

  return (
    <main className="min-h-screen flex flex-col items-center justify-center"
      style={{ backgroundColor: '#141416' }}>
      <motion.div
        className="flex flex-col items-center"
        initial={{ opacity: 0, scale: 0.7 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.7, type: 'spring' }}
      >
        {/* The logo sits inside the <h1> so the landing route has a real top
            level heading. It had none, which left screen readers with no page
            title to announce and crawlers with no heading at all.

            Inline SVG rather than the app icon PNG, for two reasons. The icon
            bakes its own rounded square, which draws a visible box on this
            screen's ground. And it is a
            second network round trip on the very first paint of the app.

            The wordmark carries the accessible name; the coach pup above it
            is decorative, or a screen reader announces two names. It waves
            once and settles, because a wave that never stops reads as a
            loop glitch on a screen that lasts 2.5 seconds. */}
        <motion.h1
          className="mb-5 flex flex-col items-center gap-5"
          initial={{ opacity: 0, scale: 0.7 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.7, type: 'spring' }}
        >
          <CoachPup pose="wave" size={124} settle={1900} decorative />
          {/* tone is pinned rather than left on `auto` because this screen
              paints a literal charcoal in both themes, the Ignition ground.
              `auto` follows the palette, which would hand the light theme
              dark lettering on charcoal. The native splash images were
              regenerated on the same charcoal (#141416), so the hand-off from
              the native splash to this screen is seamless again. */}
          <Wordmark height={38} tone="dark" title="GameFit" />
        </motion.h1>

         <motion.p
           className="font-body text-base"
           style={{ color: '#A1A1AA' }}
           initial={{ opacity: 0 }}
           animate={{ opacity: 1 }}
           transition={{ delay: 0.6 }}
         >
           Fitness Progress Through Play
         </motion.p>

        <motion.div
          className="mt-12"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 1 }}
          role="status"
          aria-label="Loading GameFit"
        >
          <div className="flex gap-1.5" aria-hidden="true">
            {[0, 0.2, 0.4].map((d, i) => (
              <motion.div
                key={i}
                className="w-2 h-2 rounded-full"
                style={{ backgroundColor: '#F4B044' }}
                animate={{ opacity: [0.3, 1, 0.3] }}
                transition={{ repeat: Infinity, duration: 1, delay: d }}
              />
            ))}
          </div>
        </motion.div>
      </motion.div>
    </main>
  );
}