"use client";

import { useEffect } from "react";
import Link from "next/link";
import { startAccountSync, useAccount } from "@/lib/accounts";
import { ProfileAvatar } from "./ProfileAvatar";

export function AccountSync() {
  useEffect(startAccountSync, []);
  const account = useAccount();
  const status = account.user ? account.sync === "error" ? " Your work has not saved yet." : account.sync === "saving" ? " Saving your work." : "" : " Sign in or create an account.";
  return <Link href="/account" aria-label={status ? `Your account.${status}` : "Your account"} title="Your account" data-testid="account-sync" data-sync-status={account.sync} data-state-ready={account.learnerStateReady} className="inline-flex shrink-0 rounded-full transition hover:ring-2 hover:ring-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
    <ProfileAvatar key={account.user?.id ?? "guest"} user={account.status === "ready" ? account.user : null} />
  </Link>;
}
