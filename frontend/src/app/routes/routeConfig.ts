import type { NavView } from '../../components/layout/Sidebar.tsx';

export type { NavView };

/**
 * Normalizes any navigation target identifier (e.g. 'portfolio', 'sip-schedule', 'sips')
 * into its canonical NavView representation.
 */
export const normalizeNavView = (view: NavView | string): NavView => {
  const v = (view || '').toLowerCase().trim().replace(/[-_]/g, '');
  if (v === 'portfolio' || v === 'investments' || v === 'portfoliooverview') {
    return 'investments';
  }
  if (v === 'investmentsanalytics' || v === 'investmentanalytics' || v === 'analytics') {
    return 'investments-analytics';
  }
  if (
    v === 'sipschedule' ||
    v === 'sipschedules' ||
    v === 'sip' ||
    v === 'sips' ||
    v === 'investmentssips'
  ) {
    return 'investments-sips';
  }
  if (
    v === 'goals' ||
    v === 'goal' ||
    v === 'investmentgoals' ||
    v === 'investmentsgoals'
  ) {
    return 'goals';
  }
  if (
    v === 'importexport' ||
    v === 'import-export' ||
    v === 'import_export' ||
    v === 'import' ||
    v === 'export' ||
    v === 'data'
  ) {
    return 'import-export';
  }
  if (
    v === 'tax' ||
    v === 'capitalgains' ||
    v === 'capital-gains' ||
    v === 'capitalgain' ||
    v === 'taxes'
  ) {
    return 'tax';
  }
  if (v === 'insurance' || v === 'insurancepolicies' || v === 'policies') {
    return 'insurance';
  }
  return view as NavView;
};

export const getViewTitle = (currentView: NavView): string => {
  const canonical = normalizeNavView(currentView);
  switch (canonical) {
    case 'dashboard':
      return 'Dashboard Overview';
    case 'transactions':
      return 'Transactions Ledger';
    case 'accounts':
      return 'Accounts & Wallets';
    case 'assets':
      return 'Assets Portfolio';
    case 'liabilities':
      return 'Liabilities & Loans';
    case 'categories':
      return 'Categories & Tags';
    case 'investments':
    case 'portfolio':
      return 'Portfolio Overview';
    case 'investments-analytics':
    case 'investment-analytics':
    case 'investments_analytics':
      return 'Investment Analytics';
    case 'investments-accounts':
      return 'Investment Accounts';
    case 'investments-holdings':
      return 'Holdings Portfolio';
    case 'investments-transactions':
      return 'Investment Transactions';
    case 'investments-sips':
    case 'sip-schedule':
    case 'sip_schedule':
    case 'sips':
      return 'SIP Schedule & Plans';
    case 'goals':
    case 'investments-goals':
      return 'Investment Goals';
    case 'import-export':
      return 'Import & Export';
    case 'tax':
    case 'capital-gains':
      return 'Tax & Capital Gains Schedule';
    case 'insurance':
      return 'Insurance Policies';
    case 'settings':
      return 'Settings & Database';
    default:
      return 'Module Preview';
  }
};
