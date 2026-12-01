"use client";

import { useEffect, useId, useRef, useState } from "react";
import { saveAccountAvatar, type AccountUser } from "@/lib/accounts";
import { prepareProfilePhoto } from "@/lib/profile-avatar";
import { ProfileAvatar } from "./ProfileAvatar";

const button = "rounded-lg border border-line bg-surface px-3 py-2 text-sm font-semibold hover:bg-raised disabled:opacity-50";

export function AccountProfilePhoto({ user, ready }: { user: AccountUser; ready: boolean }) {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const operation = useRef(0);
  const [preview, setPreview] = useState<string | null>(null);
  const [phase, setPhase] = useState<"preparing" | "saving" | "removing" | null>(null);
  const busy = phase !== null;
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => () => { operation.current++; }, []);

  async function choose(file: File) {
    const current = ++operation.current;
    setPhase("preparing"); setError(""); setMessage("");
    try {
      const prepared = await prepareProfilePhoto(file);
      if (current === operation.current) setPreview(prepared);
    } catch (cause) {
      if (current === operation.current) setError(cause instanceof Error ? cause.message : "That photo could not be opened.");
    } finally { if (current === operation.current) setPhase(null); }
  }

  async function save(image: string | null) {
    const current = ++operation.current;
    setPhase(image ? "saving" : "removing"); setError(""); setMessage("");
    try {
      await saveAccountAvatar(image);
      if (current === operation.current) {
        setPreview(null);
        setMessage(image ? "Photo saved." : "Photo removed. Your sign-in photo is used when available.");
      }
    } catch (cause) {
      if (current === operation.current) setError(cause instanceof Error ? cause.message : "Your photo could not be saved. Please try again.");
    } finally { if (current === operation.current) setPhase(null); }
  }

  return <section className="space-y-3" aria-label="Profile photo">
    <div className="flex items-start gap-4">
      <span role="img" aria-label={preview ? "Profile photo preview" : "Profile photo"} data-testid={preview ? "avatar-preview" : "profile-photo"}>
        <ProfileAvatar user={user} size={64} preview={preview ?? undefined} />
      </span>
      <div className="min-w-0 space-y-2">
        <p>{ready ? "Signed in as" : "Reconnecting account for"} <strong>{user.name}</strong>{user.email && <span className="block break-words text-sm text-muted">{user.email}</span>}</p>
        <input ref={input} id={inputId} type="file" accept="image/jpeg,image/png,image/webp" aria-label="Choose a profile photo" aria-describedby={`${inputId}-help`} className="sr-only" disabled={busy || !ready} tabIndex={-1} onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void choose(file);
        }} />
        <div className="flex flex-wrap gap-2">
          {preview ? <>
            <button type="button" className="rounded-lg bg-accent-fill px-3 py-2 text-sm font-semibold text-accent-ink disabled:opacity-50" disabled={busy || !ready} onClick={() => void save(preview)}>{phase === "saving" ? "Saving photo…" : "Save photo"}</button>
            <button type="button" className={button} disabled={busy} onClick={() => { setPreview(null); setError(""); }}>Cancel</button>
          </> : <>
            <button type="button" className={button} disabled={busy || !ready} onClick={() => input.current?.click()}>{phase === "preparing" ? "Preparing photo…" : "Upload photo"}</button>
            {user.hasCustomAvatar && <button type="button" className={button} disabled={busy || !ready} onClick={() => void save(null)}>{phase === "removing" ? "Removing photo…" : "Remove photo"}</button>}
          </>}
        </div>
        <p id={`${inputId}-help`} className="text-xs text-muted">JPG, PNG or WebP, up to 5 MB.</p>
      </div>
    </div>
    {error && <p role="alert" className="text-sm text-muted">{error}</p>}
    {message && <p role="status" className="text-sm text-muted">{message}</p>}
  </section>;
}
