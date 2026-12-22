"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { DEMO_ACCOUNT, DEMO_COMMANDS, createDemoBackend } from "@/lib/backend/demo";
import { App } from "../console/App";

export function Demo() {
  const [backend] = useState(() => createDemoBackend());
  const router = useRouter();
  return (
    <App
      backend={backend}
      account={DEMO_ACCOUNT}
      examples={DEMO_COMMANDS}
      onExit={() => router.push("/")}
      exitLabel="Leave the demo"
    />
  );
}
