import type { BadgeVariant } from '../../../components/common/Badge.tsx';
import type { SIPExecution, SIPPlan, SIPStatus } from '../../../types/index.ts';

export interface SipStatusBadgeMeta {
  variant: BadgeVariant;
  label: string;
}

export interface SipAllowedActions {
  canPause: boolean;
  canResume: boolean;
  canCancel: boolean;
  canEdit: boolean;
  canExecute: boolean;
  isTerminal: boolean;
}

/**
 * Maps SIP status + backend due-state into consistent themed Badge metadata.
 * - COMPLETED uses success styling (never danger).
 * - CANCELLED uses danger styling.
 * - PAUSED uses secondary styling.
 * - ACTIVE uses warning when due, success otherwise.
 */
export function getSipStatusBadgeMeta(
  status: SIPStatus | string,
  isDue: boolean
): SipStatusBadgeMeta {
  const normalized = (status || '').trim().toUpperCase();
  if (normalized === 'ACTIVE') {
    return isDue
      ? { variant: 'warning', label: 'DUE NOW' }
      : { variant: 'success', label: 'ACTIVE' };
  }
  if (normalized === 'PAUSED') {
    return { variant: 'secondary', label: 'PAUSED' };
  }
  if (normalized === 'COMPLETED') {
    return { variant: 'success', label: 'COMPLETED' };
  }
  if (normalized === 'CANCELLED') {
    return { variant: 'danger', label: 'CANCELLED' };
  }
  return { variant: 'secondary', label: normalized || 'UNKNOWN' };
}

/**
 * Determines which UI actions are permitted for a SIP plan based strictly on
 * its backend status and backend-provided due eligibility.
 */
export function getSipAllowedActions(
  status: SIPStatus | string,
  isDue: boolean
): SipAllowedActions {
  const normalized = (status || '').trim().toUpperCase();
  if (normalized === 'COMPLETED' || normalized === 'CANCELLED') {
    return {
      canPause: false,
      canResume: false,
      canCancel: false,
      canEdit: false,
      canExecute: false,
      isTerminal: true,
    };
  }
  if (normalized === 'PAUSED') {
    return {
      canPause: false,
      canResume: true,
      canCancel: true,
      canEdit: true,
      canExecute: false,
      isTerminal: false,
    };
  }
  if (normalized === 'ACTIVE') {
    return {
      canPause: true,
      canResume: false,
      canCancel: true,
      canEdit: true,
      canExecute: Boolean(isDue),
      isTerminal: false,
    };
  }
  return {
    canPause: false,
    canResume: false,
    canCancel: false,
    canEdit: false,
    canExecute: false,
    isTerminal: true,
  };
}

/**
 * Computes today's YYYY-MM-DD date string and calendar day-of-month in the
 * application's Asia/Kolkata (IST) timezone, independent of browser/UTC offset.
 */
export function getIndiaTodayDateParts(referenceDate: Date = new Date()): {
  isoDate: string;
  dayOfMonth: number;
} {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(referenceDate);

  const year = parts.find((p) => p.type === 'year')?.value || '2026';
  const month = parts.find((p) => p.type === 'month')?.value || '01';
  const day = parts.find((p) => p.type === 'day')?.value || '01';

  return {
    isoDate: `${year}-${month}-${day}`,
    dayOfMonth: Number(day),
  };
}

export interface SipEntityOption {
  id: string;
  label: string;
  isArchived: boolean;
}

/**
 * Builds dropdown options for SIPModal entity selectors (investment accounts,
 * instruments, source bank accounts):
 * - Create mode: includes ONLY active entities (`isActive !== false`).
 * - Edit mode: includes all active entities PLUS the SIP's own currently linked
 *   entity even if archived, clearly labelled with "(Archived)". Unrelated
 *   archived entities are never exposed.
 */
export function buildSipModalEntityOptions<
  T extends { id: string; isActive?: boolean }
