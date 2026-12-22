"use client";

import { useState } from "react";
import { createFirebaseBackend } from "@/lib/backend/firebase";
import type { Account } from "@/lib/types";
import { App } from "./console/App";

export default function SignedIn({ account, onExit }: { account: Account; onExit: () => void }) {
  const [backend] = useState(() => createFirebaseBackend(account.email));
  return <App backend={backend} account={account} onExit={onExit} />;
}
