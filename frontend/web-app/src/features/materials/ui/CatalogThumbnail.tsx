import { useEffect, useRef, useState, type ReactNode } from "react";
import { fetchCatalogThumbnail, type CatalogContext } from "../../../shared/api/materialCatalog";

/** Thumbnails are rendered on request, so a full grid asks for a few at a time. */
const MAX_PARALLEL = 4;
let running = 0;
const waiting: Array<() => void> = [];
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (running >= MAX_PARALLEL) await new Promise<void>((resolve) => waiting.push(resolve));
  running += 1;
  try {
    return await work();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

export function CatalogThumbnail({
  materialId,
  assetId,
  lessonId,
  participantSubject,
  className = "catalog-thumbnail",
  children,
}: CatalogContext & {
  materialId: string;
  assetId?: string | null;
  className?: string;
  /** Shown while there is no picture, including after a failed load. */
  children: ReactNode;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const container = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    setUrl(null);
    if (!assetId || !container.current) return;
    const controller = new AbortController();
    let current: string | undefined;
    const load = () => {
      void inTurn(async () =>
        controller.signal.aborted
          ? null
          : fetchCatalogThumbnail(materialId, assetId, { lessonId, participantSubject }, controller.signal),
      )
        .then((value) => {
          if (!value) return;
          if (controller.signal.aborted) URL.revokeObjectURL(value);
          else {
            current = value;
            setUrl(value);
          }
        })
        .catch(() => {
          /* A card remains usable without its thumbnail. */
        });
    };
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            (entries) => {
              if (entries.some((entry) => entry.isIntersecting)) {
                observer?.disconnect();
                load();
              }
            },
            { rootMargin: "100px" },
          );
    if (observer) observer.observe(container.current);
    else load();
    return () => {
      observer?.disconnect();
      controller.abort();
      if (current) URL.revokeObjectURL(current);
    };
  }, [materialId, assetId, lessonId, participantSubject]);
  return (
    <span ref={container} className={className}>
      {url ? <img alt="" src={url} onError={() => setUrl(null)} /> : children}
    </span>
  );
}
