"use client";

import { useEffect, useId, useRef, useState } from "react";
import { browserLearningTimezone, useLearningHabits, type LearningPreferences } from "@/lib/learning-habits";
import styles from "./LearningHabits.module.css";

type Habits = ReturnType<typeof useLearningHabits>;

function ReminderToggle({ preferences, saving, error, onSave }: {
  preferences: LearningPreferences;
  saving: boolean;
  error: string | null;
  onSave: Habits["savePreferences"];
}) {
  const id = useId();
  const operation = useRef(0);
  const [pending, setPending] = useState<boolean | null>(null);
  const [notice, setNotice] = useState<{ message: string; failed: boolean } | null>(null);
  const canEnable = preferences.emailVerified && preferences.deliveryAvailable;
  const changing = saving || pending !== null;
  useEffect(() => () => { operation.current++; }, []);

  async function toggle(enabled: boolean) {
    if (changing || enabled && !canEnable) return;
    const current = ++operation.current;
    setPending(enabled); setNotice(null);
    try {
      const success = await onSave({
        remindersEnabled: enabled,
        timezone: preferences.timezoneSet ? preferences.timezone : browserLearningTimezone(),
        reminderHour: preferences.reminderHour,
      });
      if (current === operation.current) setNotice({
        failed: !success,
        message: success ? enabled ? "Email reminders are on." : "Email reminders are off." : "Your reminder setting could not be saved. Please try again.",
      });
    } catch {
      if (current === operation.current) setNotice({ failed: true, message: "Your reminder setting could not be saved. Please try again." });
    } finally { if (current === operation.current) setPending(null); }
  }

  return <div className={styles.form}>
    <label className={styles.optIn} htmlFor={id}>
      <input id={id} type="checkbox" checked={pending ?? preferences.remindersEnabled}
        disabled={changing || !canEnable && !preferences.remindersEnabled}
        aria-describedby={id + "-help"} onChange={event => { void toggle(event.currentTarget.checked); }} />
      <span>Email me a reminder</span>
    </label>
    <p id={id + "-help"} className={styles.note}>{!preferences.deliveryAvailable ? "Email reminders are not available yet."
      : !preferences.emailVerified ? "Verify your account email to turn reminders on."
        : "Only on days you haven't practiced."}</p>
    {changing ? <p role="status" className={styles.feedback}>Saving…</p>
      : notice ? <p className={styles.feedback} role={notice.failed ? "alert" : "status"}>{notice.failed ? error ?? notice.message : notice.message}</p>
        : error && <p className={styles.note} role="status">{error}</p>}
  </div>;
}

export function LearningReminders() {
  const { accountId, preferencesStatus: status, preferencesError: error, preferences, saving, savePreferences, refresh } = useLearningHabits();
  return <section id="learning-reminders" aria-labelledby="learning-reminders-title" className={"journal-panel " + styles.card} data-testid="learning-reminders">
    <div className={styles.heading}><h2 id="learning-reminders-title">Email reminders</h2></div>
    {!accountId ? <p className={styles.copy}>Sign in to use email reminders.</p>
      : !preferences && (status === "error" || status === "unavailable") ? <div className={styles.unavailable}><p role="status">{error ?? "Reminder settings could not be loaded."}</p><button type="button" className={styles.secondary} onClick={() => { void refresh(); }}>Try again</button></div>
        : !preferences ? <p role="status" className={styles.copy}>Loading reminder settings…</p>
          : <ReminderToggle key={accountId} preferences={preferences} saving={saving} error={error} onSave={savePreferences} />}
  </section>;
}
