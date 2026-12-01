"use client";

import Image from "next/image";
import { useState } from "react";
import type { AccountUser } from "@/lib/accounts";
import { profileImageSource, profileInitial } from "@/lib/profile-avatar";

export function ProfileAvatar({ user, size = 36, preview }: { user: AccountUser | null; size?: number; preview?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const source = preview ?? (user ? profileImageSource(user) : null);
  return <span className="relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-line bg-raised font-semibold text-foreground" style={{ width: size, height: size }} aria-hidden="true" data-profile-avatar>
    {source && failed !== source ? <Image src={source} alt="" width={size} height={size} unoptimized referrerPolicy="no-referrer" className="h-full w-full object-cover" onError={() => setFailed(source)} />
      : user ? <span style={{ fontSize: size * 0.42 }}>{profileInitial(user)}</span>
      : <svg width={size * 0.58} height={size * 0.58} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><circle cx="12" cy="8" r="3.5" /><path d="M4.5 21v-2a7.5 7.5 0 0 1 15 0v2" /></svg>}
  </span>;
}
