import type { Metadata } from "next";
import { Demo } from "./Demo";

export const metadata: Metadata = {
  title: "Demo · DontPortForward",
  description: "Try the console with invented devices. Nothing runs and nothing is sent.",
};

export default function DemoPage() {
  return <Demo />;
}
