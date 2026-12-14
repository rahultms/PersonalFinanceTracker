import React, { useState } from 'react';
import { useAuth } from '../../../context/AuthContext.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { PageHeroBanner } from '../../../components/common/PageHeroBanner.tsx';
import {
  User,
  Database,
  CheckCircle2,
  ArrowDownUp,
  Sliders,
} from 'lucide-react';
import { ImportExportView } from './ImportExportView.tsx';

interface SettingsViewProps {
  defaultTab?: 'general' | 'import-export';
  onRefresh?: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({ defaultTab = 'general', onRefresh }) => {
  const { user, updateProfile } = useAuth();
  const { success, error: toastError } = useToast();

  const [activeTab, setActiveTab] = useState<'general' | 'import-export'>(defaultTab);
  const [name, setName] = useState(user?.name || '');
  const [currency, setCurrency] = useState(user?.currency || 'INR');
  const [timezone, setTimezone] = useState(user?.timezone || 'Asia/Kolkata');
  const [isUpdating, setIsUpdating] = useState(false);

  const handleUpdateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsUpdating(true);
    try {
      await updateProfile({ name, currency, timezone });
      success('User profile updated successfully');
    } catch (err: any) {
      toastError(err.message || 'Failed to update settings');
    } finally {
      setIsUpdating(false);
    }
  };

  return (
    <div className="space-y-6 text-left pb-12 max-w-5xl">
      {/* Banner with Tabs */}
      <PageHeroBanner
        kicker="System Configuration & Data"
        title="Settings & Data Management"
        subtitle="Manage user profile, display currencies, system architecture, and full data backups."
        actions={
          <div className="flex items-center gap-1 p-1 rounded-[4px] bg-[#0F1118]/35 border border-white/20 backdrop-blur-sm">
            <button
              type="button"
              onClick={() => setActiveTab('general')}
              className={`inline-flex flex-row items-center justify-center gap-2 whitespace-nowrap px-3.5 py-1.5 rounded-[4px] text-xs font-semibold transition-all cursor-pointer ${
                activeTab === 'general'
                  ? 'bg-white text-[#5B3BFF] shadow-sm'
                  : 'text-white/85 hover:text-white hover:bg-white/10'
              }`}
            >
              <Sliders className="w-3.5 h-3.5 shrink-0" />
              <span>General & Profile</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('import-export')}
              className={`inline-flex flex-row items-center justify-center gap-2 whitespace-nowrap px-3.5 py-1.5 rounded-[4px] text-xs font-semibold transition-all cursor-pointer ${
                activeTab === 'import-export'
                  ? 'bg-white text-[#5B3BFF] shadow-sm'
                  : 'text-white/85 hover:text-white hover:bg-white/10'
              }`}
            >
              <ArrowDownUp className="w-3.5 h-3.5 shrink-0" />
              <span>Import & Export</span>
            </button>
          </div>
        }
      />

      {activeTab === 'import-export' ? (
        <ImportExportView onSuccessRefresh={onRefresh} embedded />
      ) : (
        <div className="space-y-6">
          {/* User Preferences Card */}
          <Card variant="default" padding="lg" radius="3xl">
            <div className="flex items-center gap-3 mb-6">
              <div className="w-10 h-10 rounded-[4px] bg-violet-50 dark:bg-violet-500/10 border border-violet-200 dark:border-violet-500/20 flex items-center justify-center text-violet-600 dark:text-violet-400">
                <User className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white tracking-tight">Personal Preferences</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">Display currency and identity</p>
              </div>
            </div>

            <form onSubmit={handleUpdateProfile} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Input
                  label="Full Name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />

                <Input
                  label="Email Address"
                  value={user?.email || ''}
                  disabled
                  helperText="Managed via authentication"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Select
                  label="Base Currency"
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  options={[
                    { value: 'INR', label: 'INR (₹) - Indian Rupee' },
                    { value: 'USD', label: 'USD ($) - US Dollar' },
                    { value: 'EUR', label: 'EUR (€) - Euro' },
                    { value: 'GBP', label: 'GBP (£) - British Pound' },
                    { value: 'AED', label: 'AED (د.إ) - UAE Dirham' },
                    { value: 'CAD', label: 'CAD (CA$) - Canadian Dollar' },
                    { value: 'AUD', label: 'AUD (AU$) - Australian Dollar' },
                    { value: 'SGD', label: 'SGD (S$) - Singapore Dollar' },
                  ]}
                />

                <Input
                  label="Timezone"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  placeholder="e.g. Asia/Kolkata, America/New_York"
                />
              </div>

              <div className="pt-3 flex justify-end">
                <Button type="submit" size="sm" isLoading={isUpdating} className="shadow-md shadow-violet-600/20">
                  Save Preferences
                </Button>
              </div>
            </form>
          </Card>

          {/* Database & Architecture Specification Card */}
          <Card variant="default" padding="lg" radius="3xl">
            <div className="flex items-center gap-3 mb-6">
              <div className="w-10 h-10 rounded-[4px] bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/20 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                <Database className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white tracking-tight">Database Architecture</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">System Architecture & Engine Specifications</p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <Card variant="subtle" padding="none" radius="2xl" className="p-3.5">
                <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400 font-semibold mb-1">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>PostgreSQL Engine</span>
                </div>
                <p className="text-slate-600 dark:text-slate-400">
                  ACID transactional storage with exact NUMERIC(18,2) precision for all monetary columns.
                </p>
              </Card>

              <Card variant="subtle" padding="none" radius="2xl" className="p-3.5">
                <div className="flex items-center gap-2 text-violet-600 dark:text-violet-400 font-semibold mb-1">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Drizzle ORM & Migrations</span>
                </div>
                <p className="text-slate-600 dark:text-slate-400">
                  Auto-migrated schema with foreign key integrity and strict UUID primary keys.
                </p>
              </Card>

              <Card variant="subtle" padding="none" radius="2xl" className="p-3.5">
                <div className="flex items-center gap-2 text-cyan-600 dark:text-cyan-400 font-semibold mb-1">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>User Data Isolation</span>
                </div>
                <p className="text-slate-600 dark:text-slate-400">
                  Every query scopes strict user_id constraints enforced at the database service layer.
                </p>
              </Card>

              <Card variant="subtle" padding="none" radius="2xl" className="p-3.5">
                <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400 font-semibold mb-1">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>ACID Import / Export</span>
                </div>
                <p className="text-slate-600 dark:text-slate-400">
                  Production-grade pre-commit preview, duplicate detection, and atomic rollback for full backups.
                </p>
              </Card>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
};
