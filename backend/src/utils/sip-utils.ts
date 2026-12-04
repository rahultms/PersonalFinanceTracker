/**
 * SIP Calendar-Month Date Arithmetic & Calculation Utilities
 * 
 * CORE RULES:
 * 1. Do NOT calculate recurring dates by adding a fixed number of days (e.g. +30 days).
 * 2. Use calendar-month arithmetic with month-clamping.
 * 3. Preserves `dayOfMonth` (e.g. Jan 31 -> Feb 28/29 -> Mar 31 -> Apr 30 -> May 31).
 * 4. Supports 'MONTHLY' and 'QUARTERLY' exclusively.
 */

export function calculateNextDueDate(
  currentDueDate: Date | string,
  frequency: string,
  dayOfMonth?: number | null,
  endDate?: Date | string | null
): Date | null {
  const cur = typeof currentDueDate === 'string' ? new Date(currentDueDate) : new Date(currentDueDate);
  if (isNaN(cur.getTime())) {
    throw new Error('Invalid current due date provided to calculateNextDueDate');
  }

  const targetDay =
    dayOfMonth !== undefined && dayOfMonth !== null && Number.isInteger(dayOfMonth) && dayOfMonth >= 1 && dayOfMonth <= 31
      ? dayOfMonth
      : cur.getUTCDate();

  const freq = (frequency || '').trim().toUpperCase();

  if (freq !== 'MONTHLY' && freq !== 'QUARTERLY') {
    throw new Error(`Unsupported SIP frequency: ${frequency}. Supported frequencies are MONTHLY and QUARTERLY.`);
  }

  let nextYear = cur.getUTCFullYear();
  let nextMonth = cur.getUTCMonth();

  if (freq === 'MONTHLY') {
    nextMonth += 1;
  } else if (freq === 'QUARTERLY') {
    nextMonth += 3;
  }

  while (nextMonth > 11) {
    nextYear += 1;
    nextMonth -= 12;
  }

  // Days in target month (passing nextMonth + 1 with day 0 gives last day of nextMonth)
  const daysInTargetMonth = new Date(Date.UTC(nextYear, nextMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(targetDay, daysInTargetMonth);

  const nextDate = new Date(
    Date.UTC(
      nextYear,
      nextMonth,
      clampedDay,
      cur.getUTCHours(),
      cur.getUTCMinutes(),
      cur.getUTCSeconds(),
      cur.getUTCMilliseconds()
    )
  );

  if (endDate) {
    const end = typeof endDate === 'string' ? new Date(endDate) : endDate;
    if (!isNaN(end.getTime()) && nextDate > end) {
      return null;
    }
  }

  return nextDate;
}

/**
 * Check whether an SIP plan is currently due as of a specific date (defaults to now)
 */
export function isSIPPlanDue(
  sip: {
    status: string;
    nextDueDate?: string | Date | null;
    startDate: string | Date;
    endDate?: string | Date | null;
  },
  asOfDate: Date | string = new Date()
): boolean {
  if (sip.status !== 'ACTIVE') {
    return false;
  }

  const asOf = typeof asOfDate === 'string' ? new Date(asOfDate) : asOfDate;
  const dueDate = sip.nextDueDate ? new Date(sip.nextDueDate) : new Date(sip.startDate);

  if (isNaN(dueDate.getTime()) || isNaN(asOf.getTime())) {
    return false;
  }

  if (dueDate > asOf) {
    return false;
  }

  if (sip.endDate) {
    const end = new Date(sip.endDate);
    if (!isNaN(end.getTime()) && dueDate > end) {
      return false;
    }
  }

  return true;
}
