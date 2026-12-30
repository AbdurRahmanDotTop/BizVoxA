'use client';

import { useEffect, useState } from 'react';
import { ArrowUp } from 'lucide-react';

const RADIUS = 21;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/**
 * Brand-consistent left-side Back to Top button with animated BizVoxa gradient
 * scroll-progress ring (#00BFA6 -> #4F7DFF). Positioned on the bottom-left so
 * it never collides with the right-side Tawk.to chat launcher.
 */
export function BackToTop() {
  const [visible, setVisible] = useState(false);
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    let rafId = 0;

    function update() {
      const scrollTop = window.scrollY;
      const docHeight = document.documentElement.scrollHeight - window.innerHeight;
      const nextProgress = docHeight > 0 ? Math.min(1, Math.max(0, scrollTop / docHeight)) : 0;
      setVisible(scrollTop > 260);
      setProgress(nextProgress);
    }

    function onScroll() {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(update);
    }

    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, []);

  function scrollToTop() {
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
  }

  const strokeOffset = CIRCUMFERENCE * (1 - progress);

  return (
    <button
      type="button"
      onClick={scrollToTop}
      aria-label="Back to top"
      title="Back to top"
      className={`group fixed bottom-5 left-4 z-40 flex h-12 w-12 items-center justify-center rounded-full bg-[#101828] text-white shadow-[0_12px_30px_-8px_rgba(16,24,40,0.45),0_0_0_1px_rgba(0,191,166,0.28)] transition-all duration-200 hover:-translate-y-0.5 hover:bg-[#006B5C] hover:shadow-[0_16px_36px_-10px_rgba(0,159,136,0.55)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4F7DFF] focus-visible:ring-offset-2 motion-reduce:transition-none sm:bottom-6 sm:left-6 print:hidden ${
        visible
          ? 'pointer-events-auto translate-y-0 opacity-100'
          : 'pointer-events-none translate-y-3 opacity-0'
      }`}
    >
      <svg
        className="pointer-events-none absolute inset-0 h-12 w-12 -rotate-90"
        viewBox="0 0 48 48"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="bizvoxa-btt-grad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#00BFA6" />
            <stop offset="100%" stopColor="#4F7DFF" />
          </linearGradient>
        </defs>
        <circle
          cx="24"
          cy="24"
          r={RADIUS}
          fill="none"
          stroke="rgba(255,255,255,0.16)"
          strokeWidth="2.5"
        />
        <circle
          cx="24"
          cy="24"
          r={RADIUS}
          fill="none"
          stroke="url(#bizvoxa-btt-grad)"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={strokeOffset}
        />
      </svg>
      <ArrowUp
        className="relative h-4 w-4 transition-transform duration-200 group-hover:-translate-y-0.5 motion-reduce:transition-none"
        aria-hidden="true"
      />
    </button>
  );
}
