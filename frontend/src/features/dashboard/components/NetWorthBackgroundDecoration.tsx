import React from 'react';

const VOLUME_BARS = [
  { x: 430, y: 158, h: 42, wickTop: 146, delay: '0s' },
  { x: 472, y: 142, h: 58, wickTop: 130, delay: '0.45s' },
  { x: 514, y: 126, h: 74, wickTop: 112, delay: '0.9s' },
  { x: 556, y: 136, h: 64, wickTop: 122, delay: '1.35s' },
  { x: 598, y: 110, h: 90, wickTop: 94, delay: '1.8s' },
  { x: 640, y: 96, h: 104, wickTop: 82, delay: '2.25s' },
  { x: 682, y: 118, h: 82, wickTop: 102, delay: '2.7s' },
  { x: 724, y: 90, h: 110, wickTop: 74, delay: '3.15s' },
  { x: 766, y: 78, h: 122, wickTop: 62, delay: '3.6s' },
  { x: 808, y: 96, h: 104, wickTop: 80, delay: '4.05s' },
  { x: 850, y: 72, h: 128, wickTop: 54, delay: '4.5s' },
  { x: 892, y: 58, h: 142, wickTop: 42, delay: '4.95s' },
];

export const NetWorthBackgroundDecoration: React.FC = () => {
  return (
    <div
      className="absolute inset-0 overflow-hidden pointer-events-none select-none z-0"
      aria-hidden="true"
    >
      {/* 1. Soft radial depth highlights inside the royal-violet canvas */}
      <div className="absolute -top-20 -right-12 w-[360px] h-[360px] rounded-full bg-indigo-400/20 blur-3xl aurora-orb-1" />
      <div className="absolute -bottom-24 left-1/3 w-[320px] h-[240px] rounded-full bg-emerald-400/15 blur-3xl aurora-orb-2" />

      {/* 2. Gentle diagonal light sheen sweep */}
      <div className="absolute inset-0 overflow-hidden">
        <div className="absolute -top-1/2 -left-1/3 w-[55%] h-[240%] bg-gradient-to-r from-transparent via-white/15 to-transparent hero-sheen-sweep" />
      </div>

      {/* 3. Main Finance Telemetry SVG: Horizontal Ledger Grid, Candlestick/Volume Bars, Emerald Area Equity Curve, Flowing Dashed Trendline & Top-Right Beacon */}
      <svg
        viewBox="0 0 1000 200"
        preserveAspectRatio="none"
        className="absolute inset-0 w-full h-full"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          {/* Glowing emerald-tinted area fill under the equity curve */}
          <linearGradient id="heroEmeraldAreaGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#34D399" stopOpacity="0.28" />
            <stop offset="52%" stopColor="#10B981" stopOpacity="0.11" />
            <stop offset="100%" stopColor="#10B981" stopOpacity="0" />
          </linearGradient>

          {/* Equity curve stroke gradient */}
          <linearGradient id="heroEquityStrokeGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#A7F3D0" stopOpacity="0.25" />
            <stop offset="45%" stopColor="#34D399" stopOpacity="0.82" />
            <stop offset="100%" stopColor="#6EE7B7" stopOpacity="0.95" />
          </linearGradient>

          {/* Candlestick / volume bar vertical fill */}
          <linearGradient id="heroVolumeBarGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.03" />
          </linearGradient>

          {/* Soft glow filter for the equity curve & top-right beacon */}
          <filter id="heroEmeraldGlow" x="-15%" y="-30%" width="130%" height="160%">
            <feGaussianBlur stdDeviation="2.4" result="coloredBlur" />
            <feMerge>
              <feMergeNode in="coloredBlur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* A. Faint horizontal ledger grid lines */}
        <g stroke="rgba(255, 255, 255, 0.085)" strokeWidth="1">
          <line x1="0" y1="36" x2="1000" y2="36" />
          <line x1="0" y1="74" x2="1000" y2="74" />
          <line x1="0" y1="112" x2="1000" y2="112" />
          <line x1="0" y1="150" x2="1000" y2="150" />
          <line x1="0" y1="184" x2="1000" y2="184" />
        </g>

        {/* B. Animated candlestick / volume bars */}
        <g>
          {VOLUME_BARS.map((bar, idx) => (
            <g
              key={idx}
              className="hero-bar"
              style={{ animationDelay: bar.delay }}
            >
              {/* Candlestick upper wick */}
              <line
                x1={bar.x + 8}
                y1={bar.wickTop}
                x2={bar.x + 8}
                y2={bar.y}
                stroke="rgba(255, 255, 255, 0.24)"
                strokeWidth="1.2"
              />
              {/* Volume / candle body */}
              <rect
                x={bar.x}
                y={bar.y}
                width="16"
                height={bar.h}
                rx="2"
                fill="url(#heroVolumeBarGrad)"
              />
            </g>
          ))}
        </g>

        {/* C. Glowing emerald-tinted area equity curve */}
        <path
          d="M 0,176 C 145,168 250,152 385,134 C 520,116 640,94 775,70 C 858,55 918,38 964,22 L 964,200 L 0,200 Z"
          fill="url(#heroEmeraldAreaGrad)"
        />
        <path
          d="M 0,176 C 145,168 250,152 385,134 C 520,116 640,94 775,70 C 858,55 918,38 964,22"
          fill="none"
          stroke="url(#heroEquityStrokeGrad)"
          strokeWidth="2.1"
          strokeLinecap="round"
          filter="url(#heroEmeraldGlow)"
        />

        {/* D. Flowing dashed trendline */}
        <path
          d="M 0,182 C 155,172 270,156 410,136 C 550,115 675,90 810,64 C 875,50 924,35 964,22"
          fill="none"
          stroke="rgba(255, 255, 255, 0.45)"
          strokeWidth="1.35"
          strokeDasharray="6 6"
          strokeLinecap="round"
          className="hero-dash-flow"
        />

        {/* E. Live pulsing beacon dot at top-right end of trendline */}
        <g transform="translate(964, 22)">
          <circle
            cx="0"
            cy="0"
            r="6.5"
            fill="rgba(110, 231, 183, 0.35)"
            className="hero-beacon-ring"
          />
          <circle
            cx="0"
            cy="0"
            r="3.8"
            fill="#6EE7B7"
            filter="url(#heroEmeraldGlow)"
          />
          <circle cx="0" cy="0" r="1.7" fill="#FFFFFF" />
        </g>
      </svg>

      {/* 4. Softly floating ₹ and ↗ +6.4% accents in open upper space */}
      <span
        className="hidden sm:inline-block absolute top-4 left-[49%] text-xs font-mono font-bold text-white/30 hero-float-1"
      >
        ₹
      </span>
      <span
        className="hidden md:inline-flex items-center gap-0.5 absolute top-3.5 left-[61%] text-[11px] font-mono font-semibold text-emerald-200/45 hero-float-2"
      >
        ↗ +6.4%
      </span>
      <span
        className="hidden lg:inline-block absolute top-5 right-[24%] text-xs font-mono font-bold text-white/25 hero-float-1"
      >
        ₹
      </span>

      {/* 5. Subtle left-side contrast scrim so Net Worth figures & labels always stay ultra-legible */}
      <div className="absolute inset-0 bg-gradient-to-r from-[#4B2AE8]/55 via-transparent to-transparent pointer-events-none" />
    </div>
  );
};
