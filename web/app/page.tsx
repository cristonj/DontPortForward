"use client";

import { type User, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut } from "firebase/auth";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { createFirebaseBackend } from "@/lib/backend/firebase";
import { auth, isConfigured } from "@/lib/firebase";
import { errorMessage } from "@/lib/format";
import { App } from "./console/App";
import { useAttempt } from "./ui/toast";

const REPOSITORY = "https://github.com/cristonj/DontPortForward";

export default function Home() {
  const [user, setUser] = useState<User | null>();
  const attempt = useAttempt();

  useEffect(() => {
    if (!isConfigured) return;
    // Remove the service worker that older versions registered.
    navigator.serviceWorker?.getRegistrations().then((all) => all.forEach((worker) => worker.unregister()));
    return onAuthStateChanged(auth(), setUser);
  }, []);

  const email = user?.email;
  const backend = useMemo(() => (email ? createFirebaseBackend(email) : null), [email]);

  if (user && email && backend) {
    return (
      <App
        backend={backend}
        account={{ id: user.uid, name: user.displayName ?? "", email }}
        onExit={() => attempt(() => signOut(auth()))}
      />
    );
  }
  return <Welcome isLoading={isConfigured && user === undefined} />;
}

function Welcome({ isLoading }: { isLoading: boolean }) {
  const [problem, setProblem] = useState("");

  async function signIn() {
    setProblem("");
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      await signInWithPopup(auth(), provider);
    } catch (error) {
      const code = (error as { code?: string }).code ?? "";
      if (/popup-closed|cancelled-popup/.test(code)) return;
      setProblem(
        code === "auth/popup-blocked" ? "Your browser blocked the sign-in window. Allow it and try again." : errorMessage(error),
      );
    }
  }

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-6 py-12 text-center">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/logo.svg" alt="" width={72} height={72} />
      <h1 className="mt-6 text-3xl font-semibold tracking-tight">DontPortForward</h1>
      <p className="mt-3 max-w-xs leading-relaxed text-balance text-muted">
        Run commands on your own computers from any browser, with no open ports.
      </p>
      <div className={`mt-8 flex flex-col items-center gap-5 ${isLoading ? "invisible" : ""}`}>
        {isConfigured ? (
          <button
            type="button"
            onClick={signIn}
            className="flex h-11 items-center gap-3 rounded-lg bg-white px-5 text-sm font-medium text-well transition-colors hover:bg-ink"
          >
            <GoogleMark />
            Sign in with Google
          </button>
        ) : (
          <p className="max-w-sm text-sm leading-relaxed text-muted">
            This copy has no Firebase project yet. Follow the{" "}
            <a href={`${REPOSITORY}/blob/main/docs/setup.md`} className="text-accent hover:underline">
              setup guide
            </a>{" "}
            to add one.
          </p>
        )}
        {problem && (
          <p role="alert" className="max-w-sm text-sm text-bad">
            {problem}
          </p>
        )}
        <p className="flex gap-6 text-sm font-medium">
          <Link href="/demo" className="text-accent hover:underline">
            Try the demo
          </Link>
          <a href={REPOSITORY} className="text-accent hover:underline">
            GitHub
          </a>
        </p>
      </div>
    </main>
  );
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" width={18} height={18} aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23z"
      />
      <path fill="#FBBC05" d="M5.84 14.1a6.6 6.6 0 0 1 0-4.2V7.06H2.18a11 11 0 0 0 0 9.88l3.66-2.84z" />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15A11 11 0 0 0 2.18 7.06L5.84 9.9C6.71 7.3 9.14 5.38 12 5.38z"
      />
    </svg>
  );
}