>(params: {
  mode: 'create' | 'edit';
  entities: T[];
  formatActiveLabel: (entity: T) => string;
  linkedId?: string | null;
  linkedFallbackName?: string | null;
}): SipEntityOption[] {
  const { mode, entities, formatActiveLabel, linkedId, linkedFallbackName } = params;
  const activeOptions: SipEntityOption[] = entities
    .filter((item) => item.isActive !== false)
    .map((item) => ({
      id: item.id,
      label: formatActiveLabel(item),
      isArchived: false,
    }));

  if (mode !== 'edit' || !linkedId) {
    return activeOptions;
  }

  const alreadyIncluded = activeOptions.some((opt) => opt.id === linkedId);
  if (alreadyIncluded) {
    return activeOptions;
  }

  const archivedMatch = entities.find((item) => item.id === linkedId);
  if (archivedMatch) {
    return [
      {
        id: archivedMatch.id,
        label: `${formatActiveLabel(archivedMatch)} (Archived)`,
        isArchived: true,
      },
      ...activeOptions,
    ];
  }

  // Defensive fallback if the archived entity was not returned in the list
  return [
    {
      id: linkedId,
      label: `${linkedFallbackName || 'Linked Entity'} (Archived)`,
      isArchived: true,
    },
    ...activeOptions,
  ];
}

export interface ExecuteAllFailureDetail {
  sipId: string;
  label: string;
  reason: string;
}

/**
 * Formats batch Execute All Due results so individual failures are reported clearly
 * without swallowing backend error reasons, while preserving successful counts.
 */
export function formatExecuteAllSummary(
  successCount: number,
  failures: ExecuteAllFailureDetail[]
): { successMessage: string | null; failureMessage: string | null } {
  const successMessage =
    successCount > 0
      ? `Successfully executed ${successCount} SIP installment${successCount > 1 ? 's' : ''}`
      : null;

  if (failures.length === 0) {
    return { successMessage, failureMessage: null };
  }

  const details = failures.map((f) => `${f.label}: ${f.reason}`).join(' | ');
  const failureMessage =
    failures.length === 1
      ? `SIP execution failed — ${details}`
      : `${failures.length} SIP executions failed — ${details}`;

  return { successMessage, failureMessage };
}

export interface SIPManagementState {
  sips: SIPPlan[];
  dueSips: SIPPlan[];
  executions: SIPExecution[];
  executionsTotal: number;
  isLoading: boolean;
  isRefreshing: boolean;
  hasLoadedOnce: boolean;
  errorMsg: string | null;
  activeRequestId: number;
}

export type SIPManagementAction =
  | { type: 'FETCH_START'; requestId: number; background?: boolean }
  | {
      type: 'FETCH_SUCCESS';
      requestId: number;
      sips: SIPPlan[];
      dueSips: SIPPlan[];
      executions: SIPExecution[];
      executionsTotal: number;
    }
  | { type: 'FETCH_ERROR'; requestId: number; error: string };

export function createInitialSipManagementState(): SIPManagementState {
  return {
    sips: [],
    dueSips: [],
    executions: [],
    executionsTotal: 0,
    isLoading: true,
    isRefreshing: false,
    hasLoadedOnce: false,
    errorMsg: null,
    activeRequestId: 0,
  };
}

export function sipManagementReducer(
  state: SIPManagementState,
  action: SIPManagementAction
): SIPManagementState {
  switch (action.type) {
    case 'FETCH_START':
      return {
        ...state,
        activeRequestId: action.requestId,
        isLoading: !state.hasLoadedOnce && !action.background,
        isRefreshing: state.hasLoadedOnce || Boolean(action.background),
        errorMsg: state.hasLoadedOnce ? state.errorMsg : null,
      };

    case 'FETCH_SUCCESS':
      // Discard stale out-of-order responses
      if (action.requestId !== state.activeRequestId) {
        return state;
      }
      return {
        ...state,
        sips: action.sips,
        dueSips: action.dueSips,
        executions: action.executions,
        executionsTotal: action.executionsTotal,
        isLoading: false,
        isRefreshing: false,
        hasLoadedOnce: true,
        errorMsg: null,
      };

    case 'FETCH_ERROR':
      // Discard stale out-of-order errors
      if (action.requestId !== state.activeRequestId) {
        return state;
      }
      return {
        ...state,
        isLoading: false,
        isRefreshing: false,
        errorMsg: action.error,
      };

    default:
      return state;
  }
}
