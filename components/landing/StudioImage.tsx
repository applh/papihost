'use client';

import React, { useState } from 'react';

interface StudioImageProps {
  src: string;
  alt: string;
  caption?: string;
  className?: string;
  priority?: boolean;
}

export default function StudioImage({
  src,
  alt,
  caption,
  className = 'w-full h-full object-cover',
  priority = false,
}: StudioImageProps) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div
        role="img"
        aria-label={alt}
        className="w-full h-full min-h-[220px] bg-slate-100 border border-slate-200 flex flex-col items-center justify-center p-6 text-center"
      >
        <span className="font-display text-sm font-semibold text-slate-800">
          {caption || 'applh.com'}
        </span>
        <span className="mt-1 text-xs text-slate-500 max-w-xs">{alt}</span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading={priority ? 'eager' : 'lazy'}
      decoding={priority ? 'sync' : 'async'}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
