import React, { useState, useRef } from 'react';
import {
  Download,
  Upload,
  FileJson,
  FileSpreadsheet,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  RefreshCw,
  ArrowRight,
  ShieldCheck,
  Info,
  Clock,
  Database,
  Layers,
  FileText,
} from 'lucide-react';
import { api } from '../../../services/api.ts';
import { useToast } from '../../../components/common/Toast.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { PageHeroBanner } from '../../../components/common/PageHeroBanner.tsx';
import {
  ImportPreviewResult,
  ImportCommitResult,
  ImportPreviewItem,
} from '../../../types/index.ts';

interface ImportExportViewProps {
  onSuccessRefresh?: () => void;
  embedded?: boolean;
}

export const ImportExportView: React.FC<ImportExportViewProps> = ({
  onSuccessRefresh,
  embedded = false,
}) => {
  const { success, error: toastError, info } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Export states
  const [isExportingJson, setIsExportingJson] = useState(false);
  const [isExportingTxCsv, setIsExportingTxCsv] = useState(false);
  const [isExportingInvCsv, setIsExportingInvCsv] = useState(false);

  // Import states
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [format, setFormat] = useState<'JSON' | 'CSV_TRANSACTIONS' | 'CSV_INVESTMENTS'>('JSON');
  const [isValidating, setIsValidating] = useState(false);
  const [isCommitting, setIsCommitting] = useState(false);
  const [previewData, setPreviewData] = useState<ImportPreviewResult | null>(null);
  const [commitResult, setCommitResult] = useState<ImportCommitResult | null>(null);
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [activeItemFilter, setActiveItemFilter] = useState<'ALL' | 'CREATE' | 'SKIP'>('ALL');
  const [isDragging, setIsDragging] = useState(false);

  // Handle Export Downloads
  const handleExportJson = async () => {
    setIsExportingJson(true);
    try {
      await api.importExport.downloadBackup();
      success('Full portfolio backup JSON downloaded successfully');
    } catch (err: any) {
      toastError(err.message || 'Failed to download JSON backup');
    } finally {
      setIsExportingJson(false);
    }
  };

  const handleExportTxCsv = async () => {
    setIsExportingTxCsv(true);
    try {
      await api.importExport.downloadTransactionsCsv();
      success('Transactions CSV exported successfully');
    } catch (err: any) {
      toastError(err.message || 'Failed to download transactions CSV');
    } finally {
      setIsExportingTxCsv(false);
    }
  };

  const handleExportInvCsv = async () => {
    setIsExportingInvCsv(true);
    try {
      await api.importExport.downloadInvestmentsCsv();
      success('Investments CSV exported successfully');
    } catch (err: any) {
      toastError(err.message || 'Failed to download investments CSV');
    } finally {
      setIsExportingInvCsv(false);
    }
  };

  // Handle File Selection
  const processFile = (file: File) => {
    setSelectedFile(file);
    setPreviewData(null);
    setCommitResult(null);

    // Auto-detect format based on filename
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.json')) {
      setFormat('JSON');
    } else if (lowerName.includes('invest')) {
      setFormat('CSV_INVESTMENTS');
    } else if (lowerName.endsWith('.csv')) {
      setFormat('CSV_TRANSACTIONS');
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target?.result as string;
      setFileContent(text);
    };
    reader.onerror = () => {
      toastError('Could not read the uploaded file.');
    };
    reader.readAsText(file);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) processFile(file);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) processFile(file);
  };

  // Run Preview Validation
  const handleValidatePreview = async () => {
    if (!fileContent) {
      toastError('Please select a file to import first.');
      return;
    }

    setIsValidating(true);
    try {
      const res = await api.importExport.preview(fileContent, format);
      setPreviewData(res);
      if (res.canCommit) {
        if (res.summary.toCreate > 0) {
          info(`Validation passed: ${res.summary.toCreate} new records ready to import.`);
        } else {
          info('Validation passed: All records already exist (0 new items to create).');
        }
      } else {
        toastError(`Validation encountered ${res.summary.errorCount} blocking issues.`);
      }
    } catch (err: any) {
      toastError(err.message || 'Validation request failed');
    } finally {
      setIsValidating(false);
    }
  };

  // Commit Import Atomically
  const handleCommitImport = async () => {
    if (!previewData || !previewData.canCommit) {
      toastError('Cannot commit without successful validation.');
      return;
    }

    setIsCommitting(true);
    try {
      const res = await api.importExport.commit({
        previewId: previewData.previewId,
        skipDuplicates,
      });

      setCommitResult(res);
      success(res.message || 'Import completed successfully!');
      if (onSuccessRefresh) {
        onSuccessRefresh();
      }
    } catch (err: any) {
      toastError(err.message || 'Commit failed. Changes have been rolled back.');
    } finally {
      setIsCommitting(false);
    }
  };

  const resetImport = () => {
    setSelectedFile(null);
    setFileContent(null);
    setPreviewData(null);
    setCommitResult(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const filteredPreviewItems = previewData?.items.filter((item) => {
    if (activeItemFilter === 'ALL') return true;
    return item.action === activeItemFilter;
  });

  return (
    <div className="space-y-8 text-left max-w-5xl pb-16">
      {/* Header Banner */}
      {!embedded ? (
        <PageHeroBanner
          kicker="Data Portability & Disaster Recovery"
          title="Import & Export Financial Data"
          subtitle="Safely backup your full wealth ledger or import records with pre-commit validation, duplicate detection, and atomic rollback."
          actions={
            <div className="flex items-center gap-2 text-xs text-emerald-200 bg-[#0F1118]/35 border border-white/20 backdrop-blur-sm px-3 py-1.5 rounded-[4px] font-semibold">
              <ShieldCheck className="w-4 h-4" />
              <span>ACID Rollback Protected</span>
            </div>
          }
        />
      ) : (
        <Card variant="default" padding="md" radius="2xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <span className="text-[11px] font-bold uppercase tracking-wider text-violet-600 dark:text-violet-400">
                Data Portability & Disaster Recovery
              </span>
              <h3 className="text-lg font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
                Import & Export Financial Data
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Safely backup your full wealth ledger or import records with pre-commit validation, duplicate detection, and atomic rollback.
              </p>
            </div>
            <div className="flex items-center gap-2 text-xs text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/20 px-3 py-1.5 rounded-[4px] self-start font-medium shrink-0">
              <ShieldCheck className="w-4 h-4" />
              <span>ACID Rollback Protected</span>
            </div>
          </div>
        </Card>
      )}

      {/* Export Section */}
      <Card variant="default" padding="lg" radius="3xl" className="space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-[4px] bg-cyan-50 dark:bg-cyan-500/10 border border-cyan-200 dark:border-cyan-500/20 flex items-center justify-center text-cyan-600 dark:text-cyan-400">
            <Download className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white tracking-tight">Export Financial Data</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">Download point-in-time archives in JSON or standard CSV formats</p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
          {/* Complete JSON Backup */}
          <Card variant="subtle" padding="sm" radius="2xl" className="flex flex-col justify-between space-y-4">
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-violet-600 dark:text-violet-400 font-semibold text-sm">
                <FileJson className="w-5 h-5" />
                <span>Full System Backup</span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Complete database snapshot: accounts, categories, transactions, assets, liabilities, investment trades, holdings, SIPs, and goals.
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={handleExportJson}
              isLoading={isExportingJson}
              leftIcon={<Download className="w-4 h-4" />}
              className="w-full border-violet-300 dark:border-violet-500/30 text-violet-700 dark:text-violet-300 hover:bg-violet-50 dark:hover:bg-violet-500/10"
            >
              Download JSON (.json)
            </Button>
          </Card>

          {/* Transactions CSV */}
          <Card variant="subtle" padding="sm" radius="2xl" className="flex flex-col justify-between space-y-4">
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400 font-semibold text-sm">
                <FileSpreadsheet className="w-5 h-5" />
                <span>Standard Transactions</span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Standard ledger transactions CSV with Date, Type, Amount, Accounts, Categories, and Descriptions. RFC 4180 compliant.
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={handleExportTxCsv}
              isLoading={isExportingTxCsv}
              leftIcon={<Download className="w-4 h-4" />}
              className="w-full border-emerald-300 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/10"
            >
              Export CSV (.csv)
            </Button>
          </Card>

          {/* Investments CSV */}
          <Card variant="subtle" padding="sm" radius="2xl" className="flex flex-col justify-between space-y-4">
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400 font-semibold text-sm">
                <FileSpreadsheet className="w-5 h-5" />
                <span>Investment Trades</span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Complete investment transaction history with instrument symbols, quantities, trade prices, net amounts, and realized P&L.
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={handleExportInvCsv}
              isLoading={isExportingInvCsv}
              leftIcon={<Download className="w-4 h-4" />}
              className="w-full border-amber-300 dark:border-amber-500/30 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-500/10"
            >
              Export Trades (.csv)
            </Button>
          </Card>
        </div>
      </Card>

      {/* Import Section */}
      <Card variant="default" padding="lg" radius="3xl" className="space-y-6">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-[4px] bg-violet-50 dark:bg-violet-500/10 border border-violet-200 dark:border-violet-500/20 flex items-center justify-center text-violet-600 dark:text-violet-400">
            <Upload className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white tracking-tight">Import Financial Data</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">Upload a JSON backup or CSV file to inspect, validate, and commit</p>
          </div>
        </div>

        {/* Drop Zone */}
        {!selectedFile ? (
          <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            className={`border-2 border-dashed rounded-[4px] p-8 text-center cursor-pointer transition-colors ${
              isDragging
                ? 'border-violet-500 bg-violet-50 dark:bg-violet-500/10'
                : 'border-slate-300 dark:border-white/[0.12] hover:border-violet-400/50 bg-slate-50 dark:bg-[#07080D]/40'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.csv"
              onChange={handleFileChange}
              className="hidden"
            />
            <div className="flex flex-col items-center justify-center space-y-3">
              <div className="w-12 h-12 rounded-[4px] bg-violet-50 dark:bg-violet-500/10 border border-violet-200 dark:border-violet-500/20 flex items-center justify-center text-violet-600 dark:text-violet-400">
                <Upload className="w-6 h-6" />
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  Click to select or drag and drop your file here
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Supports .JSON (Complete Wealth OS Backup) or .CSV (Standard Transactions / Investments)
                </p>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {/* File Info Bar */}
            <Card variant="subtle" padding="sm" radius="2xl" className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-[4px] bg-violet-50 dark:bg-violet-500/10 border border-violet-200 dark:border-violet-500/20 flex items-center justify-center text-violet-600 dark:text-violet-400">
                  {selectedFile.name.endsWith('.json') ? (
                    <FileJson className="w-5 h-5" />
                  ) : (
                    <FileSpreadsheet className="w-5 h-5" />
                  )}
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white tracking-tight">{selectedFile.name}</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {(selectedFile.size / 1024).toFixed(1)} KB • Detected Format:{' '}
                    <span className="text-violet-600 dark:text-violet-400 font-mono font-medium">{format}</span>
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {!previewData && (
                  <Button
                    size="sm"
                    onClick={handleValidatePreview}
                    isLoading={isValidating}
                    leftIcon={<RefreshCw className="w-4 h-4" />}
                    className="shadow-md shadow-violet-600/20"
                  >
                    Validate & Preview
                  </Button>
                )}
                <Button variant="ghost" size="sm" onClick={resetImport} disabled={isValidating || isCommitting}>
                  Change File
                </Button>
              </div>
            </Card>

            {/* Commit Success State */}
            {commitResult && (
              <div className="p-6 rounded-[4px] bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-500/30 space-y-4">
                <div className="flex items-center gap-3 text-emerald-600 dark:text-emerald-400 font-semibold text-base">
                  <CheckCircle2 className="w-6 h-6" />
                  <span>{commitResult.message}</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div className="p-3 rounded-[4px] bg-white dark:bg-[#07080D]/80 border border-emerald-200 dark:border-emerald-500/20">
                    <p className="text-slate-500 dark:text-slate-400">Accounts Created</p>
                    <p className="text-lg font-bold text-slate-900 dark:text-white mt-1">{commitResult.summary.accounts}</p>
                  </div>
                  <div className="p-3 rounded-[4px] bg-white dark:bg-[#07080D]/80 border border-emerald-200 dark:border-emerald-500/20">
                    <p className="text-slate-500 dark:text-slate-400">Transactions Added</p>
                    <p className="text-lg font-bold text-slate-900 dark:text-white mt-1">{commitResult.summary.transactions}</p>
                  </div>
                  <div className="p-3 rounded-[4px] bg-white dark:bg-[#07080D]/80 border border-emerald-200 dark:border-emerald-500/20">
                    <p className="text-slate-500 dark:text-slate-400">Investment Accounts</p>
                    <p className="text-lg font-bold text-slate-900 dark:text-white mt-1">{commitResult.summary.investmentAccounts}</p>
                  </div>
                  <div className="p-3 rounded-[4px] bg-white dark:bg-[#07080D]/80 border border-emerald-200 dark:border-emerald-500/20">
                    <p className="text-slate-500 dark:text-slate-400">Investment Trades</p>
                    <p className="text-lg font-bold text-slate-900 dark:text-white mt-1">
                      {commitResult.summary.investmentTransactions}
                    </p>
                  </div>
                </div>
                <div className="pt-2 flex justify-end">
                  <Button size="sm" onClick={resetImport}>
                    Done / Import Another File
                  </Button>
                </div>
              </div>
            )}

            {/* Preview Results Panel */}
            {previewData && !commitResult && (
              <div className="space-y-6 pt-2">
                {/* Summary Metrics */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <Card variant="subtle" padding="sm" radius="2xl">
                    <span className="text-xs text-slate-500 dark:text-slate-400">Total Records</span>
                    <p className="text-2xl font-bold text-slate-900 dark:text-white mt-1">
                      {previewData.summary.totalRecords}
                    </p>
                  </Card>
                  <Card variant="subtle" padding="sm" radius="2xl" className="border-emerald-200 dark:border-emerald-500/20">
                    <span className="text-xs text-emerald-600 dark:text-emerald-400">Ready to Create</span>
                    <p className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
                      {previewData.summary.toCreate}
                    </p>
                  </Card>
                  <Card variant="subtle" padding="sm" radius="2xl" className="border-amber-200 dark:border-amber-500/20">
                    <span className="text-xs text-amber-600 dark:text-amber-400">Skipping (Duplicates)</span>
                    <p className="text-2xl font-bold text-amber-600 dark:text-amber-400 mt-1">
                      {previewData.summary.toSkip}
                    </p>
                  </Card>
                  <Card
                    variant="subtle"
                    padding="sm"
                    radius="2xl"
                    className={
                      previewData.summary.errorCount > 0
                        ? 'border-rose-300 dark:border-rose-500/40'
                        : undefined
                    }
                  >
                    <span
                      className={`text-xs ${
                        previewData.summary.errorCount > 0 ? 'text-rose-600 dark:text-rose-400 font-medium' : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      Errors / Warnings
                    </span>
                    <p
                      className={`text-2xl font-bold mt-1 ${
                        previewData.summary.errorCount > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      {previewData.summary.errorCount}
                      {previewData.summary.warningCount > 0 && (
                        <span className="text-xs text-amber-600 dark:text-amber-400 ml-1">
                          (+{previewData.summary.warningCount} warn)
                        </span>
                      )}
                    </p>
                  </Card>
                </div>

                {/* Entity Breakdown Chips */}
                <Card variant="subtle" padding="sm" radius="2xl" className="space-y-2">
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    Breakdown by Entity
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {Object.entries(previewData.entityCounts).map(([entity, stats]) => (
                      <div
                        key={entity}
                        className="px-3 py-1.5 rounded-[4px] bg-white dark:bg-white/[0.03] border border-slate-200 dark:border-white/[0.08] text-xs flex items-center gap-2 shadow-xs"
                      >
                        <span className="text-slate-700 dark:text-slate-300 font-medium capitalize">{entity}</span>
                        <span className="text-emerald-600 dark:text-emerald-400 font-semibold">+{stats.toCreate}</span>
                        {stats.toSkip > 0 && (
                          <span className="text-amber-600 dark:text-amber-400">({stats.toSkip} skipped)</span>
                        )}
                        {stats.errors > 0 && (
                          <span className="text-rose-600 dark:text-rose-400 font-bold">[{stats.errors} err]</span>
                        )}
                      </div>
                    ))}
                  </div>
                </Card>

                {/* Issues Log (if any) */}
                {previewData.issues.length > 0 && (
                  <div className="p-4 rounded-[4px] bg-rose-50 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-500/30 space-y-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-rose-600 dark:text-rose-400 uppercase tracking-wider">
                      <AlertTriangle className="w-4 h-4" />
                      <span>Validation Issues Detected ({previewData.issues.length})</span>
                    </div>
                    <div className="max-h-48 overflow-y-auto space-y-1.5 text-xs">
                      {previewData.issues.map((issue, idx) => (
                        <div
                          key={idx}
                          className="p-2 rounded-[4px] bg-white dark:bg-[#07080D]/80 border border-rose-200 dark:border-rose-500/20 flex items-start gap-2 shadow-xs"
                        >
                          {issue.level === 'ERROR' ? (
                            <XCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                          ) : (
                            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                          )}
                          <div className="space-y-0.5">
                            <span className="font-semibold text-slate-900 dark:text-white">
                              [{issue.entity}] {issue.identifier ? `"${issue.identifier}": ` : ''}
                            </span>
                            <span className="text-slate-700 dark:text-slate-300">{issue.message}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Interactive Items Preview Table */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="text-xs font-semibold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                      Record Inspection ({filteredPreviewItems?.length || 0})
                    </div>
                    <div className="flex items-center gap-1 bg-slate-100 dark:bg-[#07080D] p-1 rounded-[4px] border border-slate-200 dark:border-white/[0.08] text-xs">
                      <button
                        onClick={() => setActiveItemFilter('ALL')}
                        className={`px-2.5 py-1 rounded-[4px] transition-colors ${
                          activeItemFilter === 'ALL'
                            ? 'bg-[#5B3BFF] text-white font-medium shadow-xs'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        All ({previewData.items.length})
                      </button>
                      <button
                        onClick={() => setActiveItemFilter('CREATE')}
                        className={`px-2.5 py-1 rounded-[4px] transition-colors ${
                          activeItemFilter === 'CREATE'
                            ? 'bg-emerald-600 text-white font-medium shadow-xs'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        To Create ({previewData.summary.toCreate})
                      </button>
                      <button
                        onClick={() => setActiveItemFilter('SKIP')}
                        className={`px-2.5 py-1 rounded-[4px] transition-colors ${
                          activeItemFilter === 'SKIP'
                            ? 'bg-amber-600 text-white font-medium shadow-xs'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        Skipped ({previewData.summary.toSkip})
                      </button>
                    </div>
                  </div>

                  <div className="max-h-72 overflow-y-auto border border-slate-200 dark:border-white/[0.08] rounded-[4px] bg-slate-50 dark:bg-[#07080D]/60 divide-y divide-slate-200 dark:divide-white/[0.06]">
                    {filteredPreviewItems?.slice(0, 100).map((item, idx) => (
                      <div key={idx} className="p-3 flex items-center justify-between text-xs hover:bg-white dark:hover:bg-white/[0.02]">
                        <div className="flex items-center gap-3">
                          <span
                            className={`px-2 py-0.5 rounded-[4px] text-[10px] font-bold ${
                              item.action === 'CREATE'
                                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-400'
                                : 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-400'
                            }`}
                          >
                            {item.action}
                          </span>
                          <div>
                            <span className="text-slate-500 dark:text-slate-400 font-mono capitalize mr-2">[{item.entity}]</span>
                            <span className="font-semibold text-slate-900 dark:text-white">{item.identifier}</span>
                            <span className="text-slate-600 dark:text-slate-400 ml-2">— {item.summary}</span>
                          </div>
                        </div>
                        {item.duplicateReason && (
                          <span className="text-amber-700 dark:text-amber-400 text-[11px] truncate max-w-xs font-medium">
                            {item.duplicateReason}
                          </span>
                        )}
                      </div>
                    ))}
                    {filteredPreviewItems && filteredPreviewItems.length > 100 && (
                      <div className="p-3 text-center text-xs text-slate-500 italic">
                        Showing first 100 of {filteredPreviewItems.length} records
                      </div>
                    )}
                  </div>
                </div>

                {/* Commit Action Bar */}
                <Card variant="subtle" padding="sm" radius="2xl" className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <input
                      type="checkbox"
                      id="skipDuplicates"
                      checked={skipDuplicates}
                      onChange={(e) => setSkipDuplicates(e.target.checked)}
                      className="rounded border-slate-300 dark:border-white/20 bg-white dark:bg-black/40 text-violet-600 focus:ring-violet-500"
                    />
                    <label htmlFor="skipDuplicates" className="text-xs text-slate-700 dark:text-slate-300 select-none cursor-pointer">
                      Skip duplicate accounts and transactions automatically (recommended)
                    </label>
                  </div>

                  <div className="flex items-center gap-3">
                    <Button variant="ghost" size="sm" onClick={resetImport} disabled={isCommitting}>
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      onClick={handleCommitImport}
                      disabled={!previewData.canCommit || previewData.summary.toCreate === 0}
                      isLoading={isCommitting}
                      leftIcon={<CheckCircle2 className="w-4 h-4" />}
                      className="bg-emerald-600 hover:bg-emerald-500 text-white shadow-md shadow-emerald-600/20"
                    >
                      Commit Import ({previewData.summary.toCreate} items)
                    </Button>
                  </div>
                </Card>
              </div>
            )}
          </div>
        )}
      </Card>
    </div>
  );
};
