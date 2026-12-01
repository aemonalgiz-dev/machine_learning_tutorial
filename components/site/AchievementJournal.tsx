"use client";

import { useState } from "react";
import Link from "next/link";
import { useRewards } from "@/lib/rewards/use-rewards";
import styles from "./Rewards.module.css";

const number = new Intl.NumberFormat("en-US");
type Filter = "all" | "earned" | "progress";

function AwardMark({ earned }: { earned: boolean }) {
  return <svg className={styles.awardMark} data-earned={earned} viewBox="0 0 40 44" aria-hidden="true">
    <path d="M12 27 9 41l11-6 11 6-3-14" fill="currentColor" fillOpacity=".16" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="m20 2 5 4 6 1 1 6 4 5-4 5-1 6-6 1-5 4-5-4-6-1-1-6-4-5 4-5 1-6 6-1Z" fill="var(--surface)" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    {earned ? <path d="m13 18 5 5 9-10" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" /> : <circle cx="20" cy="18" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 3" />}
  </svg>;
}

export function AchievementJournal() {
  const { ready, accountId, sync, syncMessage, rewards } = useRewards();
  const [filter, setFilter] = useState<Filter>("all");
  const [showAll, setShowAll] = useState(false);
  const [showAllWork, setShowAllWork] = useState(false);
  const earned = rewards.achievements.filter(award => award.earned).length;
  const matching = rewards.achievements.filter(award => filter === "all" || (filter === "earned" ? award.earned : !award.earned));
  const visible = showAll ? matching : matching.slice(0, 6);
  const countedWork = showAllWork ? rewards.milestones : rewards.milestones.slice(0, 8);

  return <section id="achievements" aria-labelledby="achievement-journal-title" className={`journal-panel ${styles.journal}`} data-testid="achievement-journal">
    <div className={styles.journalHeading}>
      <h2 id="achievement-journal-title" className="text-xl font-semibold">Progress</h2>
      {ready && <span className={styles.awardCount}>{earned} / {rewards.achievements.length} awards</span>}
    </div>
    {!ready ? <p role="status" className="text-sm text-muted">{accountId && sync === "error" ? "Progress could not be loaded. Use Sync now above to try again." : "Loading progress…"}</p> : <>
      <div className={styles.levelSummary}>
        <span className={styles.levelSeal}><span className={styles.smallLabel}>Level</span><strong>{rewards.level}</strong></span>
        <div className={styles.levelDetail}>
          <div className={styles.levelNumbers}><strong>{number.format(rewards.xpToNextLevel)} XP to level {rewards.level + 1}</strong></div>
          <progress className={styles.progress} max={100} value={rewards.levelProgress} aria-label={`Progress to level ${rewards.level + 1}`} aria-valuetext={`${number.format(rewards.xpIntoLevel)} of ${number.format(rewards.nextLevelXp - rewards.levelStartXp)} XP toward level ${rewards.level + 1}`} />
        </div>
      </div>
      {accountId && sync === "error" && <p role="status" className={styles.saveStatus} data-sync-status={sync}>{syncMessage ?? "Your work has not saved yet. Keep this tab open while syncing retries."}</p>}
      <dl className={styles.activityCounts}>
        {([["Quiz sets", rewards.counts.quizzes], ["Coding sets", rewards.counts.practice], ["Workshops built", rewards.counts.builds], ["Changed inputs", rewards.counts.transfers]] as const).map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{number.format(count)}</dd></div>)}
      </dl>
      {rewards.nextAchievement && <Link href={rewards.nextAchievement.href} className={styles.nextAward}>
        <span><span className={styles.smallLabel}>Something to work towards</span><strong>{rewards.nextAchievement.title}</strong><span className={styles.nextDescription}>{rewards.nextAchievement.description}</span></span>
        <span className={styles.awardTarget}>{number.format(rewards.nextAchievement.current)} / {number.format(rewards.nextAchievement.target)} <span aria-hidden="true">→</span></span>
      </Link>}
      <div className={styles.filters} aria-label="Show achievements">
        {([["all", "All awards"], ["earned", "Earned"], ["progress", "In progress"]] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={filter === value} onClick={() => { setFilter(value); setShowAll(false); }}>{label}</button>)}
      </div>
      {matching.length ? <ul className={styles.achievementList}>
        {visible.map(award => <li key={award.id} data-earned={award.earned}>
          <details className={styles.achievement}>
            <summary><AwardMark earned={award.earned} /><span className={styles.awardTitle}>{award.title}<span className={styles.awardState}>{award.earned ? "Earned" : `${number.format(award.current)} / ${number.format(award.target)}`}</span></span><span className={styles.disclosure} aria-hidden="true">+</span></summary>
            <div className={styles.awardRequirements}>
              <p>{award.description}</p>
              {!award.earned && <progress className={styles.progress} max={Math.max(1, award.target)} value={Math.min(award.current, award.target)} aria-label={`${award.title} progress`} aria-valuetext={`${number.format(award.current)} of ${number.format(award.target)}`} />}
              <Link href={award.href} className={styles.journalLink}>{award.earned ? "Revisit the work" : "Continue learning"} <span aria-hidden="true">→</span></Link>
            </div>
          </details>
        </li>)}
      </ul> : <p className={styles.journalCopy}>{filter === "progress" ? "All awards earned." : "No awards earned yet."}</p>}
      {matching.length > 6 && <button type="button" className={styles.showMore} onClick={() => setShowAll(!showAll)}>{showAll ? "Show fewer awards" : `Show all ${matching.length} awards`}</button>}
      {rewards.milestones.length > 0 && <details className={styles.countedWork}>
        <summary>What counted towards your XP</summary>
        <ul>{countedWork.map(work => <li key={work.id}><Link href={work.href}>{work.label}</Link><span>+{number.format(work.xp)} XP</span></li>)}</ul>
        {rewards.milestones.length > 8 && <button type="button" className={styles.showMore} onClick={() => setShowAllWork(!showAllWork)}>{showAllWork ? "Show fewer activities" : `Show all ${number.format(rewards.milestones.length)} activities`}</button>}
      </details>}
    </>}
  </section>;
}
