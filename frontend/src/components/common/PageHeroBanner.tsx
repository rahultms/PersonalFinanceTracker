import React from 'react';
import { cn } from '../../utils/formatters.ts';

export interface PageHeroBannerProps {
  kicker?: React.ReactNode;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  badge?: React.ReactNode;
  actions?: React.ReactNode;
  isMetric?: boolean;
  className?: string;
  children?: React.ReactNode;
}

export const PageHeroBanner: React.FC<PageHeroBannerProps> = ({
  kicker,
  title,
  subtitle,
  badge,
  actions,
  isMetric = false,
  className,
  children,
}) => {
  return (
    <section
      className={cn(
        'hero-networth-surface relative overflow-hidden rounded-[4px] p-6 sm:p-7 text-white',
        className
      )}
    >
      {/* Subtle institutional-fintech ambient background layer */}
      <div
        className="absolute inset-0 overflow-hidden pointer-events-none select-none z-0"
        aria-hidden="true"
      >
        <div className="absolute -top-24 -right-12 w-[360px] h-[280px] rounded-full bg-violet-300/20 blur-3xl hero-orb-primary" />
        <div className="absolute -bottom-24 right-[18%] w-[320px] h-[200px] rounded-full bg-emerald-400/15 blur-3xl hero-orb-emerald" />
        <div className="absolute inset-0 hero-dot-matrix opacity-55" />
        <div className="absolute inset-0 overflow-hidden">
          <div className="absolute -top-1/2 -left-1/2 w-[60%] h-[240%] hero-sheen-sweep opacity-80" />
        </div>
        <svg
          viewBox="0 0 1000 180"
          preserveAspectRatio="none"
          className="absolute inset-0 w-full h-full opacity-55"
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <linearGradient id="pageHeroWaveArea" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#A78BFA" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#5B3BFF" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="pageHeroWaveStroke" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.04" />
              <stop offset="45%" stopColor="#C4B5FD" stopOpacity="0.25" />
              <stop offset="100%" stopColor="#6EE7B7" stopOpacity="0.42" />
            </linearGradient>
          </defs>
          <g stroke="rgba(255,255,255,0.05)" strokeWidth="0.85">
            <line x1="0" y1="45" x2="1000" y2="45" />
            <line x1="0" y1="90" x2="1000" y2="90" />
            <line x1="0" y1="135" x2="1000" y2="135" />
          </g>
          <path
            d="M -10,162 C 180,152 340,136 520,116 C 690,96 845,62 1010,30 L 1010,180 L -10,180 Z"
            fill="url(#pageHeroWaveArea)"
          />
          <path
            d="M -10,162 C 180,152 340,136 520,116 C 690,96 845,62 1010,30"
            fill="none"
            stroke="url(#pageHeroWaveStroke)"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <g className="hero-orbit-ring" opacity="0.5">
            <circle
              cx="855"
              cy="90"
              r="66"
              fill="none"
              stroke="rgba(255,255,255,0.16)"
              strokeWidth="1"
              strokeDasharray="4 6"
            />
            <circle
              cx="855"
              cy="90"
              r="46"
              fill="none"
              stroke="rgba(196,181,253,0.14)"
              strokeWidth="0.9"
            />
            <circle cx="921" cy="90" r="2.2" fill="#E9D5FF" opacity="0.7" />
          </g>
        </svg>
        <div className="absolute inset-0 bg-gradient-to-r from-[#4B26E5]/25 via-transparent to-transparent" />
        <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-white/30 via-white/15 to-transparent" />
      </div>

      {/* Foreground Content */}
      <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-5">
        <div className="min-w-0 space-y-1">
          {kicker && (
            <div className="text-[11px] font-bold uppercase tracking-[0.12em] text-white/75">
              {kicker}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <h1
              className={cn(
                isMetric
                  ? 'text-3xl sm:text-4xl font-extrabold font-mono-num tracking-tight text-white leading-tight'
                  : 'text-2xl sm:text-3xl font-extrabold font-display tracking-tight text-white leading-tight'
              )}
            >
              {title}
            </h1>
            {badge && <div className="flex items-center">{badge}</div>}
          </div>

          {subtitle && (
            <p className="text-xs sm:text-[13px] text-white/80 leading-relaxed max-w-2xl">
              {subtitle}
            </p>
          )}
        </div>

        {actions && (
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {actions}
          </div>
        )}
      </div>

      {children && <div className="relative z-10 mt-5">{children}</div>}
    </section>
  );
};
