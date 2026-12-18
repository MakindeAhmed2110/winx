import { useLoginWithEmail, usePrivy } from "@privy-io/react-auth";
import { useEffect, useRef } from "react";
import { embeddedWalletAddress, externalWalletAddress } from "../../lib/operating-wallet";

export type OnboardingSession = {
  ready: boolean;
  authenticated: boolean;
  /** The account's trading wallet. Email accounts get theirs just after sign-in. */
  address: `0x${string}` | undefined;
};

export type EmailLogin = {
  sendCode: (email: string) => Promise<void>;
  verifyCode: (code: string) => Promise<void>;
};

/**
 * The app's email sign-in (the same Privy calls as the Log in window), handed
 * to the onboarding screens. Mount only under PrivyProvider.
 */
export function OnboardingAuth({
  onSession,
  onLogin,
}: {
  onSession: (session: OnboardingSession) => void;
  onLogin: (login: EmailLogin | null) => void;
}) {
  const { ready, authenticated, user } = usePrivy();
  const { sendCode, loginWithCode } = useLoginWithEmail();
  const calls = useRef({ sendCode, loginWithCode });
  calls.current = { sendCode, loginWithCode };

  const address = authenticated ? (externalWalletAddress(user) ?? embeddedWalletAddress(user)) : undefined;

  useEffect(() => {
    onSession({ ready, authenticated, address });
  }, [ready, authenticated, address, onSession]);

  useEffect(() => {
    if (!ready) return;
    onLogin({
      sendCode: (email) => calls.current.sendCode({ email }),
      verifyCode: (code) => calls.current.loginWithCode({ code }),
    });
    return () => onLogin(null);
  }, [ready, onLogin]);

  return null;
}
