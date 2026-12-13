import React from 'react';

const DEPTH_BARS = [
  { x: 460, y: 162, h: 38, delay: '0s' },
  { x: 486, y: 150, h: 50, delay: '0.28s' },
  { x: 512, y: 156, h: 44, delay: '0.56s' },
  { x: 538, y: 138, h: 62, delay: '0.84s' },
  { x: 564, y: 146, h: 54, delay: '1.12s' },
  { x: 590, y: 126, h: 74, delay: '1.4s' },
  { x: 616, y: 134, h: 66, delay: '1.68s' },
  { x: 642, y: 118, h: 82, delay: '1.96s' },
  { x: 668, y: 124, h: 76, delay: '2.24s' },
  { x: 694, y: 106, h: 94, delay: '2.52s' },
  { x: 720, y: 112, h: 88, delay: '2.8s' },
  { x: 746, y: 94, h: 106, delay: '3.08s' },
  { x: 772, y: 102, h: 98, delay: '3.36s' },
  { x: 798, y: 84, h: 116, delay: '3.64s' },
  { x: 824, y: 90, h: 110, delay: '3.92s' },
  { x: 850, y: 74, h: 126, delay: '4.2s' },
  { x: 876, y: 80, h: 120, delay: '4.48s' },
  { x: 902, y: 64, h: 136, delay: '4.76s' },
  { x: 928, y: 56, h: 144, delay: '5.04s' },
];

const EQUITY_CURVE_PATH =
  'M -10,174 C 130,168 235,154 365,138 C 495,122 615,96 745,72 C 835,55 905,40 965,28';

const SECONDARY_WAVE_PATH =
  'M -10,186 C 145,176 280,164 420,148 C 560,132 690,114 825,86 C 895,72 945,58 1010,46';

