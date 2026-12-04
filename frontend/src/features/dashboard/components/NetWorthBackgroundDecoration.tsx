import React from 'react';

export const NetWorthBackgroundDecoration: React.FC = () => {
  return (
    <div
      className="absolute inset-0 overflow-hidden pointer-events-none select-none z-0"
      aria-hidden="true"
    >
      {/* 1. Multi-Orbital Aurora Ambient Glow Layers */}
      <div className="absolute -top-16 -right-16 w-[380px] h-[380px] rounded-full bg-gradient-to-br from-violet-600/25 via-indigo-600/15 to-transparent blur-3xl aurora-orb-1" />
      <div className="absolute -bottom-20 -left-16 w-[340px] h-[340px] rounded-full bg-gradient-to-tr from-cyan-500/20 via-blue-600/10 to-transparent blur-3xl aurora-orb-2" />
      <div className="absolute top-1/3 right-1/4 w-[260px] h-[260px] rounded-full bg-gradient-to-bl from-emerald-500/15 via-teal-500/10 to-transparent blur-3xl aurora-orb-3" />

      {/* 2. Futuristic Fintech Diagonal Light Sweep Beam */}
      <div className="absolute inset-0 overflow-hidden">
        <div className="absolute -inset-[100%] w-[300%] h-[300%] bg-gradient-to-r from-transparent via-cyan-400/[0.04] to-transparent networth-beam" />
      </div>

      {/* 3. High-Tech Financial Micro-Grid Pattern with Radial Vignette */}
      <svg
        className="absolute inset-0 w-full h-full opacity-40 mix-blend-screen"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <pattern
            id="fintech-grid-pattern-v2"
            width="40"
            height="40"
            patternUnits="userSpaceOnUse"
          >
            <path
              d="M 40 0 L 0 0 0 40"
              fill="none"
              stroke="rgba(255, 255, 255, 0.035)"
              strokeWidth="0.75"
            />
            <circle cx="0" cy="0" r="0.8" fill="rgba(255, 255, 255, 0.12)" />
          </pattern>
          <radialGradient id="gridMaskGradient" cx="40%" cy="50%" r="60%">
            <stop offset="0%" stopColor="#fff" stopOpacity="0.8" />
            <stop offset="70%" stopColor="#fff" stopOpacity="0.4" />
            <stop offset="100%" stopColor="#000" stopOpacity="0" />
          </radialGradient>
          <mask id="gridVignetteMask">
            <rect width="100%" height="100%" fill="url(#gridMaskGradient)" />
          </mask>
        </defs>
        <rect
          width="100%"
          height="100%"
          fill="url(#fintech-grid-pattern-v2)"
          mask="url(#gridVignetteMask)"
        />
      </svg>

      {/* 4. Constellation / Coordinate Vertex Pulse Nodes */}
      <div className="absolute top-8 right-24 w-1 h-1 rounded-full bg-cyan-400 fintech-dot-1" />
      <div className="absolute top-20 right-48 w-1.5 h-1.5 rounded-full bg-violet-400 fintech-dot-2" />
      <div className="absolute bottom-12 right-36 w-1 h-1 rounded-full bg-emerald-400 fintech-dot-3" />

      {/* 5. Dual Harmonic Financial Flow Waves */}
      <div className="absolute inset-x-0 bottom-0 h-48 w-[125%] -left-[12%]">
        <svg
          viewBox="0 0 1000 200"
          preserveAspectRatio="none"
          className="w-full h-full"
        >
          <defs>
            {/* Primary Neon Trendline Gradient */}
            <linearGradient id="fintechWaveGradPrimary" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#8B5CF6" stopOpacity="0.2" />
              <stop offset="35%" stopColor="#06B6D4" stopOpacity="0.65" />
              <stop offset="70%" stopColor="#10B981" stopOpacity="0.55" />
              <stop offset="100%" stopColor="#8B5CF6" stopOpacity="0.3" />
            </linearGradient>

            {/* Area Fill Gradient Under Primary Wave */}
            <linearGradient id="fintechAreaGrad" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#06B6D4" stopOpacity="0.1" />
              <stop offset="50%" stopColor="#8B5CF6" stopOpacity="0.04" />
              <stop offset="100%" stopColor="#07080D" stopOpacity="0" />
            </linearGradient>

            {/* Secondary Accent Trendline Gradient */}
            <linearGradient id="fintechWaveGradSecondary" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#6366F1" stopOpacity="0.15" />
              <stop offset="50%" stopColor="#8B5CF6" stopOpacity="0.4" />
              <stop offset="100%" stopColor="#06B6D4" stopOpacity="0.2" />
            </linearGradient>
          </defs>

          {/* Primary Wave Ambient Fill */}
          <g className="networth-wave-1">
            <path
              d="M 0,140 C 180,95 320,165 480,105 C 640,55 780,120 900,75 C 960,55 985,65 1000,60 L 1000,200 L 0,200 Z"
              fill="url(#fintechAreaGrad)"
            />
          </g>

          {/* Secondary Subdued Trajectory (Harmonic) */}
          <g className="networth-wave-2">
            <path
              d="M 0,165 C 160,130 310,185 490,140 C 670,95 810,145 1000,95"
              fill="none"
              stroke="url(#fintechWaveGradSecondary)"
              strokeWidth="1.2"
              strokeDasharray="4 6"
            />
          </g>

          {/* Primary Crisp Trendline */}
          <g className="networth-wave-1">
            <path
              d="M 0,140 C 180,95 320,165 480,105 C 640,55 780,120 900,75 C 960,55 985,65 1000,60"
              fill="none"
              stroke="url(#fintechWaveGradPrimary)"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
          </g>
        </svg>
      </div>

      {/* 6. Foreground Contrast Mask: Soft Falloff behind Text Content */}
      <div className="absolute inset-0 bg-gradient-to-r from-white/80 via-transparent to-white/40 dark:from-[#0F1118]/80 dark:to-[#0A0C14]/40 pointer-events-none" />
    </div>
  );
};

