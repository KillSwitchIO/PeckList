/**
 * Whose workspace showed the supporter reminder at the server's last answer here (a per-browser
 * note, so it shows before the next answer: SupporterReminder). Forgotten with the start copy
 * (clearStartSnapshot: sign-out, user switch, Start over, account delete), so no one's id stays on
 * a shared device (Security N1).
 */
export const REMINDER_SHOWN_FOR = 'pecklist.supporterReminder.shownFor';

export function forgetReminderNote(): void {
  try {
    localStorage.removeItem(REMINDER_SHOWN_FOR);
  } catch {
    // Nothing kept.
  }
}
