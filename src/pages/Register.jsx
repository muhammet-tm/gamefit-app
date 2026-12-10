import React, { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { supabase } from "@/api/supabase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { UserPlus, Mail, Lock, Loader2 } from "lucide-react";
import AuthLayout from "@/components/AuthLayout";
import { OTP_MAX_LENGTH, isCompleteOtp, normalizeOtpInput, otpLengthFrom } from "@/lib/otp";
import GoogleIcon from "@/components/GoogleIcon";
import { toast } from "@/components/ui/use-toast";
import Turnstile from "@/components/Turnstile";

// The email code's length. Supabase lets a project choose 6 to 10 digits; the
// hosted project sends 8, and this field used to hold exactly 6. Set
// VITE_AUTH_OTP_LENGTH to the hosted value to require exactly that many;
// unset, any 6 to 10 digits are accepted and the server decides.
const OTP_LENGTH = otpLengthFrom(import.meta.env.VITE_AUTH_OTP_LENGTH);

export default function Register() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [showOtp, setShowOtp] = useState(false);
  const [otpCode, setOtpCode] = useState("");
  // Supabase enforces captcha on signUp. The token is single-use, so it is
  // reset after every attempt.
  const [captchaToken, setCaptchaToken] = useState(null);
  const captchaRef = useRef(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    if (password !== confirmPassword) {
      setError("Passwords do not match");
      return;
    }
    if (!captchaToken) {
      setError("Please wait a moment for the security check to finish, then try again.");
      return;
    }

    setLoading(true);
    try {
      const { error: err } = await supabase.auth.signUp({
        email,
        password,
        options: {
          captchaToken,
          // Landing page if the user clicks the email's link instead of
          // typing the code below. Must be in the auth redirect allow-list.
          emailRedirectTo: `${window.location.origin}/login?verified=1`,
        },
      });
      if (err) throw err;
      setShowOtp(true);
    } catch (err) {
      setError(err.message || "Registration failed");
    } finally {
      setLoading(false);
      // Single-use token: without this, a second attempt fails on captcha
      // rather than on whatever the user actually needs to fix.
      captchaRef.current?.reset();
    }
  };

  const handleVerify = async () => {
    setError("");
    setLoading(true);
    try {
      const { error: err } = await supabase.auth.verifyOtp({
        email,
        token: otpCode,
        type: "signup",
      });
      if (err) throw err;
      window.location.href = "/";
    } catch (err) {
      setError(err.message || "Invalid verification code");
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    setError("");
    // Supabase gates /resend behind captcha exactly like /signup, so this
    // needs its own token — hence the second widget on the OTP screen. Without
    // it, the one path a user has when the email never arrives dead-ends.
    if (!captchaToken) {
      setError("Please wait a moment for the security check to finish, then try again.");
      return;
    }
    try {
      const { error: err } = await supabase.auth.resend({
        type: "signup",
        email,
        // Same landing page as the first email: the sign-in link guard
        // (src/api/session-url-guard.js) accepts a confirmation only on /login.
        options: { captchaToken, emailRedirectTo: `${window.location.origin}/login?verified=1` },
      });
      if (err) throw err;
      toast({
        title: "Code sent",
        description: "Check your email for the new code.",
      });
    } catch (err) {
      setError(err.message || "Failed to resend code");
    } finally {
      captchaRef.current?.reset();
    }
  };

  const handleGoogle = () => {
    import('@/lib/platform').then(({ signInWithGoogle }) =>
      signInWithGoogle().catch((err) => setError(err.message)));
  };

  if (showOtp) {
    return (
      <AuthLayout
        icon={Mail}
        title="Verify your email"
        subtitle={`We sent a code to ${email}`}
      >
        {error && (
          <div className="mb-4 p-3 rounded-lg bg-destructive/10 text-destructive text-sm">
            {error}
          </div>
        )}
        <div className="space-y-2 mb-6">
          <Label htmlFor="otp-code">Verification code</Label>
          <Input
            id="otp-code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            // No maxLength: it cut a pasted "1234 5678" to "1234 567" before
            // normalizeOtpInput saw it. That function keeps digits only and caps them.
            placeholder={OTP_LENGTH ? "0".repeat(OTP_LENGTH) : "Code from the email"}
            aria-describedby="otp-code-hint"
            value={otpCode}
            onChange={(e) => setOtpCode(normalizeOtpInput(e.target.value, OTP_LENGTH ?? OTP_MAX_LENGTH))}
            className="h-12 text-center text-xl tracking-[0.35em] font-mono"
          />
          <p id="otp-code-hint" className="text-xs text-muted-foreground text-center">
            {OTP_LENGTH ? `Enter the ${OTP_LENGTH}-digit code from the email.` : "Enter every digit of the code from the email."}
          </p>
        </div>
        <Button
          className="gf-cta !text-white w-full h-12 font-medium"
          onClick={handleVerify}
          disabled={loading || !isCompleteOtp(otpCode, OTP_LENGTH)}
        >
          {loading ? (
            <>
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              Verifying...
            </>
          ) : (
            "Verify"
          )}
        </Button>
        {/* A second widget, because /resend is captcha-gated too. Safe to
            reuse the same ref and token state: this screen and the sign-up
            form are mutually exclusive, so the two are never mounted at once,
            and handleSubmit's reset() clears the spent token before React
            renders this branch. */}
        <Turnstile
          ref={captchaRef}
          className="flex justify-center mt-6"
          onToken={setCaptchaToken}
          onError={() =>
            setError("The security check could not load. Disable any ad blocker and refresh.")}
        />
        <p className="text-center text-sm text-muted-foreground mt-4">
          Didn't receive the code?{" "}
          <button onClick={handleResend} className="font-medium hover:underline" style={{ color: 'var(--gf-ember-text)' }}>
            Resend
          </button>
        </p>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      icon={UserPlus}
      title="Create your account"
      subtitle="Sign up to get started"
      footer={
        <>
          Already have an account?{" "}
          <Link to="/login" className="font-medium hover:underline" style={{ color: 'var(--gf-ember-text)' }}>
            Log in
          </Link>
        </>
      }
    >
      <Button
        variant="outline"
        className="w-full h-12 text-sm font-medium mb-6"
        onClick={handleGoogle}
      >
        <GoogleIcon className="w-5 h-5 mr-2" />
        Continue with Google
      </Button>

      <div className="relative mb-6">
        <div className="absolute inset-0 flex items-center">
          <div className="w-full border-t border-border" />
        </div>
        <div className="relative flex justify-center text-xs uppercase">
          <span className="bg-card px-3 text-muted-foreground">or</span>
        </div>
      </div>

      {error && (
        <div className="mb-4 p-3 rounded-lg bg-destructive/10 text-destructive text-sm">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="email">Email</Label>
          <div className="relative">
            <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" aria-hidden="true" />
            <Input
              id="email"
              type="email"
              autoComplete="email"
              autoFocus
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="pl-10 h-12"
              required
            />
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor="password">Password</Label>
          <div className="relative">
            <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" aria-hidden="true" />
            <Input
              id="password"
              type="password"
              autoComplete="new-password"
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="pl-10 h-12"
              required
            />
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor="confirm">Confirm Password</Label>
          <div className="relative">
            <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" aria-hidden="true" />
            <Input
              id="confirm"
              type="password"
              autoComplete="new-password"
              placeholder="••••••••"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="pl-10 h-12"
              required
            />
          </div>
        </div>
        <Turnstile
          ref={captchaRef}
          className="flex justify-center"
          onToken={setCaptchaToken}
          onError={() =>
            setError("The security check could not load. Disable any ad blocker and refresh.")}
        />
        <Button type="submit" className="gf-cta !text-white w-full h-12 font-medium" disabled={loading}>
          {loading ? (
            <>
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              Creating account...
            </>
          ) : (
            "Create account"
          )}
        </Button>
      </form>
    </AuthLayout>
  );
}
