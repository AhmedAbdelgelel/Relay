import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Agent · Relay",
  description:
    "Run large tasks as a plan-then-execute loop through the gateway: one bounded request per step, resumable from the failed step, assembled into one bundle.",
};

export default function AgentLayout({ children }: { children: ReactNode }) {
  return children;
}
