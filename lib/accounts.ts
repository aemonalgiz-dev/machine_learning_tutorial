"use client";

import { useSyncExternalStore } from "react";
import { migrateAccountProgress, onProgressChange, readProgress, receiveProgress, retireAccountProgressCache, setProgressAccount } from "./progress";
import { discardLegacyGuestLearning, hasPendingLearnerState, LearnerStorageLimit, listenForLearnerStorage, onLearnerChange, syncLearnerState } from "./learner-state";
import { FREE_MEMBERSHIP, readMembership, type PracticeMembership } from "./membership";

export interface AccountUser { id: string; name: string; email: string | null; avatarUrl?: string | null; hasCustomAvatar?: boolean }
interface AccountState {
  status: "checking" | "ready" | "unavailable";
  enabled: boolean;
  registrationEnabled: boolean;
  user: AccountUser | null;
  membership: PracticeMembership;
  sync: "idle" | "saving" | "saved" | "error";
  syncMessage: string | null;
  /** The current identity's first saved-work sync has settled, including failure. */
  learnerStateReady: boolean;
}
const initial: AccountState = { status: "checking", enabled: false, registrationEnabled: false, user: null, membership: { ...FREE_MEMBERSHIP }, sync: "idle", syncMessage: null, learnerStateReady: false };
let state = initial;
const listeners = new Set<() => void>();
let generation = 0;
let sending = false;
let checking: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let stopped = true;
let signingOut = false;
const AUTH_EVENT = "fitlab.account.changed";
const SESSION_CACHE = "fitlab.account.last";

function update(next: Partial<AccountState>) {
  state = { ...state, ...next };
  listeners.forEach(listener => listener());
}

export function useAccount() {
  return useSyncExternalStore(listener => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, () => state, () => initial);
}

