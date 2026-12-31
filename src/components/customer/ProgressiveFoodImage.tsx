"use client";

import { useEffect, useRef, useState } from "react";

interface ProgressiveFoodImageProps {
  src?: string;
  fallbackSrc: string;
  alt: string;
  width: number;
  height: number;
  className?: string;
  showShimmerWhileLoading?: boolean;
  /** Optional category icon shown in the corner only while the real dish photo is visible. */
  cornerIconSrc?: string;
}

/**
 * Renders instant local illustrated artwork beneath external dish photos so slow or
 * hotlink-blocked image URLs never leave dark empty boxes, crossfading on load.
 */
export function ProgressiveFoodImage({
  src,
  fallbackSrc,
  alt,
  width,
  height,
  className = "",
  showShimmerWhileLoading = true,
  cornerIconSrc,
}: ProgressiveFoodImageProps) {
  const cleanSrc = src?.trim() || "";
  const hasRemote = Boolean(cleanSrc) && cleanSrc !== fallbackSrc;
  const [loadedSrc, setLoadedSrc] = useState("");
  const [failedSrc, setFailedSrc] = useState("");
  const imgRef = useRef<HTMLImageElement>(null);

  const isFailed = hasRemote && failedSrc === cleanSrc;
  const isLoaded = hasRemote && loadedSrc === cleanSrc;

  useEffect(() => {
    const el = imgRef.current;
    if (hasRemote && el?.complete && el.naturalWidth > 0) {
      setLoadedSrc(cleanSrc);
    }
  }, [cleanSrc, hasRemote]);

  return (
    <>
      <img
        src={fallbackSrc}
        alt={isLoaded ? "" : alt}
        aria-hidden={isLoaded || undefined}
        width={width}
        height={height}
        className={`h-full w-full object-cover ${className}`}
      />
      {hasRemote && !isFailed && (
        <>
          {showShimmerWhileLoading && !isLoaded && (
            <span
              aria-hidden="true"
              className="pos-skeleton-shimmer pointer-events-none absolute inset-0"
            />
          )}
          <img
            ref={imgRef}
            src={cleanSrc}
            alt={isLoaded ? alt : ""}
            aria-hidden={!isLoaded || undefined}
            width={width}
            height={height}
            onLoad={() => setLoadedSrc(cleanSrc)}
            onError={() => setFailedSrc(cleanSrc)}
            className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${
              isLoaded ? "opacity-100" : "opacity-0"
            } ${className}`}
          />
          {cornerIconSrc && isLoaded && (
            <div className="animate-fade-rise absolute bottom-2 end-2 h-9 w-9 overflow-hidden rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)]/90 shadow-md backdrop-blur-xs">
              <img
                src={cornerIconSrc}
                alt=""
                aria-hidden="true"
                width={36}
                height={36}
                className="h-full w-full object-cover"
              />
            </div>
          )}
        </>
      )}
    </>
  );
}