export const NetWorthBackgroundDecoration: React.FC = () => {
  return (
    <div
      className="absolute inset-0 overflow-hidden pointer-events-none select-none z-0"
      aria-hidden="true"
    >
      {/* 1. Silk ambient aurora light pools for multi-dimensional royal-violet depth */}
      <div className="absolute -top-24 -right-14 w-[420px] h-[340px] rounded-full bg-violet-300/25 blur-3xl hero-orb-primary" />
      <div className="absolute -bottom-28 right-[14%] w-[380px] h-[240px] rounded-full bg-emerald-400/20 blur-3xl hero-orb-emerald" />
      <div className="absolute -top-20 left-[22%] w-[280px] h-[220px] rounded-full bg-indigo-300/15 blur-3xl hero-orb-secondary" />

      {/* 2. Subtle precision architectural dot matrix, masked softly toward right/center */}
      <div className="absolute inset-0 hero-dot-matrix opacity-70" />

      {/* 3. Silky glass specular light sweep gliding cleanly across the card */}
      <div className="absolute inset-0 overflow-hidden">
        <div className="absolute -top-1/2 -left-1/2 w-[65%] h-[240%] hero-sheen-sweep" />
      </div>

      {/* 4. Precision Equity Telemetry SVG: Fine Ledger Hairlines, Soft Market-Depth Histogram, Dual Equity Ribbons & Travelling Luminous Comet */}
      <svg
        viewBox="0 0 1000 200"
        preserveAspectRatio="none"
        className="absolute inset-0 w-full h-full"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          {/* Soft emerald-to-violet vertical area glow beneath primary equity curve */}
          <linearGradient id="heroEmeraldAreaGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#34D399" stopOpacity="0.24" />
            <stop offset="48%" stopColor="#10B981" stopOpacity="0.09" />
            <stop offset="100%" stopColor="#5B3BFF" stopOpacity="0" />
          </linearGradient>

          {/* Subtle frosted violet area glow beneath secondary wave */}
          <linearGradient id="heroSecondaryAreaGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#C4B5FD" stopOpacity="0.14" />
            <stop offset="100%" stopColor="#C4B5FD" stopOpacity="0" />
          </linearGradient>

          {/* Luminous emerald-mint equity curve stroke */}
          <linearGradient id="heroEquityStrokeGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#A7F3D0" stopOpacity="0.12" />
            <stop offset="35%" stopColor="#34D399" stopOpacity="0.58" />
            <stop offset="78%" stopColor="#6EE7B7" stopOpacity="0.88" />
            <stop offset="100%" stopColor="#D1FAE5" stopOpacity="0.98" />
          </linearGradient>

          {/* Travelling high-luminance comet pulse gradient */}
          <linearGradient id="heroCometGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#6EE7B7" stopOpacity="0.4" />
            <stop offset="65%" stopColor="#FFFFFF" stopOpacity="0.95" />
            <stop offset="100%" stopColor="#A7F3D0" stopOpacity="1" />
          </linearGradient>

          {/* Delicate glass histogram bar gradient */}
          <linearGradient id="heroDepthBarGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.22" />
            <stop offset="55%" stopColor="#C4B5FD" stopOpacity="0.08" />
            <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
          </linearGradient>

          {/* Horizontal hairline fade mask so grid lines vanish cleanly behind the left text */}
          <linearGradient id="heroGridFadeGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.015" />
            <stop offset="38%" stopColor="#FFFFFF" stopOpacity="0.07" />
            <stop offset="85%" stopColor="#FFFFFF" stopOpacity="0.11" />
            <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.04" />
          </linearGradient>

          {/* Soft glow filter for the equity curve & comet */}
          <filter id="heroLuminousGlow" x="-10%" y="-35%" width="120%" height="170%">
            <feGaussianBlur stdDeviation="2.6" result="softGlow" />
            <feMerge>
              <feMergeNode in="softGlow" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* A. Ultra-subtle horizontal ledger hairlines */}
        <g stroke="url(#heroGridFadeGrad)" strokeWidth="0.9">
          <line x1="0" y1="42" x2="1000" y2="42" />
          <line x1="0" y1="84" x2="1000" y2="84" />
          <line x1="0" y1="126" x2="1000" y2="126" />
          <line x1="0" y1="168" x2="1000" y2="168" />
        </g>

        {/* B. Refined thin market-depth histogram bars (staggered gentle harmonic breathing) */}
        <g>
          {DEPTH_BARS.map((bar, idx) => (
            <rect
              key={idx}
              x={bar.x}
              y={bar.y}
              width="6"
              height={bar.h}
              rx="2"
              fill="url(#heroDepthBarGrad)"
              className="hero-bar"
              style={{ animationDelay: bar.delay }}
            />
          ))}
        </g>

        {/* C. Secondary ambient parallax ribbon */}
        <g className="hero-secondary-wave">
          <path
            d={`${SECONDARY_WAVE_PATH} L 1010,200 L -10,200 Z`}
            fill="url(#heroSecondaryAreaGrad)"
          />
          <path
            d={SECONDARY_WAVE_PATH}
            fill="none"
            stroke="rgba(221, 214, 254, 0.22)"
            strokeWidth="1.15"
            strokeLinecap="round"
          />
        </g>

        {/* D. Primary luminous emerald equity area + crisp stroke */}
        <path
          d={`${EQUITY_CURVE_PATH} L 965,200 L -10,200 Z`}
          fill="url(#heroEmeraldAreaGrad)"
        />
        <path
          d={EQUITY_CURVE_PATH}
          fill="none"
          stroke="url(#heroEquityStrokeGrad)"
          strokeWidth="2.1"
          strokeLinecap="round"
          filter="url(#heroLuminousGlow)"
        />

        {/* E. Animated luminous comet pulse gliding smoothly from left to right along the equity curve */}
        <path
          d={EQUITY_CURVE_PATH}
          fill="none"
          stroke="url(#heroCometGrad)"
          strokeWidth="2.8"
          strokeLinecap="round"
          pathLength={1000}
          strokeDasharray="115 885"
          filter="url(#heroLuminousGlow)"
          className="hero-curve-comet"
        />
      </svg>

      {/* 5. Geometrically perfect circular live sonar beacon at top-right curve peak (never distorted by SVG aspect ratio) */}
      <div
        className="absolute top-[14%] right-[3.5%] -translate-y-1/2 translate-x-1/2 flex items-center justify-center"
        aria-hidden="true"
      >
        <span className="absolute w-7 h-7 rounded-full bg-emerald-300/30 hero-beacon-ring" />
        <span className="absolute w-4.5 h-4.5 rounded-full bg-emerald-300/40 hero-beacon-ring-delayed" />
        <span className="relative w-2.5 h-2.5 rounded-full bg-emerald-300 shadow-[0_0_12px_rgba(110,231,183,0.95)] flex items-center justify-center">
          <span className="w-1 h-1 rounded-full bg-white" />
        </span>
      </div>

      {/* 6. Soft protective left-side scrim + top glass rim light for maximum Net Worth figure contrast */}
      <div className="absolute inset-0 bg-gradient-to-r from-[#3F1FD6]/60 via-[#4F2EEA]/15 to-transparent pointer-events-none" />
      <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-white/30 via-white/15 to-transparent pointer-events-none" />
    </div>
  );
};