/** The same identity snapshot used by the UI, without starting a request. */
export function readAccount() { return state; }
export function onAccountUpdate(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function request(path: string, init?: RequestInit) {
  return fetch(`/account-api/${path}`, {
    ...init, cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(15000),
  });
}

/** Profile writes belong to the authenticated identity that started them. */
export async function saveAccountAvatar(image: string | null): Promise<void> {
  const user = state.user;
  if (!user || state.status !== "ready" || signingOut) throw new Error("Sign in before changing your photo.");
  const started = generation;
  const response = await request("profile/avatar", {
    method: image === null ? "DELETE" : "PUT",
    headers: { "Content-Type": "application/json", "X-FitLab-Account": user.id },
    ...(image === null ? {} : { body: JSON.stringify({ image }) }),
  });
  if (stopped || started !== generation || state.user?.id !== user.id || signingOut) {
    throw new Error("Your account changed. Open your current account to change its photo.");
  }
  if (response.status === 401 || response.status === 409) {
    void refreshAccount();
    throw new Error("Your session changed. Sign in again before changing your photo.");
  }
  if (!response.ok) throw new Error(response.status === 413 ? "That photo is too large. Choose a smaller image." : "Your photo could not be saved. Please try again.");
  const result = await response.json();
  if (stopped || started !== generation || state.user?.id !== user.id || signingOut) return;
  const saved = result.user as AccountUser | undefined;
  if (!saved || saved.id !== user.id || typeof saved.name !== "string" ||
      !(saved.avatarUrl === null || typeof saved.avatarUrl === "string") || typeof saved.hasCustomAvatar !== "boolean") {
    throw new Error("Your photo could not be confirmed. Please refresh your account.");
  }
  update({ user: { ...state.user, avatarUrl: saved.avatarUrl, hasCustomAvatar: saved.hasCustomAvatar } });
}

export function refreshAccount(): Promise<void> {
  if (checking) return checking;
  const started = generation;
  checking = (async () => {
    try {
      const response = await request("session");
      if (!response.ok) throw new Error("Session unavailable");
      const result = await response.json();
      if (stopped || started !== generation || signingOut) return;
      const user: AccountUser | null = result.user ?? null;
      if (user && (typeof user.id !== "string" || typeof user.name !== "string")) throw new Error("Invalid session");
      if (state.user?.id !== user?.id) {
        generation++;
        setProgressAccount(user?.id ?? null);
      }
      try {
        if (user) sessionStorage.setItem(SESSION_CACHE, JSON.stringify(user));
        else sessionStorage.removeItem(SESSION_CACHE);
      } catch { /* Account caches still work for this page. */ }
      update({ status: "ready", enabled: result.enabled === true, registrationEnabled: result.registrationEnabled === true, user, membership: user ? readMembership(result.membership) : { ...FREE_MEMBERSHIP }, sync: user ? state.sync : "idle",
        learnerStateReady: !user || (state.user?.id === user.id && state.learnerStateReady) });
      if (user) scheduleSync();
    } catch {
      if (!stopped && started === generation) update({ status: "unavailable", membership: { ...FREE_MEMBERSHIP }, sync: state.user ? "error" : "idle", learnerStateReady: true });
    } finally { checking = null; }
  })();
  return checking;
}

function scheduleSync(delay = 400) {
  clearTimeout(timer);
  if (!stopped && !signingOut && state.user) timer = setTimeout(() => { void syncProgress(); }, delay);
}

export async function syncProgress() {
  if (sending) { scheduleSync(1000); return; }
  const user = state.user;
  if (stopped || signingOut || !user) return;
  if (state.status !== "ready") { await refreshAccount(); return; }
  const started = generation;
  sending = true;
  update({ sync: "saving", syncMessage: null });
  try {
    // Read before writing: an empty first-render snapshot must never replace
    // progress already saved for this authenticated account.
    const loaded = await request("progress", { headers: { "X-FitLab-Account": user.id } });
    if (stopped || started !== generation) return;
    if (loaded.status === 401 || loaded.status === 409) {
      update({ sync: "error" });
      await refreshAccount();
      return;
    }
    if (!loaded.ok) throw new Error("Could not load account progress");
    const existing = await loaded.json();
    if (stopped || started !== generation) return;
    if (!existing || typeof existing !== "object" || !existing.done || typeof existing.done !== "object" || Array.isArray(existing.done) ||
      !existing.required || typeof existing.required !== "object" || Array.isArray(existing.required)) throw new Error("Invalid account progress");
    receiveProgress(existing, user.id);
    migrateAccountProgress(user.id);
    const snapshot = JSON.stringify(readProgress());
    const response = await request("progress", {
      method: "PUT", headers: { "Content-Type": "application/json", "X-FitLab-Account": user.id },
      body: snapshot,
    });
    if (stopped || started !== generation) return;
    if (response.status === 401 || response.status === 409) {
      update({ sync: "error" });
      await refreshAccount();
      return;
    }
    if (!response.ok) throw new Error("Sync failed");
    const remote = await response.json();
    if (stopped || started !== generation) return;
    let changed = JSON.stringify(readProgress()) !== snapshot;
    receiveProgress(remote, user.id);
    retireAccountProgressCache(user.id);
    await syncLearnerState(user.id, () => !stopped && started === generation && !signingOut, request);
    if (stopped || started !== generation) return;
    changed ||= hasPendingLearnerState(user.id);
    update({ sync: changed ? "saving" : "saved", learnerStateReady: true });
    if (changed) scheduleSync();
  } catch (error) {
    if (!stopped && started === generation) {
      update({ sync: "error", syncMessage: error instanceof LearnerStorageLimit ? error.message : null, learnerStateReady: true });
      scheduleSync(30000);
    }
  } finally { sending = false; }
}

export async function signOut(): Promise<boolean> {
  const user = state.user;
  if (!user || signingOut) return false;
  signingOut = true;
  generation++;
  clearTimeout(timer);
  try {
    const response = await request("auth/logout", {
      method: "POST", headers: { "X-FitLab-Account": user.id },
    });
    if (!response.ok) throw new Error("Sign out failed");
    const result = await response.json();
    setProgressAccount(null);
    try { sessionStorage.removeItem(SESSION_CACHE); } catch { /* Optional browser cache. */ }
    update({ user: null, membership: { ...FREE_MEMBERSHIP }, sync: "idle", status: "ready", syncMessage: null, learnerStateReady: true });
    try { localStorage.setItem(AUTH_EVENT, String(Date.now())); } catch { /* storage may be blocked */ }
    if (typeof result.redirect === "string" && result.redirect.startsWith("https://")) window.location.assign(result.redirect);
    return true;
  } catch {
    update({ sync: "error" });
    return false;
  } finally { signingOut = false; scheduleSync(30000); }
}

export function startAccountSync() {
  stopped = false;
  discardLegacyGuestLearning();
  // The optional identity hint preserves account presentation, not learning
  // records. Saved work loads only after a fresh authenticated session.
  if (state.status === "checking" && !state.user) try {
    const previous = JSON.parse(sessionStorage.getItem(SESSION_CACHE) ?? "null") as AccountUser | null;
    if (previous && typeof previous.id === "string" && typeof previous.name === "string") {
      setProgressAccount(previous.id);
      update({ user: previous, enabled: true });
    }
  } catch { /* A corrupt identity hint is ignored. */ }
  // React development mode remounts effects while the first check is in flight.
  void (checking ?? Promise.resolve()).then(() => { if (!stopped) void refreshAccount(); });
  const edited = () => { if (state.user) update({ sync: "saving" }); scheduleSync(); };
  const unlisten = onProgressChange(edited);
  const unlistenWork = onLearnerChange(edited);
  const unlistenStorage = listenForLearnerStorage();
  const refresh = () => { void refreshAccount(); };
  const storage = (event: StorageEvent) => { if (event.key === AUTH_EVENT || event.key === null) refresh(); };
  window.addEventListener("focus", refresh);
  window.addEventListener("online", refresh);
  window.addEventListener("storage", storage);
  const interval = setInterval(refresh, 60000);
  return () => {
    stopped = true;
    generation++;
    clearTimeout(timer);
    clearInterval(interval);
    unlisten();
    unlistenWork();
    unlistenStorage();
    window.removeEventListener("focus", refresh);
    window.removeEventListener("online", refresh);
    window.removeEventListener("storage", storage);
  };
}
